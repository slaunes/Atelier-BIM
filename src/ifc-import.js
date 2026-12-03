import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, MeshStandardMaterial,
  SRGBColorSpace,
} from 'three';
import { IFC_CLASSES } from './ifc.js';

const MAX_TRIANGLES = 2_000_000;
const FALLBACK_COLOR = '#8197a5';
const MANUFACTURER = /^(manufacturer|manufacturername|manufacturname|fabricant|brand)$/i;
const REFERENCE = /^(articlenumber|modelreference|reference|référence|sku|partnumber)$/i;
const QUANTITIES = ['LengthValue', 'AreaValue', 'VolumeValue', 'CountValue', 'WeightValue', 'TimeValue', 'NumberValue'];

function list(value) {
  if (Array.isArray(value)) return value;
  return value == null ? [] : [value];
}

function references(value) {
  if (Array.isArray(value)) return value.flatMap(references);
  if (Array.isArray(value?.value)) return references(value.value);
  return value?.type === 5 && Number.isInteger(value.value) ? [value.value] : [];
}

function scalar(value) {
  const raw = value?.value ?? value;
  return typeof raw === 'string' ? raw.trim() :
    typeof raw === 'boolean' || (typeof raw === 'number' && Number.isFinite(raw)) ? raw : null;
}

function text(value) {
  return String(scalar(value) ?? '');
}

function relatedDefinitions(api, modelId, relationship, relatedKey) {
  const mapping = new Map();
  const identifiers = api.GetLineIDsWithType(modelId, relationship);
  try {
    for (const identifier of identifiers) {
      const relation = api.GetLine(modelId, identifier);
      const definition = references(relation?.[relatedKey]);
      if (!definition.length) continue;
      for (const id of references(relation?.RelatedObjects)) {
        if (!mapping.has(id)) mapping.set(id, []);
        mapping.get(id).push(...definition);
      }
    }
    return mapping;
  } finally {
    identifiers.delete?.();
  }
}

function distinctProperty(properties, names, label, value) {
  if (value === null) return;
  const base = label.slice(0, 255);
  let name = base;
  let index = 2;
  while (names.has(name.toLocaleLowerCase('fr'))) {
    const suffix = ' (' + index++ + ')';
    name = base.slice(0, 255 - suffix.length) + suffix;
  }
  names.add(name.toLocaleLowerCase('fr'));
  properties.push({ name, value: String(value) });
}

function flattenProperty(line, parentName, results, read, visited) {
  const name = text(line?.Name);
  if (!name || visited.has(line.expressID)) return;
  visited.add(line.expressID);

  const label = parentName ? parentName + ' · ' + name : name;
  const children = references(line.HasProperties ?? line.HasQuantities);
  if (children.length) {
    for (const child of children) flattenProperty(read(child), label, results, read, visited);
    return;
  }

  const simple = scalar(line.NominalValue ?? QUANTITIES.map((attribute) => line[attribute]).find(Boolean));
  const multiple = list(line.EnumerationValues ?? line.ListValues)
    .map(scalar)
    .filter((value) => value !== null && value !== '')
    .join(' ; ');
  const bounds = ['LowerBoundValue', 'SetPointValue', 'UpperBoundValue']
    .map((attribute) => scalar(line[attribute]))
    .filter((value) => value !== null && value !== '')
    .join(' / ');
  const value = simple ?? (multiple || bounds);
  if (value !== '' || 'NominalValue' in line) results.push({ name, label, value });
}

function getPropertySet(id, read, cache) {
  if (cache.has(id)) return cache.get(id);
  const set = read(id);
  const name = text(set?.Name);
  const fields = [];
  const visited = new Set();
  for (const property of references(set?.HasProperties ?? set?.Quantities)) {
    flattenProperty(read(property), name, fields, read, visited);
  }
  cache.set(id, fields);
  return fields;
}

