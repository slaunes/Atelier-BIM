const METRES_PER_UNIT = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 };
const COLLADA_NS = 'http://www.collada.org/2005/11/COLLADASchema';
const XML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

function xml(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu, '')
    .replace(/[&<>"']/g, (character) => XML_ESCAPES[character]);
}

function colladaName(value, fallback) {
  const normalized = String(value ?? '').trim().normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9_.-]+/gi, '_');
  if (!normalized) return fallback;
  return /^[a-z_]/i.test(normalized) ? normalized : '_' + normalized;
}

function diffuseColor(value) {
  let color = typeof value === 'string' ? value.replace(/^#/, '') : '';
  if (/^[a-f\d]{3}$/i.test(color)) color = color.replace(/./g, '$&$&');
  if (!/^[a-f\d]{6}$/i.test(color)) color = 'b0bac4';
  const channels = [0, 2, 4].map((offset) => Number.parseInt(color.slice(offset, offset + 2), 16) / 255);
  return [...channels, 1].join(' ');
}

function numberList(chunks, count, read) {
  const batchSize = 4096;
  for (let offset = 0; offset < count; offset += batchSize) {
    const length = Math.min(batchSize, count - offset);
    const batch = new Array(length);
    for (let index = 0; index < length; index++) batch[index] = read(offset + index);
    chunks.push(batch.join(' '), ' ');
  }
}

function geometry(chunks, part, key, name, scale) {
  const { positions, indices } = part;
  const vertexCount = positions.length / 3;
  const indexCount = indices?.length ?? vertexCount;
  if (!Number.isInteger(vertexCount) || indexCount < 3 || indexCount % 3 !== 0) {
    throw new Error('Maillage COLLADA invalide dans « ' + part.name + ' ».');
  }
  chunks.push(`<geometry id="${key}-geometry" name="${name}"><mesh>
    <source id="${key}-positions">
    <float_array id="${key}-position-array" count="${positions.length}">`);
  numberList(chunks, positions.length, (index) => {
    const position = positions[index] * scale;
    if (!Number.isFinite(position)) throw new Error('Coordonnée COLLADA invalide dans « ' + part.name + ' ».');
    return position;
  });
  chunks.push(`</float_array><technique_common>
    <accessor source="#${key}-position-array" count="${vertexCount}" stride="3">
    <param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/>
    </accessor></technique_common></source>
    <vertices id="${key}-vertices"><input semantic="POSITION" source="#${key}-positions"/></vertices>
    <triangles count="${indexCount / 3}" material="${key}-surface">
    <input semantic="VERTEX" source="#${key}-vertices" offset="0"/><p>`);
  numberList(chunks, indexCount, (index) => {
    const vertex = indices?.[index] ?? index;
    if (!Number.isInteger(vertex) || vertex < 0 || vertex >= vertexCount) {
      throw new Error('Indice COLLADA invalide dans « ' + part.name + ' ».');
    }
    return vertex;
  });
  chunks.push('</p></triangles></mesh></geometry>\n');
}

function objectMetadata(part) {
  const fields = [
    ['Nom', part.name], ['Description', part.description], ['Fabricant', part.manufacturer],
    ['Référence', part.reference], ['Classe IFC', part.ifcClass],
    ...(part.properties ?? []).map(({ name, value }) => [name, value]),
  ];
  const entries = fields.filter(([, value]) => value != null && value !== '')
    .map(([name, value]) => `<atelier:property name="${xml(name)}">${xml(value)}</atelier:property>`)
    .join('');
  return `<extra><technique profile="ATELIER_BIM">${entries}</technique></extra>`;
}

export function exportCollada(model) {
  if (!Object.hasOwn(METRES_PER_UNIT, model.unit)) throw new Error('Unité source COLLADA inconnue.');
  if (!model.objects.length) throw new Error('Aucun maillage à exporter en COLLADA.');
  const scale = METRES_PER_UNIT[model.unit];
  const stamp = new Date().toISOString();
  const chunks = [`<?xml version="1.0" encoding="UTF-8"?>
<COLLADA xmlns="${COLLADA_NS}" xmlns:atelier="urn:atelier-bim:collada" version="1.4.1">
<asset>
<contributor>${model.author ? `<author>${xml(model.author)}</author>` : ''}<authoring_tool>Atelier BIM</authoring_tool></contributor>
<created>${stamp}</created><modified>${stamp}</modified>
<subject>${xml(model.description)}</subject><title>${xml(model.name)}</title>
<unit name="meter" meter="1"/><up_axis>Y_UP</up_axis>
</asset>
<library_effects>\n`];

  const objects = model.objects.map((part, index) => {
    const key = 'piece-' + (index + 1);
    return { part, key, name: colladaName(part.name, key) };
  });

  for (const { part, key } of objects) {
    chunks.push(`<effect id="${key}-effect"><profile_COMMON><technique sid="common">
      <lambert><diffuse><color>${diffuseColor(part.color)}</color></diffuse></lambert>
      </technique></profile_COMMON></effect>\n`);
  }
  chunks.push('</library_effects>\n<library_materials>\n');
  for (const { key, name } of objects) {
    chunks.push(`<material id="${key}-material" name="${name}"><instance_effect url="#${key}-effect"/></material>\n`);
  }
  chunks.push('</library_materials>\n<library_geometries>\n');
  for (const { part, key, name } of objects) geometry(chunks, part, key, name, scale);

  const sceneName = colladaName(model.name, 'Atelier_BIM');
  chunks.push(`</library_geometries>\n<library_visual_scenes><visual_scene id="scene" name="${sceneName}">\n`);
  for (const { part, key, name } of objects) {
    chunks.push(`<node id="${key}-node" name="${name}" type="NODE">
      <instance_geometry url="#${key}-geometry"><bind_material><technique_common>
      <instance_material symbol="${key}-surface" target="#${key}-material"/>
      </technique_common></bind_material></instance_geometry>
      ${objectMetadata(part)}</node>\n`);
  }
  chunks.push('</visual_scene></library_visual_scenes>\n<scene><instance_visual_scene url="#scene"/></scene>\n</COLLADA>\n');
  return { blob: new Blob(chunks, { type: 'model/vnd.collada+xml' }), extension: 'dae' };
}
