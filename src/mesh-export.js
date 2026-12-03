import { Zip, ZipDeflate } from 'three/addons/libs/fflate.module.js';

const ENCODER = new TextEncoder();
const UNIT_METRES = new Map(Object.entries({ m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 }));
const MAX_TRIANGLES = 2_000_000;
const FBX_VERSION = 7400;
const FBX_SENTINEL = new Uint8Array(13);
const FBX_FOOTER_ID = Uint8Array.of(0xfa, 0xbc, 0xab, 0x09, 0xd0, 0xc8, 0xd4, 0x66, 0xb1, 0x76, 0xfb, 0x83, 0x1c, 0xf7, 0x26, 0x7e);
const FBX_END = Uint8Array.of(0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b);
const FBX_ROOT = 0;
const nameFallback = 'Modèle 3D';

function label(value, fallback = nameFallback) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim() || fallback;
}

function asciiName(value, maxLength = 80) {
  return label(value).normalize('NFKD').replace(/[^a-z0-9_.-]+/gi, '_').replace(/^[_\-.]+|[_\-.]+$/g, '').slice(0, maxLength) || 'modele';
}

function rgb(color) {
  let hex = typeof color === 'string' ? color.replace(/^#/, '') : '';
  if (/^[0-9a-f]{3}$/i.test(hex)) hex = [...hex].map((char) => char + char).join('');
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    return [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  }
  if (Number.isInteger(color) && color >= 0 && color <= 0xffffff) {
    return [color >> 16, (color >> 8) & 255, color & 255].map((byte) => byte / 255);
  }
  if (color?.length === 3 && Array.from(color).every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) {
    return Array.from(color);
  }
  return [0.54, 0.63, 0.70];
}

function prepare(model) {
  const metres = UNIT_METRES.get(model.unit ?? 'm');
  if (!metres) throw new Error('Choisissez une unité source valide.');
  if (!model.objects?.length) throw new Error('Aucun maillage à exporter.');
  let totalTriangles = 0;
  let totalVertices = 0;
  const objects = model.objects.map((part, index) => {
    const name = label(part.name, 'Objet ' + (index + 1));
    const { positions, indices } = part;
    const vertexCount = positions?.length / 3;
    const indexCount = indices?.length ?? vertexCount;
    if (!Number.isInteger(vertexCount) || vertexCount < 3 || indexCount < 3 || indexCount % 3 !== 0) {
      throw new Error('Maillage invalide dans « ' + name + ' ».');
    }
    for (const value of positions) {
      if (!Number.isFinite(value)) throw new Error('Coordonnée invalide dans « ' + name + ' ».');
    }
    for (const index of indices ?? []) {
      if (!Number.isInteger(index) || index < 0 || index >= vertexCount) {
        throw new Error('Indice de triangle invalide dans « ' + name + ' ».');
      }
    }
    totalVertices += vertexCount;
    totalTriangles += indexCount / 3;
    if (totalTriangles > MAX_TRIANGLES) throw new Error('Le modèle dépasse deux millions de triangles.');
    return { ...part, name, color: rgb(part.color), vertexCount, indexCount };
  });
  return { ...model, name: label(model.name), metres, objects, totalTriangles, totalVertices };
}

function view(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function bytes(size, write) {
  const result = new Uint8Array(size);
  write(view(result));
  return result;
}

function uint32(value) {
  return bytes(4, (output) => output.setUint32(0, value, true));
}

function float32(value) {
  return bytes(4, (output) => output.setFloat32(0, value, true));
}

function sizedFloat(value) {
  if (!Number.isFinite(Math.fround(value))) throw new Error('Coordonnée trop grande pour cet export.');
  return value;
}

function xyz(part, vertex, scale, zUp = false) {
  const index = vertex * 3;
  const x = part.positions[index] * scale;
  const y = part.positions[index + 1] * scale;
  const z = part.positions[index + 2] * scale;
  return zUp ? [x, -z, y] : [x, y, z];
}

function indexAt(part, index) {
  return part.indices ? part.indices[index] : index;
}

function decimal(value) {
  return String(Number(value.toPrecision(12)));
}

function xml(value) {
  return label(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
}

function metadata(part) {
  const result = Object.create(null);
  const properties = Array.isArray(part.properties)
    ? part.properties.map(({ name, value }) => [name, value])
    : Object.entries(part.properties ?? {});
  for (const [key, value] of properties) {
    if (typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) {
      result[label(key, 'Propriété')] = value;
    }
  }
  for (const key of ['description', 'ifcClass', 'manufacturer', 'reference']) {
    if (part[key]) result[key] = String(part[key]);
  }
  return result;
}

function fbxScalar(type, value) {
  if (type === 'S') {
    const text = ENCODER.encode(value);
    return [Uint8Array.of(83), uint32(text.length), text];
  }
  const size = type === 'I' ? 4 : 8;
  return [bytes(size + 1, (output) => {
    output.setUint8(0, type.charCodeAt(0));
    if (type === 'I') output.setInt32(1, value, true);
    else if (type === 'L') output.setBigInt64(1, BigInt(value), true);
    else output.setFloat64(1, value, true);
  })];
}

function fbxArray(type, count, getValue) {
  const itemSize = type === 'i' ? 4 : 8;
  const payload = bytes(count * itemSize, (data) => {
    for (let i = 0; i < count; i++) {
      if (type === 'i') data.setInt32(i * itemSize, getValue(i), true);
      else data.setFloat64(i * itemSize, getValue(i), true);
    }
  });
  const header = bytes(13, (data) => {
    data.setUint8(0, type.charCodeAt(0));
    data.setUint32(1, count, true);
    data.setUint32(9, payload.length, true);
  });
  return [header, payload];
}

function fbxNode(name, values = [], children = []) {
  return { name, values, children };
}

function fbxProperty(name, type, subtype, flags, values, kind = 'I') {
  return fbxNode('P', [
    ...[name, type, subtype, flags].map((text) => fbxScalar('S', text)),
    ...values.map((value) => fbxScalar(kind, value)),
  ]);
}

function exportFbx(model) {
  const scalar = (name, kind, value) => fbxNode(name, [fbxScalar(kind, value)]);
  const properties = (children) => fbxNode('Properties70', [], children);
  const globalSettings = fbxNode('GlobalSettings', [], [
    scalar('Version', 'I', 1000),
    properties([
      ...Object.entries({
        UpAxis: 1, UpAxisSign: 1, FrontAxis: 2, FrontAxisSign: -1,
        CoordAxis: 0, CoordAxisSign: 1, OriginalUpAxis: 1, OriginalUpAxisSign: 1,
      }).map(([key, value]) => fbxProperty(key, 'int', 'Integer', '', [value])),
      fbxProperty('UnitScaleFactor', 'double', 'Number', '', [1], 'D'),
      fbxProperty('OriginalUnitScaleFactor', 'double', 'Number', '', [1], 'D'),
    ]),
  ]);
  const fbxHeader = fbxNode('FBXHeaderExtension', [], [
    scalar('FBXHeaderVersion', 'I', 1003),
    scalar('FBXVersion', 'I', FBX_VERSION),
    scalar('Creator', 'S', 'Atelier BIM'),
  ]);
  const documentId = 1;
  const documents = fbxNode('Documents', [], [
    scalar('Count', 'I', 1),
    fbxNode('Document', [fbxScalar('L', documentId), fbxScalar('S', model.name), fbxScalar('S', 'Scene')], [
      scalar('RootNode', 'L', FBX_ROOT),
    ]),
  ]);
  const definitions = fbxNode('Definitions', [], [
    scalar('Version', 'I', 100),
    scalar('Count', 'I', model.objects.length * 3),
    ...['Geometry', 'Model', 'Material'].map((type) =>
      fbxNode('ObjectType', [fbxScalar('S', type)], [scalar('Count', 'I', model.objects.length)])),
  ]);
  const objects = [];
  const connections = [];
  const connect = (from, to) => {
    connections.push(fbxNode('C', [fbxScalar('S', 'OO'), fbxScalar('L', from), fbxScalar('L', to)]));
  };

  for (const [index, part] of model.objects.entries()) {
    const geometryId = 1000 + 3 * index;
    const modelId = geometryId + 1;
    const materialId = geometryId + 2;
    const idAndName = (id, type, subtype) => [
      fbxScalar('L', id), fbxScalar('S', part.name + '\0\x01' + type), fbxScalar('S', subtype),
    ];
    const materialNumber = [fbxScalar('I', 0)];
    const materialLayer = fbxNode('LayerElementMaterial', materialNumber, [
      scalar('Version', 'I', 101),
      scalar('Name', 'S', ''),
      scalar('MappingInformationType', 'S', 'AllSame'),
      scalar('ReferenceInformationType', 'S', 'IndexToDirect'),
      fbxNode('Materials', [fbxArray('i', 1, () => 0)]),
    ]);
    const layer = fbxNode('Layer', materialNumber, [
      scalar('Version', 'I', 100),
      fbxNode('LayerElement', [], [scalar('Type', 'S', 'LayerElementMaterial'), scalar('TypedIndex', 'I', 0)]),
    ]);
    const geometry = fbxNode('Geometry', idAndName(geometryId, 'Geometry', 'Mesh'), [
      scalar('GeometryVersion', 'I', 124),
      fbxNode('Vertices', [fbxArray('d', part.positions.length, (i) => part.positions[i] * (model.metres * 100))]),
      fbxNode('PolygonVertexIndex', [fbxArray('i', part.indexCount, (i) => {
        const id = indexAt(part, i);
        return i % 3 === 2 ? -id - 1 : id;
      })]),
      materialLayer,
      layer,
    ]);
    const modelNode = fbxNode('Model', idAndName(modelId, 'Model', 'Mesh'), [
      scalar('Version', 'I', 232),
      properties([
        fbxProperty('Lcl Translation', 'Lcl Translation', '', 'A', [0, 0, 0], 'D'),
        fbxProperty('Lcl Rotation', 'Lcl Rotation', '', 'A', [0, 0, 0], 'D'),
        fbxProperty('Lcl Scaling', 'Lcl Scaling', '', 'A', [1, 1, 1], 'D'),
        ...Object.entries(metadata(part)).map(([key, value]) =>
          fbxProperty('BIM_' + key, 'KString', '', 'U', [String(value)], 'S')),
      ]),
      scalar('Shading', 'I', 1),
      scalar('Culling', 'S', 'CullingOff'),
    ]);
    const material = fbxNode('Material', idAndName(materialId, 'Material', ''), [
      scalar('Version', 'I', 102),
      scalar('ShadingModel', 'S', 'lambert'),
      scalar('MultiLayer', 'I', 0),
      properties([
        fbxProperty('DiffuseColor', 'Color', '', 'A', part.color, 'D'),
        fbxProperty('DiffuseFactor', 'double', 'Number', 'A', [1], 'D'),
      ]),
    ]);
    objects.push(geometry, modelNode, material);
    connect(geometryId, modelId);
    connect(materialId, modelId);
    connect(modelId, FBX_ROOT);
  }

  let offset = 0;
  const chunks = [];
  function append(bytes) {
    chunks.push(bytes);
    offset += bytes.length;
  }
  function writeNode({ name, values, children }) {
    const nameBytes = ENCODER.encode(name);
    const header = new Uint8Array(13);
    const headers = view(header);
    const propertyLength = values.reduce((sum, value) =>
      sum + value.reduce((length, data) => length + data.length, 0), 0);
    headers.setUint32(4, values.length, true);
    headers.setUint32(8, propertyLength, true);
    headers.setUint8(12, nameBytes.length);
    append(header);
    append(nameBytes);
    for (const value of values) for (const data of value) append(data);
    for (const child of children) writeNode(child);
    if (children.length) append(FBX_SENTINEL);
    headers.setUint32(0, offset, true);
  }

  append(ENCODER.encode('Kaydara FBX Binary  \0\x1a\0'));
  append(uint32(FBX_VERSION));
  for (const node of [fbxHeader, globalSettings, documents, definitions,
    fbxNode('Objects', [], objects), fbxNode('Connections', [], connections)]) writeNode(node);
  append(FBX_SENTINEL);
  append(FBX_FOOTER_ID);
  append(new Uint8Array(4));
  append(new Uint8Array(16 - offset % 16));
  append(uint32(FBX_VERSION));
  append(new Uint8Array(120));
  append(FBX_END);
  return new Blob(chunks, { type: 'application/octet-stream' });
}

function archiveText(mimeType, writeFiles) {
  const chunks = [];
  const archive = new Zip((error, data) => {
    if (error) throw error;
    chunks.push(data);
  });
  function file(name, write) {
    const entry = new ZipDeflate(name, { level: 3 });
    archive.add(entry);
    let pending = '';
    write((text) => {
      pending += text;
      if (pending.length >= 65_536) {
        entry.push(ENCODER.encode(pending));
        pending = '';
      }
    });
    entry.push(ENCODER.encode(pending), true);
  }
  writeFiles(file);
  archive.end();
  return new Blob(chunks, { type: mimeType });
}

function exportObj(model) {
  const stem = asciiName(model.name);
  return archiveText('application/zip', (file) => {
    file(stem + '.obj', (write) => {
      write('# Atelier BIM\n# This file uses meters as units\nmtllib ' + stem + '.mtl\n');
      let offset = 1;
      for (const [index, part] of model.objects.entries()) {
        const material = 'couleur_' + (index + 1);
        write('o ' + part.name.replace(/#/g, '') + '\nusemtl ' + material + '\n');
        for (let i = 0; i < part.vertexCount; i++) {
          write('v ' + xyz(part, i, model.metres).map(decimal).join(' ') + '\n');
        }
        for (let i = 0; i < part.indexCount; i += 3) {
          write('f ' + (offset + indexAt(part, i)) + ' ' +
            (offset + indexAt(part, i + 1)) + ' ' + (offset + indexAt(part, i + 2)) + '\n');
        }
        offset += part.vertexCount;
      }
    });
    file(stem + '.mtl', (write) => {
      write('# Atelier BIM\n');
      for (const [index, part] of model.objects.entries()) {
        write('newmtl couleur_' + (index + 1) + '\nKd ' + part.color.map(decimal).join(' ') + '\nillum 1\n\n');
      }
    });
  });
}

function exportStl(model) {
  const scale = model.metres * 1000;
  const data = new Uint8Array(84 + 50 * model.totalTriangles);
  data.set(ENCODER.encode('Atelier BIM | millimetres | Z up'));
  const output = view(data);
  output.setUint32(80, model.totalTriangles, true);
  let offset = 84;

  for (const part of model.objects) {
    for (let i = 0; i < part.indexCount; i += 3) {
      const a = xyz(part, indexAt(part, i), scale, true);
      const b = xyz(part, indexAt(part, i + 1), scale, true);
      const c = xyz(part, indexAt(part, i + 2), scale, true);
      const u = b.map((value, axis) => value - a[axis]);
      const v = c.map((value, axis) => value - a[axis]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const length = Math.hypot(...n) || 1;
      for (const value of [...n.map((value) => value / length), ...a, ...b, ...c]) {
        output.setFloat32(offset, sizedFloat(value), true);
        offset += 4;
      }
      offset += 2;
    }
  }
  return new Blob([data], { type: 'model/stl' });
}

function exportPly(model) {
  const header = ENCODER.encode('ply\nformat binary_little_endian 1.0\ncomment Atelier BIM, metres, Y up\n' +
    'element vertex ' + model.totalVertices + '\nproperty float x\nproperty float y\nproperty float z\n' +
    'property uchar red\nproperty uchar green\nproperty uchar blue\n' +
    'element face ' + model.totalTriangles + '\nproperty list uchar uint vertex_indices\nend_header\n');
  const data = new Uint8Array(model.totalVertices * 15 + model.totalTriangles * 13);
  const output = view(data);
  let offset = 0;
  let faceOffset = model.totalVertices * 15;
  let vertexOffset = 0;
  for (const part of model.objects) {
    const color = part.color.map((component) => Math.round(component * 255));
    for (let i = 0; i < part.vertexCount; i++) {
      for (const value of xyz(part, i, model.metres)) {
        output.setFloat32(offset, sizedFloat(value), true);
        offset += 4;
      }
      data.set(color, offset);
      offset += 3;
    }
    for (let i = 0; i < part.indexCount; i += 3) {
      output.setUint8(faceOffset++, 3);
      for (let j = 0; j < 3; j++) {
        output.setUint32(faceOffset, vertexOffset + indexAt(part, i + j), true);
        faceOffset += 4;
      }
    }
    vertexOffset += part.vertexCount;
  }
  return new Blob([header, data], { type: 'application/octet-stream' });
}

function align4(length) {
  return Math.ceil(length / 4) * 4;
}

function linear(component) {
  return component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4;
}

function buildGltf(model) {
  const meshes = [];
  const nodes = [];
  const materials = [];
  const accessors = [];
  const bufferViews = [];
  const sizeOfIndex = (object) => object.vertexCount <= 65_535 ? 2 : 4;
  const data = new Uint8Array(model.objects.reduce((size, object) =>
    size + object.positions.length * 4 + align4(object.indexCount * sizeOfIndex(object)), 0));
  const output = view(data);
  let offset = 0;

  function bufferView(byteLength, target) {
    const id = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength, target });
    return id;
  }
  for (const [id, part] of model.objects.entries()) {
    const positionOffset = bufferView(part.positions.length * 4, 34962);
    const minimum = [Infinity, Infinity, Infinity];
    const maximum = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < part.positions.length; i++) {
      const value = Math.fround(sizedFloat(part.positions[i] * model.metres));
      output.setFloat32(offset, value, true);
      offset += 4;
      const axis = i % 3;
      minimum[axis] = Math.min(minimum[axis], value);
      maximum[axis] = Math.max(maximum[axis], value);
    }
    const indexSize = sizeOfIndex(part);
    const indexOffset = bufferView(part.indexCount * indexSize, 34963);
    for (let i = 0; i < part.indexCount; i++) {
      const value = indexAt(part, i);
      if (indexSize === 2) output.setUint16(offset, value, true);
      else output.setUint32(offset, value, true);
      offset += indexSize;
    }
    offset = align4(offset);

    const positionAccessor = accessors.length;
    accessors.push({
      bufferView: positionOffset, componentType: 5126, count: part.vertexCount, type: 'VEC3',
      min: minimum, max: maximum,
    });
    const indexAccessor = accessors.length;
    accessors.push({
      bufferView: indexOffset, componentType: indexSize === 2 ? 5123 : 5125,
      count: part.indexCount, type: 'SCALAR',
    });
    materials.push({ name: part.name, doubleSided: true, pbrMetallicRoughness: {
      baseColorFactor: [...part.color.map(linear), 1], metallicFactor: 0, roughnessFactor: 0.7,
    } });
    meshes.push({ name: part.name, primitives: [{ attributes: { POSITION: positionAccessor }, indices: indexAccessor, material: id }] });
    nodes.push({ name: part.name, mesh: id, extras: metadata(part) });
  }
  return {
    document: {
      asset: { version: '2.0', generator: 'Atelier BIM' },
      scene: 0, scenes: [{ name: model.name, nodes: nodes.map((_, i) => i) }],
      nodes, meshes, materials, accessors, bufferViews, buffers: [{ byteLength: data.length }],
    },
    data,
  };
}

function exportGlb(model) {
  const { document, data } = buildGltf(model);
  const json = ENCODER.encode(JSON.stringify(document));
  const jsonLength = align4(json.length);
  const header = bytes(20, (output) => {
    for (const [position, value] of [[0, 0x46546c67], [4, 2], [8, 28 + jsonLength + data.length],
      [12, jsonLength], [16, 0x4e4f534a]]) output.setUint32(position, value, true);
  });
  const binaryHeader = bytes(8, (output) => {
    output.setUint32(0, data.length, true);
    output.setUint32(4, 0x004e4942, true);
  });
  return new Blob([header, json, new Uint8Array(jsonLength - json.length).fill(32), binaryHeader, data],
    { type: 'model/gltf-binary' });
}

function exportGltf(model) {
  const { document, data } = buildGltf(model);
  let encoded = '';
  // Multiple of three so that no intermediate block has Base64 padding.
  for (let i = 0; i < data.length; i += 24_576) {
    encoded += btoa(String.fromCharCode(...data.subarray(i, i + 24_576)));
  }
  document.buffers[0].uri = 'data:application/octet-stream;base64,' + encoded;
  return new Blob([JSON.stringify(document)], { type: 'model/gltf+json' });
}

function uint16(value) {
  return bytes(2, (output) => output.setUint16(0, value, true));
}

function cString(value) {
  return ENCODER.encode(value + '\0');
}

function tdsChunk(id, ...content) {
  const payload = content.flat();
  const length = 6 + payload.reduce((sum, data) => sum + data.length, 0);
  return [bytes(6, (output) => {
    output.setUint16(0, id, true);
    output.setUint32(2, length, true);
  }), ...payload];
}

function* splitTds(part) {
  if (part.vertexCount <= 65_535 && part.indexCount / 3 <= 65_535) {
    yield {
      vertices: Array.from({ length: part.vertexCount }, (_, index) => index),
      faces: part.indices ?? Array.from({ length: part.vertexCount }, (_, index) => index),
    };
    return;
  }
  let vertices = [];
  let faces = [];
  let local = new Map();
  for (let i = 0; i < part.indexCount; i += 3) {
    const index = [indexAt(part, i), indexAt(part, i + 1), indexAt(part, i + 2)];
    if (faces.length === 65_535 * 3 || vertices.length + index.filter((value) => !local.has(value)).length > 65_535) {
      yield { vertices, faces };
      vertices = [];
      faces = [];
      local = new Map();
    }
    for (const value of index) {
      if (!local.has(value)) {
        local.set(value, vertices.length);
        vertices.push(value);
      }
      faces.push(local.get(value));
    }
  }
  if (faces.length) yield { vertices, faces };
}

function export3ds(model) {
  const scale = model.metres / UNIT_METRES.get('in');
  const chunks = [tdsChunk(0x0100, float32(1))];
  for (const [partIndex, part] of model.objects.entries()) {
    const text = cString('mat_' + (partIndex + 1));
    const color = Uint8Array.from(part.color, (channel) => Math.round(channel * 255));
    chunks.push(tdsChunk(0xafff, tdsChunk(0xa000, text), tdsChunk(0xa020, tdsChunk(0x0011, color))));
    let piece = 0;
    for (const { vertices, faces } of splitTds(part)) {
      const name = cString(asciiName(part.name, 40) + '_' + (partIndex + 1) + '_' + (++piece));
      const points = bytes(12 * vertices.length, (output) => {
        for (const [index, vertex] of vertices.entries()) {
          xyz(part, vertex, scale, true).forEach((value, axis) =>
            output.setFloat32(index * 12 + axis * 4, sizedFloat(value), true));
        }
      });
      const faceCount = faces.length / 3;
      const triangles = bytes(8 * faceCount, (output) => {
        for (let i = 0; i < faceCount; i++) {
          for (let corner = 0; corner < 3; corner++) {
            output.setUint16(i * 8 + corner * 2, faces[3 * i + corner], true);
          }
          output.setUint16(i * 8 + 6, 7, true);
        }
      });
      const assignedFaces = bytes(2 * faceCount, (output) => {
        for (let i = 0; i < faceCount; i++) output.setUint16(i * 2, i, true);
      });
      const faceMaterial = tdsChunk(0x4130, text, uint16(faceCount), assignedFaces);
      chunks.push(tdsChunk(0x4000, name,
        tdsChunk(0x4100,
          tdsChunk(0x4110, uint16(vertices.length), points),
          tdsChunk(0x4120, uint16(faceCount), triangles, faceMaterial))));
    }
  }
  return new Blob(tdsChunk(0x4d4d, tdsChunk(0x0002, uint32(3)), tdsChunk(0x3d3d, chunks.flat())),
    { type: 'application/octet-stream' });
}

function triangleIsValid(positions, a, b, c) {
  const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
  const ux = positions[b * 3] - ax, uy = positions[b * 3 + 1] - ay, uz = positions[b * 3 + 2] - az;
  const vx = positions[c * 3] - ax, vy = positions[c * 3 + 1] - ay, vz = positions[c * 3 + 2] - az;
  return uy * vz !== uz * vy || uz * vx !== ux * vz || ux * vy !== uy * vx;
}

function make3mfMesh(part) {
  // A printable 3MF model requires consistent, closed edges and outward
  // winding. Keep open geometry exchangeable as a surface resource.
  const validTriangles = new Uint8Array(part.indexCount / 3);
  let triangleCount = 0;
  const edges = part.indexCount <= 750_000 ? new Map() : null;
  let closed = Boolean(edges);
  let volume = 0;
  function addEdge(a, b) {
    const key = Math.min(a, b) * part.vertexCount + Math.max(a, b);
    const winding = a < b ? 1 : -1;
    const first = edges.get(key);
    if (first === undefined) edges.set(key, winding);
    else if (first === -winding) edges.set(key, 0);
    else closed = false;
  }
  const position = part.positions;
  const [ox, oy, oz] = position;
  for (let i = 0; i < part.indexCount; i += 3) {
    const a = indexAt(part, i);
    const b = indexAt(part, i + 1);
    const c = indexAt(part, i + 2);
    if (!triangleIsValid(position, a, b, c)) continue;
    validTriangles[i / 3] = 1;
    triangleCount++;
    if (closed) {
      addEdge(a, b);
      addEdge(b, c);
      addEdge(c, a);
      const px = position[a * 3] - ox, py = position[a * 3 + 1] - oy, pz = position[a * 3 + 2] - oz;
      const qx = position[b * 3] - ox, qy = position[b * 3 + 1] - oy, qz = position[b * 3 + 2] - oz;
      const rx = position[c * 3] - ox, ry = position[c * 3 + 1] - oy, rz = position[c * 3 + 2] - oz;
      volume += px * (qy * rz - qz * ry) + py * (qz * rx - qx * rz) + pz * (qx * ry - qy * rx);
    }
  }
  if (!triangleCount) throw new Error('« ' + part.name + ' » ne contient aucun triangle exportable.');
  if (closed) {
    for (const balance of edges.values()) {
      if (balance !== 0) {
        closed = false;
        break;
      }
    }
  }
  return { validTriangles, type: closed && volume > 0 ? 'model' : 'surface' };
}

const THREE_MF_XML = '<?xml version="1.0" encoding="UTF-8"?>\n';
const OPC_RELATIONS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const THREE_MF_NAMESPACE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
const THREE_MF_RELATION = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';

function export3mf(model) {
  const scale = model.metres * 1000;
  return archiveText('model/3mf', (file) => {
    file('[Content_Types].xml', (write) => write(THREE_MF_XML +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>' +
      '</Types>'));
    file('_rels/.rels', (write) => write(THREE_MF_XML + '<Relationships xmlns="' + OPC_RELATIONS + '">' +
      '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="' + THREE_MF_RELATION + '"/></Relationships>'));
    file('3D/3dmodel.model', (append) => {
      const write = (line) => append(line + '\n');
      append(THREE_MF_XML);
      write('<model unit="millimeter" xml:lang="fr-FR" xmlns="' + THREE_MF_NAMESPACE + '">');
      write('<metadata name="Title">' + xml(model.name) + '</metadata>');
      if (model.author) write('<metadata name="Designer">' + xml(model.author) + '</metadata>');
      if (model.description) write('<metadata name="Description">' + xml(model.description) + '</metadata>');
      write('<resources><basematerials id="1">');
      for (const part of model.objects) {
        const color = part.color.map((channel) => Math.round(channel * 255).toString(16).padStart(2, '0')).join('');
        write('<base name="' + xml(part.name) + '" displaycolor="#' + color.toUpperCase() + '"/>');
      }
      write('</basematerials>');

      for (const [index, part] of model.objects.entries()) {
        const { validTriangles, type } = make3mfMesh(part);
        write('<object id="' + (index + 2) + '" name="' + xml(part.name) + '" type="' + type +
          '" pid="1" pindex="' + index + '"><mesh><vertices>');
        for (let i = 0; i < part.vertexCount; i++) {
          const [x, y, z] = xyz(part, i, scale, true).map(decimal);
          write('<vertex x="' + x + '" y="' + y + '" z="' + z + '"/>');
        }
        write('</vertices><triangles>');
        for (let i = 0; i < validTriangles.length; i++) {
          if (validTriangles[i]) {
            const a = indexAt(part, i * 3), b = indexAt(part, i * 3 + 1), c = indexAt(part, i * 3 + 2);
            write('<triangle v1="' + a + '" v2="' + b + '" v3="' + c + '"/>');
          }
        }
        write('</triangles></mesh></object>');
      }
      write('</resources><build>');
      for (let i = 0; i < model.objects.length; i++) write('<item objectid="' + (i + 2) + '"/>');
      write('</build></model>');
    });
  });
}

const EXPORTERS = new Map([
  ['fbx', exportFbx], ['obj', exportObj], ['stl', exportStl], ['glb', exportGlb],
  ['gltf', exportGltf], ['ply', exportPly], ['3mf', export3mf], ['3ds', export3ds],
]);

export const MESH_EXPORT_FORMATS = Object.freeze([...EXPORTERS.keys()]);

export async function exportMesh(model, format) {
  const exporter = EXPORTERS.get(format);
  if (!exporter) throw new Error('Ce format de maillage n’est pas disponible.');
  return { blob: await exporter(prepare(model)), extension: format === 'obj' ? 'zip' : format };
}
