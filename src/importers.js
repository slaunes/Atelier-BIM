import {
  Color,
  Group,
  LoadingManager,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Vector3,
} from 'three';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { unzipSync } from 'three/addons/libs/fflate.module.js';
import { parse3ds, parseFbx } from './cad-mesh.js';

export const importExtensions = ['glb', 'gltf', 'obj', 'stl', 'ply', '3mf', 'fbx', '3ds'];
const MAX_BYTES = 250_000_000;
const MAX_TRIANGLES = 2_000_000;
const FROM_Z_UP = new Matrix4().makeRotationX(-Math.PI / 2);
const defaultColor = new Color('#8197a5');

function triangleGeometry(geometry) {
  const mesh = new Mesh(geometry, new MeshStandardMaterial({
    color: geometry.hasAttribute('color') ? '#ffffff' : defaultColor,
    vertexColors: geometry.hasAttribute('color'),
    metalness: 0.13,
    roughness: 0.52,
  }));
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  return mesh;
}

function getMaterialColor(mesh) {
  const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  if (material?.vertexColors) {
    const colors = mesh.geometry.getAttribute('color');
    if (colors?.count) {
      const rgb = new Color(0, 0, 0);
      const step = Math.max(1, Math.floor(colors.count / 48));
      let count = 0;
      for (let i = 0; i < colors.count; i += step) {
        rgb.r += colors.getX(i);
        rgb.g += colors.getY(i);
        rgb.b += colors.getZ(i);
        count++;
      }
      if (count) return '#' + rgb.multiplyScalar(1 / count).getHexString();
    }
  }
  return '#' + (material?.color ?? defaultColor).getHexString();
}

function ranges(mesh) {
  const geometry = mesh.geometry;
  const available = geometry.index?.count ?? geometry.getAttribute('position').count;
  const start = Math.min(available, geometry.drawRange.start);
  const end = Math.min(available, start + geometry.drawRange.count);
  const count = Math.floor((end - start) / 3) * 3;
  return { start, count };
}

function validIndex(value, count) {
  return Number.isInteger(value) && value >= 0 && value < count;
}

export function makePart(id, name, meshes, options = {}) {
  const vertex = new Vector3();
  const vertexCount = meshes.reduce((sum, mesh) => sum + mesh.geometry.getAttribute('position').count, 0);
  const indexCount = meshes.reduce((sum, mesh) => sum + ranges(mesh).count, 0);
  const positions = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(indexCount);
  const display = new Group();
  let vertexOffset = 0;
  let indexOffset = 0;

  for (const mesh of meshes) {
    const geometry = mesh.geometry;
    const count = geometry.getAttribute('position').count;
    const index = geometry.index;
    const { start, count: drawable } = ranges(mesh);
    const flipped = mesh.matrixWorld.determinant() < 0;
    const deforming = mesh.isSkinnedMesh || mesh.morphTargetInfluences?.some(value => value !== 0);
    for (let i = 0; i < count; i++) {
      mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld);
      vertex.toArray(positions, (vertexOffset + i) * 3);
    }

    for (let i = start; i < start + drawable; i += 3) {
      const a = index ? index.getX(i) : i;
      const b = index ? index.getX(i + 1) : i + 1;
      const c = index ? index.getX(i + 2) : i + 2;
      if (!validIndex(a, count) || !validIndex(b, count) || !validIndex(c, count)) {
        throw new Error('Le modèle contient des indices de maillage invalides.');
      }
      indices[indexOffset++] = vertexOffset + a;
      indices[indexOffset++] = vertexOffset + (flipped ? c : b);
      indices[indexOffset++] = vertexOffset + (flipped ? b : c);
    }

    let displayGeometry = geometry;
    if (deforming) {
      displayGeometry = geometry.clone();
      displayGeometry.morphAttributes = {};
      for (let i = 0; i < count; i++) {
        mesh.getVertexPosition(i, vertex);
        displayGeometry.getAttribute('position').setXYZ(i, vertex.x, vertex.y, vertex.z);
      }
      displayGeometry.computeVertexNormals();
    }
    const visual = new Mesh(displayGeometry, mesh.material);
    visual.matrix.copy(mesh.matrixWorld);
    visual.matrixAutoUpdate = false;
    visual.userData.partId = id;
    display.add(visual);
    vertexOffset += count;
  }

  if (positions.some(value => !Number.isFinite(value))) {
    throw new Error('Le modèle contient des coordonnées hors plage.');
  }
  return {
    id,
    name,
    positions,
    indices,
    mesh: display,
    color: options.color ?? getMaterialColor(meshes[0]),
    ifcClass: options.ifcClass ?? 'IfcBuildingElementProxy',
    metadata: options.metadata ?? {},
  };
}

