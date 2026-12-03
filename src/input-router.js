import { BufferGeometry, Color, Float32BufferAttribute, Mesh, MeshStandardMaterial, Uint32BufferAttribute } from 'three';
import { importExtensions, loadModel, makePart } from './importers.js';

const maximumBytes = 250_000_000;
const maximumTriangles = 2_000_000;
const directFormats = new Set([...importExtensions, 'ifc', 'bim.json', 'dwg', 'dxf']);
export const assistedFormats = new Set(['skp', 'gsm', 'rfa']);

export function sourceExtension(filename) {
  const name = filename.toLowerCase();
  return name.endsWith('.bim.json') ? 'bim.json' : name.split('.').at(-1);
}

function scalarProperties(properties) {
  return Object.fromEntries(Object.entries(properties || {}).filter(
    ([, value]) => ['string', 'boolean', 'number'].includes(typeof value),
  ));
}

async function loadPackage(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error('Ce paquet Atelier BIM contient du JSON illisible.');
  }
  if (data?.version !== 1 || !Array.isArray(data.parts) || !data.parts.length) {
    throw new Error('Choisissez un paquet Atelier BIM version 1 contenant au moins une pièce 3D.');
  }

  let triangles = 0;
  const parts = data.parts.map((piece, index) => {
    const { positions, indices, color, name: partName, ifcClass, properties } = piece ?? {};
    const label = typeof partName === 'string' && partName.trim() ? partName : `Élément ${index + 1}`;
    if (!Array.isArray(positions) || positions.length < 9 || positions.length % 3 ||
        !Array.isArray(indices) || indices.length < 3 || indices.length % 3 ||
        !indices.every((value) => Number.isInteger(value) && value >= 0 && value < positions.length / 3)) {
      throw new Error(`Les sommets ou les triangles de « ${label} » sont invalides.`);
    }
    triangles += indices.length / 3;
    if (triangles > maximumTriangles) throw new Error('Le paquet dépasse 2 millions de triangles.');

    const xyz = new Float32Array(positions.length);
    for (let i = 0; i < xyz.length; i += 3) {
      if (![positions[i], positions[i + 1], positions[i + 2]].every(Number.isFinite)) {
        throw new Error(`Le paquet contient des coordonnées illisibles dans « ${label} ».`);
      }
      xyz[i] = positions[i];
      xyz[i + 1] = positions[i + 2];
      xyz[i + 2] = -positions[i + 1];
    }
    if (!xyz.every(Number.isFinite)) throw new Error(`Les coordonnées de « ${label} » dépassent les limites d’affichage.`);

    const rgb = Array.isArray(color) && color.length === 3 &&
      color.every((value) => Number.isFinite(value) && value >= 0 && value <= 1)
      ? '#' + color.map((value) => Math.round(value * 255).toString(16).padStart(2, '0')).join('')
      : '#8197a5';
    const geometry = new BufferGeometry();
    const positionsAttribute = new Float32BufferAttribute(xyz, 3);
    const indicesAttribute = new Uint32BufferAttribute(indices, 1);
    geometry.setAttribute('position', positionsAttribute);
    geometry.setIndex(indicesAttribute);
    geometry.computeVertexNormals();
    const mesh = new Mesh(geometry, new MeshStandardMaterial({ color: new Color(rgb), roughness: 0.65 }));
    return {
      id: `part-${index + 1}`, name: label, positions: positionsAttribute.array,
      indices: indicesAttribute.array, ifcClass, color: rgb, mesh,
      metadata: scalarProperties(properties),
    };
  });

  const metadata = scalarProperties(data.metadata);
  const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : file.name.slice(0, -9);
  const project = {
    name, author: metadata.Auteur, description: metadata.Description, siteName: metadata.Site,
    buildingName: metadata.Bâtiment, storeyName: metadata.Niveau,
  };
  for (const key of ['Auteur', 'Description', 'Site', 'Bâtiment', 'Niveau']) delete metadata[key];
  const sourceFormat = typeof data.sourceFormat === 'string' ? data.sourceFormat.slice(0, 12) : null;
  return { name, filename: file.name, format: sourceFormat || 'BIM JSON', unit: 'm', parts, project, metadata };
}

export async function importModel(files) {
  const models = files.filter((file) => {
    const extension = sourceExtension(file.name);
    return directFormats.has(extension) || assistedFormats.has(extension);
  });
  if (models.length > 1) throw new Error('Sélectionnez un seul modèle avec ses ressources associées.');
  if (!models.length) throw new Error('Choisissez un fichier 3D ou consultez la liste des formats.');
  if (files.reduce((bytes, file) => bytes + file.size, 0) > maximumBytes) {
    throw new Error('La sélection dépasse 250 Mo.');
  }
  const [file] = models;
  const extension = sourceExtension(file.name);
  if (assistedFormats.has(extension)) return { assisted: extension, filename: file.name };
  if (extension === 'bim.json') return { model: await loadPackage(file) };
  if (extension === 'ifc') {
    const { loadIfcModel } = await import('./ifc-import.js');
    return { model: await loadIfcModel(file, makePart) };
  }
  if (extension === 'dwg' || extension === 'dxf') {
    const { loadDwgDrawing, loadDxfDrawing } = await import('./cad/dwg.js');
    try {
      return { model: extension === 'dwg' ? await loadDwgDrawing(file) : await loadDxfDrawing(file) };
    } catch (error) {
      if (error.code === 'DWG_SOLIDS') return { assisted: extension, filename: file.name };
      throw error;
    }
  }
  return { model: await loadModel(files) };
}