function getProductMetadata(api, modelId, id, directSets, typeLinks, cachedSets) {
  const read = (expressId) => api.GetLine(modelId, expressId);
  const element = read(id);
  const sourceClass = api.GetNameFromTypeCode(element?.type ?? api.GetLineType(modelId, id));
  const types = (typeLinks.get(id) ?? []).map(read).filter(Boolean);
  const typeName = types.length ? api.GetNameFromTypeCode(types[0].type) : '';
  const inferredClass = typeName.endsWith('Type') ? typeName.slice(0, -4) : '';
  const ifcClass = IFC_CLASSES.includes(sourceClass) ? sourceClass :
    IFC_CLASSES.includes(inferredClass) ? inferredClass : IFC_CLASSES[0];
  const name = text(element?.Name) || (sourceClass.startsWith('Ifc') ? sourceClass : 'Élément') + ' #' + id;
  const properties = [];
  const names = new Set();
  distinctProperty(properties, names, 'GlobalId IFC source', scalar(element?.GlobalId));
  distinctProperty(properties, names, 'Classe IFC source', sourceClass.startsWith('Ifc') ? sourceClass : null);
  distinctProperty(properties, names, 'Type IFC source', typeName || null);
  distinctProperty(properties, names, 'Repère', scalar(element?.Tag));
  distinctProperty(properties, names, 'Type déclaré', scalar(element?.ObjectType));

  const typeSets = types.flatMap((type) => references(type.HasPropertySets));
  const setIds = new Set([...(directSets.get(id) ?? []), ...typeSets]);
  let manufacturer = '';
  let reference = '';
  for (const setId of setIds) {
    for (const field of getPropertySet(setId, read, cachedSets)) {
      distinctProperty(properties, names, field.label, field.value);
      const standard = field.name.replace(/\s*\([^)]*\)\s*$/, '').trim();
      if (!manufacturer && MANUFACTURER.test(standard)) manufacturer = String(field.value);
      if (!reference && REFERENCE.test(standard)) reference = String(field.value);
    }
  }

  return {
    name, ifcClass,
    metadata: { description: text(element?.Description), manufacturer, reference, properties },
  };
}

function firstEntity(api, modelId, type) {
  const identifiers = api.GetLineIDsWithType(modelId, type);
  try {
    return identifiers.size() ? api.GetLine(modelId, identifiers.get(0)) : null;
  } finally {
    identifiers.delete?.();
  }
}

function getProject(api, modelId, webIfc) {
  const project = firstEntity(api, modelId, webIfc.IFCPROJECT);
  const site = firstEntity(api, modelId, webIfc.IFCSITE);
  const building = firstEntity(api, modelId, webIfc.IFCBUILDING);
  const storey = firstEntity(api, modelId, webIfc.IFCBUILDINGSTOREY);
  const header = api.GetHeaderLine(modelId, webIfc.FILE_NAME);
  const authors = list(header?.arguments?.[2]).map(text).filter(Boolean);
  return Object.fromEntries(Object.entries({
    name: text(project?.Name ?? project?.LongName),
    description: text(project?.Description),
    author: authors.join(', '),
    siteName: text(site?.Name ?? site?.LongName),
    buildingName: text(building?.Name ?? building?.LongName),
    storeyName: text(storey?.Name ?? storey?.LongName),
  }).filter(([, value]) => value));
}

function getMesh(placed, geometry, materials) {
  const components = geometry.vertices;
  const position = new Float32Array(components.length / 2);
  const normal = new Float32Array(position.length);

  for (let i = 0, j = 0; i < components.length; i += 6, j += 3) {
    position[j] = components[i];
    position[j + 1] = components[i + 1];
    position[j + 2] = components[i + 2];
    normal[j] = components[i + 3];
    normal[j + 1] = components[i + 4];
    normal[j + 2] = components[i + 5];
  }

  const buffer = new BufferGeometry()
    .setAttribute('position', new BufferAttribute(position, 3))
    .setAttribute('normal', new BufferAttribute(normal, 3))
    .setIndex(new BufferAttribute(geometry.indices, 1));
  const rgba = placed.color;
  const color = placed.hasColor && [rgba?.x, rgba?.y, rgba?.z].every(Number.isFinite)
    ? new Color().setRGB(rgba.x, rgba.y, rgba.z, SRGBColorSpace) : new Color(FALLBACK_COLOR);
  const opacity = Number.isFinite(rgba?.w) ? Math.min(1, Math.max(0, rgba.w)) : 1;
  const key = color.getHexString() + '/' + opacity;
  if (!materials.has(key)) {
    materials.set(key, new MeshStandardMaterial({
      color, opacity, transparent: opacity < 1, roughness: 0.72, metalness: 0.12, side: DoubleSide,
    }));
  }
  const mesh = new Mesh(buffer, materials.get(key));
  mesh.matrixWorld.fromArray(placed.flatTransformation);
  return mesh;
}

