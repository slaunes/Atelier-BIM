const magic = new Uint8Array([0x41, 0x54, 0x45, 0x4c, 0x49, 0x45, 0x52, 0x01]);
const headerSize = magic.length + 4;
const maximumSources = 512;
const maximumSourceBytes = 250_000_000;
const maximumManifestBytes = 32_000_000;

export const workFileExtension = '.atelierbim';

function describeFile(file) {
  return {
    name: file.name,
    size: file.size,
    type: file.type,
    relativePath: file.webkitRelativePath || '',
  };
}

function validateSources(sources) {
  if (!Array.isArray(sources) || !sources.length || sources.length > maximumSources) {
    throw new Error('Le projet doit contenir un modèle et au plus 511 fichiers associés.');
  }
  let size = 0;
  for (const source of sources) {
    if (!source || typeof source.name !== 'string' || !source.name || source.name.length > 4096 ||
        typeof source.type !== 'string' || source.type.length > 400 ||
        typeof source.relativePath !== 'string' || source.relativePath.length > 16_384 ||
        !Number.isSafeInteger(source.size) || source.size < 0) {
      throw new Error('Le projet contient une entrée de fichier invalide.');
    }
    size += source.size;
    if (size > maximumSourceBytes) throw new Error('Les fichiers source du projet dépassent 250 Mo.');
  }
  return size;
}

export function saveWorkFile(files, snapshot) {
  const sources = files.map(describeFile);
  validateSources(sources);
  const manifest = new TextEncoder().encode(JSON.stringify({ sources, snapshot }));
  if (manifest.length > maximumManifestBytes) throw new Error('Les métadonnées du projet dépassent 32 Mo.');
  const header = new Uint8Array(headerSize);
  header.set(magic);
  new DataView(header.buffer).setUint32(magic.length, manifest.length, true);
  return new Blob([header, manifest, ...files], { type: 'application/x-atelier-bim' });
}

export async function openWorkFile(file) {
  if (file.size < headerSize || file.size > maximumSourceBytes + maximumManifestBytes + headerSize) {
    throw new Error('Le fichier projet est incomplet ou sa taille dépasse les limites.');
  }
  const header = new Uint8Array(await file.slice(0, headerSize).arrayBuffer());
  if (!magic.every((byte, index) => header[index] === byte)) {
    throw new Error('Ce fichier n’est pas un projet Atelier BIM compatible.');
  }
  const manifestLength = new DataView(header.buffer).getUint32(magic.length, true);
  let start = headerSize + manifestLength;
  if (manifestLength === 0 || manifestLength > maximumManifestBytes || start > file.size) {
    throw new Error('L’en-tête du projet est illisible.');
  }
  let contents;
  try {
    contents = JSON.parse(await file.slice(headerSize, start).text());
  } catch {
    throw new Error('Les métadonnées du projet sont illisibles.');
  }
  if (!contents?.snapshot || typeof contents.snapshot !== 'object' || Array.isArray(contents.snapshot)) {
    throw new Error('L’état du projet est introuvable.');
  }
  if (start + validateSources(contents.sources) !== file.size) {
    throw new Error('Les fichiers source du projet sont incomplets.');
  }
  const files = contents.sources.map(({ name, size, type, relativePath }) => {
    const entry = new File([file.slice(start, start + size)], name, { type });
    start += size;
    if (relativePath) Object.defineProperty(entry, 'webkitRelativePath', { value: relativePath });
    return entry;
  });
  return { files, snapshot: contents.snapshot };
}