function createLocalResources(files, optional) {
  const manager = new LoadingManager();
  const byPath = new Map();
  const urls = new Map();
  const embeddedUrls = new Set();
  const base = new URL('https://bim.invalid/');
  const fallbackPixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAP///////yH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

  for (const file of files) {
    byPath.set(file.name.toLowerCase(), file);
    if (file.webkitRelativePath) byPath.set(file.webkitRelativePath.toLowerCase(), file);
  }

  manager.setURLModifier(url => {
    if (/^blob:/i.test(url)) embeddedUrls.add(url);
    if (/^(blob:|data:)/i.test(url)) return url;
    let path = url;
    try {
      path = decodeURIComponent(new URL(url, base).pathname).replace(/^\//, '');
    } catch {}
    const basename = path.split('/').at(-1);
    const file = byPath.get(path.toLowerCase()) ?? byPath.get(basename.toLowerCase());
    if (!file) {
      if (optional) return fallbackPixel;
      throw new Error(`Ressource manquante « ${basename} ». Sélectionnez le fichier principal avec ses ressources.`);
    }
    if (!urls.has(file)) urls.set(file, URL.createObjectURL(file));
    return urls.get(file);
  });

  return {
    manager,
    dispose() {
      urls.forEach(url => URL.revokeObjectURL(url));
      embeddedUrls.forEach(url => URL.revokeObjectURL(url));
    },
  };
}

async function parseTexturedModel(files, parse) {
  const resources = createLocalResources(files, true);
  let hasTextures = false;
  const loaded = new Promise((resolve) => { resources.manager.onLoad = resolve; });
  resources.manager.onStart = () => { hasTextures = true; };
  try {
    const result = parse(resources.manager);
    if (hasTextures) await loaded;
    return result;
  } finally {
    resources.dispose();
  }
}

function objUnit(source) {
  const declared = /^\s*#\s*This file uses (millimeters|centimeters|meters|inches|feet) as units\b/im
    .exec(source)?.[1]?.toLowerCase();
  return { millimeters: 'mm', centimeters: 'cm', meters: 'm', inches: 'in', feet: 'ft' }[declared] ?? 'm';
}

function modelFromMesh(filename, root, unit) {
  const meshes = [];
  root.updateMatrixWorld(true);
  const instanceMatrix = new Matrix4();
  let triangles = 0;
  const register = (mesh, name, metadata) => {
    const { count } = ranges(mesh);
    if (count === 0) return;
    triangles += count / 3;
    if (triangles > MAX_TRIANGLES) throw new Error('Le modèle dépasse la limite de 2 millions de triangles.');
    meshes.push({ mesh, name, metadata });
  };

  root.traverseVisible(object => {
    if (!object.isMesh || !object.geometry.getAttribute('position')) return;
    const names = [object.userData.name, object.name, object.parent?.userData.name, object.parent?.name];
    const name = names.find(value => typeof value === 'string' && value.trim()) ?? '';
    const metadata = Object.fromEntries(
      Object.entries(object.userData)
        .filter(([key, value]) => !['name', 'gltfExtensions'].includes(key) && ['string', 'number', 'boolean'].includes(typeof value))
        .map(([key, value]) => [key, String(value)]),
    );
    if (!object.isInstancedMesh) {
      register(object, name, metadata);
      return;
    }
    for (let i = 0; i < object.count; i++) {
      object.getMatrixAt(i, instanceMatrix);
      const mesh = new Mesh(object.geometry, object.material);
      mesh.matrixWorld.multiplyMatrices(object.matrixWorld, instanceMatrix);
      register(mesh, name ? `${name} · ${i + 1}` : '', { ...metadata });
    }
  });

  if (meshes.length === 0) throw new Error('Aucune surface triangulée trouvée dans ce fichier.');
  const dot = filename.lastIndexOf('.');
  const parts = meshes.map(({ mesh, name, metadata }, index) =>
    makePart(`part-${index + 1}`, name || `Élément ${index + 1}`, [mesh], { metadata }),
  );
  return {
    name: filename.slice(0, dot),
    filename,
    format: filename.slice(dot + 1).toUpperCase(),
    unit,
    parts,
  };
}

function get3mfUnit(buffer) {
  let uncompressedSize = 0;
  const entries = unzipSync(new Uint8Array(buffer), {
    filter(file) {
      uncompressedSize += file.originalSize;
      if (uncompressedSize > MAX_BYTES) throw new Error('Les ressources décompressées du fichier 3MF dépassent 250 Mo.');
      return /\.model$/.test(file.name.toLowerCase()) || file.name === '_rels/.rels';
    },
  });
  const decoder = new TextDecoder();
  const relationships = entries['_rels/.rels'];
  const target = relationships && Array.from(
    new DOMParser().parseFromString(decoder.decode(relationships), 'application/xml').getElementsByTagName('Relationship'),
  ).find(node => node.getAttribute('Type')?.endsWith('/3dmodel'))?.getAttribute('Target');
  const model = entries[target?.replace(/^\//, '')] ?? Object.entries(entries).find(([path]) => path.toLowerCase().endsWith('.model'))?.[1];
  const measurement = model && /<model\b[^>]*\bunit=["']([^"']+)["']/i.exec(decoder.decode(model))?.[1];
  const units = {
    micron: ['mm', 0.001],
    millimeter: ['mm', 1],
    centimeter: ['cm', 1],
    meter: ['m', 1],
    inch: ['in', 1],
    foot: ['ft', 1],
  };
  return units[measurement?.toLowerCase()] ?? units.millimeter;
}

function rotateFromZUp(root, scale = 1) {
  const wrapped = new Group();
  wrapped.applyMatrix4(FROM_Z_UP);
  wrapped.scale.multiplyScalar(scale);
  wrapped.add(root);
  return wrapped;
}

function isPlySurface(buffer) {
  const header = new TextDecoder().decode(buffer.slice(0, 65_536)).split('end_header', 1)[0];
  return /(?:^|\n)element\s+face\s+[1-9]\d*\b/i.test(header);
}

export async function loadModel(inputFiles) {
  const files = Array.from(inputFiles);
  const sources = files.filter(file => importExtensions.includes(file.name.toLowerCase().split('.').at(-1)));
  if (sources.length === 0) throw new Error('Choisissez un modèle OBJ, STL, GLB, glTF, PLY, 3MF, FBX ou 3DS.');
  if (sources.length > 1) throw new Error('Sélectionnez un seul modèle 3D avec ses fichiers associés.');
  if (files.reduce((size, file) => size + file.size, 0) > MAX_BYTES) {
    throw new Error('La sélection dépasse 250 Mo.');
  }

  const file = sources[0];
  const extension = file.name.toLowerCase().split('.').at(-1);
  let unit = 'm';
  let root;

  if (extension === 'obj') {
    const source = await file.text();
    const loader = new OBJLoader();
    unit = objUnit(source);
    const namedMaterial = source.match(/^\s*mtllib\s+(.+)$/m)?.[1]?.trim();
    const materialFile = files.find(item => item.name.toLowerCase() === namedMaterial?.split(/[\\/]/).at(-1)?.toLowerCase()) ??
      files.find(item => !namedMaterial && item.name.toLowerCase().endsWith('.mtl'));

    if (materialFile) {
      const sourceMaterial = await materialFile.text();
      root = await parseTexturedModel(files, (manager) => {
        loader.setMaterials(new MTLLoader(manager).parse(sourceMaterial, ''));
        return loader.parse(source);
      });
    } else {
      root = loader.parse(source);
    }
  } else {
    const buffer = await file.arrayBuffer();
    if (extension === 'gltf' || extension === 'glb') {
      const resources = createLocalResources(files, false);
      try {
        const asset = await new GLTFLoader(resources.manager).parseAsync(buffer, '');
        root = asset.scene ?? asset.scenes[0];
        if (!root) throw new Error('Le modèle ne contient aucune scène.');
      } catch (error) {
        if (/draco|meshopt|ktx2/i.test(error.message)) {
          throw new Error('Ce glTF utilise une compression non prise en charge. Réexportez-le sans compression Draco, Meshopt ni KTX2.');
        }
        throw error;
      } finally {
        resources.dispose();
      }
    } else if (extension === 'fbx' || extension === '3ds') {
      const parse = extension === 'fbx' ? parseFbx : parse3ds;
      ({ root, unit } = await parseTexturedModel(files, (manager) => parse(buffer, manager)));
    } else if (extension === 'stl') {
      unit = 'mm';
      root = rotateFromZUp(triangleGeometry(new STLLoader().parse(buffer)));
    } else if (extension === 'ply') {
      if (!isPlySurface(buffer)) throw new Error('Ce fichier PLY contient un nuage de points sans faces.');
      root = triangleGeometry(new PLYLoader().parse(buffer));
    } else {
      const [measurement, scale] = get3mfUnit(buffer);
      unit = measurement;
      root = rotateFromZUp(new ThreeMFLoader().parse(buffer), scale);
    }
  }
  return modelFromMesh(file.name, root, unit);
}
