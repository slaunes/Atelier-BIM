import { instantiateWriter } from './dwg-writer/runtime.js';

const metres = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 };
const encoder = new TextEncoder();
const maxDwgDxfBytes = 90_000_000;

function layerName(name, index) {
  const label = String(name || '').replace(/[<>/\\":;?*|=\x00-\x1f]/g, '_').trim();
  return `A${index + 1}_${Array.from(label || 'Objet').slice(0, 96).join('')}`;
}

function objectColor(color) {
  const hex = typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color : '#8197a5';
  return Number.parseInt(hex.slice(1), 16);
}

function coordinate(value) {
  if (!Number.isFinite(value)) throw new Error('Le modèle contient une coordonnée illisible.');
  return Number(value.toPrecision(13));
}

function dxfFromMesh(model) {
  const scale = metres[model.unit];
  if (!scale || !model.objects?.length) throw new Error('Aucun modèle 3D à exporter.');
  const layers = model.objects.map((object, index) => ({
    name: layerName(object.name, index),
    color: objectColor(object.color),
  }));
  const chunks = [];
  let buffer = '';
  const append = (...pairs) => {
    buffer += pairs.join('\r\n') + '\r\n';
    if (buffer.length >= 65_536) {
      chunks.push(encoder.encode(buffer));
      buffer = '';
    }
  };
  let handle = 256;
  const nextHandle = () => (handle++).toString(16).toUpperCase();

  append(
    0, 'SECTION', 2, 'HEADER',
    9, '$ACADVER', 1, 'AC1027',
    9, '$INSUNITS', 70, 6,
    9, '$MEASUREMENT', 70, 1,
    0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES',
    0, 'TABLE', 2, 'LAYER', 5, '2', 100, 'AcDbSymbolTable', 70, layers.length + 1,
    0, 'LAYER', 5, '3', 330, '2', 100, 'AcDbSymbolTableRecord', 100, 'AcDbLayerTableRecord',
    2, '0', 70, 0, 62, 7, 6, 'Continuous',
  );
  for (const layer of layers) {
    append(0, 'LAYER', 5, nextHandle(), 330, '2', 100, 'AcDbSymbolTableRecord', 100, 'AcDbLayerTableRecord',
      2, layer.name, 70, 0, 62, 7, 420, layer.color, 6, 'Continuous');
  }
  append(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');

  for (const [objectIndex, object] of model.objects.entries()) {
    const { positions, indices } = object;
    const count = indices?.length ?? positions.length / 3;
    for (let index = 0; index + 2 < count; index += 3) {
      const vertices = indices ? [indices[index], indices[index + 1], indices[index + 2]] : [index, index + 1, index + 2];
      const groups = [];
      for (let corner = 0; corner < 4; corner++) {
        const source = vertices[Math.min(corner, 2)] * 3;
        // Convert the shared Three.js Y-up geometry to the Z-up CAD world.
        groups.push(10 + corner, coordinate(positions[source] * scale),
          20 + corner, coordinate(-positions[source + 2] * scale),
          30 + corner, coordinate(positions[source + 1] * scale));
      }
      append(0, '3DFACE', 5, nextHandle(), 100, 'AcDbEntity', 8, layers[objectIndex].name,
        420, layers[objectIndex].color, 100, 'AcDbFace', ...groups, 70, 0);
    }
  }
  append(0, 'ENDSEC', 0, 'EOF');
  chunks.push(encoder.encode(buffer));
  return new Blob(chunks, { type: 'image/vnd.dxf' });
}

export function exportDxf(model) {
  if (model.drawing) {
    if (!model.drawing.dxf) throw new Error('Rouvrez le DWG d’origine pour retrouver ses données CAO.');
    return new Blob([model.drawing.dxf], { type: 'image/vnd.dxf' });
  }
  return dxfFromMesh(model);
}

let writerModule;

async function loadWriter() {
  if (!writerModule) {
    const { gzipWasm } = await import('atelier:dwg-writer');
    const compressed = Uint8Array.from(atob(gzipWasm), (byte) => byte.charCodeAt(0));
    const bytes = await new Response(new Blob([compressed]).stream()
      .pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    writerModule = await WebAssembly.compile(bytes);
  }
  return writerModule;
}

export async function exportDwg(model) {
  const dxf = exportDxf(model);
  if (dxf.size > maxDwgDxfBytes) throw new Error('Le DWG dépasse la capacité de l’export direct. Exportez en DXF ou simplifiez le maillage.');
  const [module, data] = await Promise.all([loadWriter(), dxf.arrayBuffer()]);
  // Use a fresh linear memory per export so large drawings do not grow the resident heap.
  const writer = await instantiateWriter(module);
  const start = writer.allocate_dxf(data.byteLength);
  new Uint8Array(writer.memory.buffer, start, data.byteLength).set(new Uint8Array(data));
  const ok = writer.write_dwg();
  const result = new Uint8Array(writer.memory.buffer, writer.output_start(), writer.output_length());
  if (!ok) throw new Error('Échec de l’écriture DWG. ' + new TextDecoder().decode(result));
  const blob = new Blob([result], { type: 'image/vnd.dwg' });
  writer.clear_output();
  return blob;
}
