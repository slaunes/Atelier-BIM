import { Group, Vector3 } from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { TDSLoader } from 'three/addons/loaders/TDSLoader.js';

const decoder = new TextDecoder();
const FBX_HEADER = 'Kaydara FBX Binary  \0\x1a\0';
const FBX_SETTINGS = new Set(['UpAxis', 'UpAxisSign', 'UnitScaleFactor']);
const UNIT_IN_CM = [['mm', 0.1], ['cm', 1], ['m', 100], ['in', 2.54], ['ft', 30.48]];

function extractScalarProperties(view, start, end) {
  const properties = [];
  while (start < end && properties.length < 5) {
    const type = String.fromCharCode(view.getUint8(start++));
    if (type === 'S') {
      const length = view.getUint32(start, true);
      start += 4;
      if (length > end - start) return [];
      properties.push(decoder.decode(new Uint8Array(view.buffer, start, length)));
      start += length;
    } else if (type === 'I' || type === 'F') {
      properties.push(type === 'I' ? view.getInt32(start, true) : view.getFloat32(start, true));
      start += 4;
    } else if (type === 'D' || type === 'L') {
      properties.push(type === 'D' ? view.getFloat64(start, true) : Number(view.getBigInt64(start, true)));
      start += 8;
    } else if (type === 'Y') {
      properties.push(view.getInt16(start, true));
      start += 2;
    } else {
      return [];
    }
  }
  return properties;
}

function binaryFbxSettings(buffer) {
  const view = new DataView(buffer);
  const wideOffsets = view.getUint32(23, true) >= 7500;
  const width = wideOffsets ? 8 : 4;
  const headerSize = 3 * width + 1;
  const index = (at) => wideOffsets ? Number(view.getBigUint64(at, true)) : view.getUint32(at, true);
  const settings = new Map();

  function scan(start, limit, context) {
    while (start + headerSize <= limit) {
      const end = index(start);
      if (end === 0) break;
      const length = view.getUint8(start + 3 * width);
      const nameStart = start + headerSize;
      const payload = nameStart + length;
      const propertiesEnd = payload + index(start + 2 * width);
      if (end > limit || payload > end || propertiesEnd > end || end <= start) {
        throw new Error('Le fichier FBX contient un en-tête binaire invalide.');
      }
      const name = decoder.decode(new Uint8Array(buffer, nameStart, length));
      if ((context === '' && name === 'GlobalSettings') ||
          (context === 'GlobalSettings' && (name === 'Properties70' || name === 'Properties60'))) {
        scan(propertiesEnd, end, name);
        if (context === '') return;
      }
      if ((context === 'Properties70' && name === 'P') || (context === 'Properties60' && name === 'Property')) {
        const [key, ...values] = extractScalarProperties(view, payload, propertiesEnd);
        const value = values.at(-1);
        if (FBX_SETTINGS.has(key) && Number.isFinite(value)) settings.set(key, value);
      }
      start = end;
    }
  }

  scan(27, buffer.byteLength, '');
  return settings;
}

function fbxSettings(buffer) {
  if (decoder.decode(buffer.slice(0, 23)) === FBX_HEADER) return binaryFbxSettings(buffer);
  const text = decoder.decode(buffer);
  const section = /^[ \t]*GlobalSettings\s*:\s*\{([\s\S]*?)^\}/m.exec(text)?.[1] ?? '';
  const settings = new Map();
  for (const row of section.matchAll(/^[ \t]*(?:P|Property)\s*:\s*"([^"]+)"\s*,([^\r\n]+)/gm)) {
    const value = Number(row[2].split(',').at(-1).trim());
    if (FBX_SETTINGS.has(row[1]) && Number.isFinite(value)) settings.set(row[1], value);
  }
  return settings;
}

export function parseFbx(buffer, manager) {
  const settings = fbxSettings(buffer);
  const scene = new FBXLoader(manager).parse(buffer, '');
  const centimeters = settings.get('UnitScaleFactor') ?? scene.userData.unitScaleFactor ?? 1;
  if (!Number.isFinite(centimeters) || centimeters <= 0) {
    throw new Error('Le fichier FBX indique une unité invalide.');
  }
  const unit = UNIT_IN_CM.find(([, factor]) => Math.abs(centimeters - factor) < factor * 1e-7)?.[0] ?? 'm';
  const root = new Group();
  if (unit === 'm') root.scale.setScalar(centimeters / 100);
  const axis = settings.get('UpAxis') ?? 1;
  const sign = settings.get('UpAxisSign') < 0 ? -1 : 1;
  if (Number.isInteger(axis) && axis >= 0 && axis < 3) {
    const sourceUp = new Vector3().setComponent(axis, sign);
    root.quaternion.setFromUnitVectors(sourceUp, new Vector3(0, 1, 0));
  }
  root.add(scene);
  return { root, unit };
}

// Verify the nested streams traversed by TDSLoader. A zero-length chunk
// otherwise leaves the reader on the same byte indefinitely.
function checkTdsChunks(buffer) {
  const view = new DataView(buffer);
  const containers = new Set([
    0x4d4d, 0x3daa, 0xc23d, 0x3d3d, 0x4100, 0xafff,
    0xa010, 0xa020, 0xa030, 0xa040, 0xa050,
    0xa200, 0xa204, 0xa210, 0xa230,
  ]);
  const invalid = () => new Error('Le fichier 3DS contient un bloc incomplet ou invalide.');

  function scan(start, limit, depth) {
    if (depth > 12) throw invalid();
    while (start < limit) {
      if (start + 6 > limit) throw invalid();
      const type = view.getUint16(start, true);
      const length = view.getUint32(start + 2, true);
      const end = start + length;
      if (length < 6 || end > limit) throw invalid();
      let data = start + 6;
      if (type === 0x4000) {
        while (data < end && view.getUint8(data++) !== 0) {}
        if (view.getUint8(data - 1) !== 0) throw invalid();
        scan(data, end, depth + 1);
      } else if (type === 0x4120) {
        if (data + 2 > end) throw invalid();
        data += 2 + view.getUint16(data, true) * 8;
        if (data > end) throw invalid();
        scan(data, end, depth + 1);
      } else if (containers.has(type)) {
        scan(data, end, depth + 1);
      }
      start = end;
    }
  }

  if (buffer.byteLength < 6 || ![0x4d4d, 0x3daa, 0xc23d].includes(view.getUint16(0, true))) throw invalid();
  scan(0, buffer.byteLength, 0);
}

export function parse3ds(buffer, manager) {
  checkTdsChunks(buffer);
  // The loader applies the embedded master scale. The original 3D Studio
  // system unit is the inch. Authors of exchange files can override it.
  const scene = new TDSLoader(manager).parse(buffer, '');
  const root = new Group();
  root.rotateX(-Math.PI / 2);
  root.add(scene);
  return { root, unit: 'in' };
}