function readGeometry(api, modelId, placed) {
  const geometry = api.GetGeometry(modelId, placed.geometryExpressID);
  try {
    const vertexSize = geometry.GetVertexDataSize();
    const indexSize = geometry.GetIndexDataSize();
    if (vertexSize < 18 || vertexSize % 6 !== 0 || indexSize < 3 || indexSize % 3 !== 0) return null;
    return {
      vertices: api.GetVertexArray(geometry.GetVertexData(), vertexSize),
      indices: api.GetIndexArray(geometry.GetIndexData(), indexSize),
    };
  } finally {
    geometry.delete();
  }
}

export async function loadIfcModel(file, makePart) {
  const [webIfc, { default: wasm }, buffer] = await Promise.all([
    import('web-ifc'),
    import('web-ifc/web-ifc.wasm'),
    file.arrayBuffer(),
  ]);
  const firstBytes = new TextDecoder().decode(buffer.slice(0, 512));
  if (!/^\s*ISO-10303-21;/i.test(firstBytes)) {
    throw new Error('Fichier IFC illisible. Sélectionnez un fichier IFC STEP au format .ifc.');
  }

  const api = new webIfc.IfcAPI();
  try {
    await api.Init(() => wasm, true);
  } catch {
    throw new Error('Le moteur IFC nécessite un navigateur compatible WebAssembly.');
  }
  try {
    api.SetLogLevel(webIfc.LogLevel.LOG_LEVEL_ERROR);
    let modelId;
    try {
      modelId = api.OpenModel(new Uint8Array(buffer), { COORDINATE_TO_ORIGIN: false });
    } catch {
      modelId = -1;
    }
    if (modelId < 0) throw new Error('Le fichier IFC est illisible ou utilise une version incompatible.');
    const schema = api.GetModelSchema(modelId);
    const directSets = relatedDefinitions(api, modelId, webIfc.IFCRELDEFINESBYPROPERTIES, 'RelatingPropertyDefinition');
    const typeLinks = relatedDefinitions(api, modelId, webIfc.IFCRELDEFINESBYTYPE, 'RelatingType');
    const cachedSets = new Map();
    const materials = new Map();
    const parts = [];
    let triangles = 0;
    let oversized = false;
    api.StreamAllMeshes(modelId, (flat) => {
      if (oversized) return;
      const meshes = [];
      for (let j = 0; j < flat.geometries.size(); j++) {
        const placed = flat.geometries.get(j);
        if (placed.geomType !== webIfc.GEOM_TRIANGLES) continue;
        const mesh = readGeometry(api, modelId, placed);
        if (!mesh) continue;
        triangles += mesh.indices.length / 3;
        if (triangles > MAX_TRIANGLES) {
          oversized = true;
          return;
        }
        meshes.push(getMesh(placed, mesh, materials));
      }
      if (!meshes.length) return;

      const { name, ifcClass, metadata } = getProductMetadata(api, modelId, flat.expressID, directSets, typeLinks, cachedSets);
      parts.push(makePart('ifc-' + flat.expressID, name, meshes, { ifcClass, metadata }));
    });
    if (oversized) throw new Error('Le modèle dépasse la limite de 2 millions de triangles.');
    if (!parts.length) throw new Error('Ce fichier IFC ne contient aucune surface 3D exploitable.');
    const project = getProject(api, modelId, webIfc);
    return {
      name: project.name || file.name.replace(/\.ifc$/i, ''),
      filename: file.name, format: 'IFC', unit: 'm', schema, parts, project,
    };
  } finally {
    api.Dispose();
  }
}
