const metres = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 };
const encoder = new TextEncoder();
const payloadType = 'application/vnd.atelier.skp-mesh';

function inLocalMode() {
  return location.protocol === 'http:' && location.hostname === '127.0.0.1' &&
    /^\/[0-9a-f]{36}\/Atelier-BIM\.html$/.test(location.pathname);
}

export async function canExportSkp() {
  if (!inLocalMode()) return false;
  try {
    const response = await fetch('./capabilities');
    return response.ok && (await response.json()).skp === true;
  } catch {
    return false;
  }
}

function writeIntegers(...values) {
  const header = new DataView(new ArrayBuffer(values.length * 4));
  values.forEach((value, i) => header.setUint32(i * 4, value, true));
  return header.buffer;
}

function writeName(chunks, value, fallback) {
  const name = Array.from(String(value || fallback).replaceAll('\0', '')).slice(0, 255).join('');
  const bytes = encoder.encode(name || fallback);
  chunks.push(writeIntegers(bytes.length), bytes);
}

function rgb24(color) {
  const value = typeof color === 'string' && /^#[\da-f]{6}$/i.test(color) ? color : '#8197a5';
  return Number.parseInt(value.slice(1), 16);
}

function geometryPayload(model) {
  const scale = metres[model.unit] / metres.in;
  if (!scale || !model.objects?.length) throw new Error('Aucun modèle 3D à exporter.');
  const chunks = [encoder.encode('ABSKP1\r\n')];
  writeName(chunks, model.name, 'Atelier BIM');
  chunks.push(writeIntegers(model.objects.length));

  for (const object of model.objects) {
    const { positions, indices } = object;
    const vertexCount = positions.length / 3;
    const indexCount = indices?.length ?? vertexCount;
    if (vertexCount % 1 || !indexCount || indexCount % 3) throw new Error('Géométrie incompatible avec SketchUp.');
    writeName(chunks, object.name, 'Objet Atelier BIM');
    chunks.push(writeIntegers(vertexCount, indexCount / 3, rgb24(object.color)));
    const points = new DataView(new ArrayBuffer(positions.length * 8));
    for (let i = 0; i < positions.length; i += 3) {
      // SketchUp stores its native geometry in inches with Z up.
      const x = positions[i] * scale;
      const y = -positions[i + 2] * scale;
      const z = positions[i + 1] * scale;
      if (![x, y, z].every(Number.isFinite)) throw new Error('Coordonnée de maillage non valide.');
      points.setFloat64(i * 8, x, true);
      points.setFloat64((i + 1) * 8, y, true);
      points.setFloat64((i + 2) * 8, z, true);
    }
    const triangles = new DataView(new ArrayBuffer(indexCount * 4));
    for (let i = 0; i < indexCount; i++) {
      const index = indices ? indices[i] : i;
      if (!Number.isInteger(index) || index < 0 || index >= vertexCount) throw new Error('Indice de maillage hors limites.');
      triangles.setUint32(i * 4, index, true);
    }
    chunks.push(points.buffer, triangles.buffer);
  }

  return new Blob(chunks, { type: payloadType });
}

export async function exportSkp(model) {
  if (!inLocalMode()) throw new Error('Pour exporter en SKP sur Mac, lancez Atelier BIM avec « Ouvrir Atelier BIM.command ».');
  const response = await fetch('./export-skp', { method: 'POST', body: geometryPayload(model) });
  if (!response.ok) throw new Error(await response.text() || 'Le SDK SketchUp a refusé le modèle.');
  const result = await response.blob();
  if (!result.size) throw new Error('Le fichier SketchUp produit est vide.');
  return result;
}
