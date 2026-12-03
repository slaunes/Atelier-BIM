import DxfParser from 'dxf-parser';
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Mesh, MeshStandardMaterial, Uint32BufferAttribute } from 'three';

const MAX_DWG_BYTES = 32_000_000;
const MAX_POINTS = 350_000;
const MAX_BLOCK_DEPTH = 20;
const TAU = 2 * Math.PI;
const STANDARD_UNITS = { 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' };
const ACIS_SOLIDS = new Set(['3DSOLID', 'BODY', 'SURFACE', 'EXTRUDEDSURFACE', 'SWEPTSURFACE', 'REVOLVEDSURFACE', 'LOFTEDSURFACE']);
const identity = [1, 0, 0, 1, 0, 0];

let engineReady = false;

async function createEngineUrl(base64) {
  const zipped = Uint8Array.from(atob(base64), (byte) => byte.charCodeAt(0));
  const wasm = await new Response(new Blob([zipped]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  return URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }));
}

async function readDwg(file) {
  if (file.size > MAX_DWG_BYTES) throw new Error('L’aperçu DWG accepte des dessins de 32 Mo au maximum.');
  const engine = await import('atelier:dwg-engine');
  const engineUrl = engineReady ? undefined : await createEngineUrl(engine.gzipWasm);
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const dxf = await engine.transcodeDwgToDxf(bytes, engineUrl);
    engineReady = true;
    return new TextDecoder().decode(dxf);
  } finally {
    if (engineUrl) URL.revokeObjectURL(engineUrl);
  }
}

function dxfInfo(source) {
  const sourceLines = source.split(/\r?\n/);
  const weights = new Map();
  let currentEntity = '';
  let currentHandle = '';
  let splineWeights = [];
  let solids = false;
  for (let i = 0; i + 1 < sourceLines.length; i += 2) {
    const code = Number(sourceLines[i].trim());
    const value = sourceLines[i + 1].trim();
    if (code === 0) {
      if (currentEntity === 'SPLINE' && currentHandle && splineWeights.length) {
        weights.set(currentHandle, splineWeights);
      }
      currentEntity = value;
      currentHandle = '';
      splineWeights = [];
      if (ACIS_SOLIDS.has(value)) solids = true;
    } else if (currentEntity === 'SPLINE') {
      if (code === 5) currentHandle = value;
      if (code === 41) splineWeights.push(Number(value));
    }
  }
  return { weights, solids };
}

function point(x, y) {
  return { x, y };
}

function isFinitePoint(p) {
  return p && Number.isFinite(p.x) && Number.isFinite(p.y);
}

function spanLength(start, end) {
  const span = end - start;
  return span > 0 ? span : (span % TAU + TAU) % TAU || TAU;
}

function arc(center, radius, start, span, ratio = 1, rotation = 0) {
  if (!isFinitePoint(center) || !Number.isFinite(radius) || radius <= 0 ||
      !Number.isFinite(start) || !Number.isFinite(span) || !Number.isFinite(ratio)) return [];
  const steps = Math.min(192, Math.max(6, Math.ceil(96 * Math.abs(span) / TAU)));
  const cosine = Math.cos(rotation);
  const sine = Math.sin(rotation);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = start + span * i / steps;
    const x = radius * Math.cos(angle);
    const y = radius * ratio * Math.sin(angle);
    return point(center.x + x * cosine - y * sine, center.y + x * sine + y * cosine);
  });
}

function polyline(vertices, closed) {
  if (!vertices?.length || vertices.some((vertex) => !isFinitePoint(vertex))) return [];
  const points = [vertices[0]];
  const limit = closed ? vertices.length : vertices.length - 1;
  for (let i = 0; i < limit; i++) {
    const from = vertices[i];
    const to = vertices[(i + 1) % vertices.length];
    const bulge = from.bulge || 0;
    const chord = Math.hypot(to.x - from.x, to.y - from.y);
    if (chord && Math.abs(bulge) > 1e-8 && Number.isFinite(bulge)) {
      const t = (1 / bulge - bulge) / 4;
      const center = point(
        (from.x + to.x) / 2 - (to.y - from.y) * t,
        (from.y + to.y) / 2 + (to.x - from.x) * t,
      );
      const radius = Math.hypot(from.x - center.x, from.y - center.y);
      const angle = Math.atan2(from.y - center.y, from.x - center.x);
      points.push(...arc(center, radius, angle, 4 * Math.atan(bulge)).slice(1, -1));
    }
    points.push(to);
    if (points.length > MAX_POINTS) throw new Error('Le dessin dépasse la limite de 350 000 points affichés.');
  }
  return points;
}

function bSpline(entity, weights) {
  const points = entity.controlPoints;
  const knots = entity.knotValues;
  const degree = entity.degreeOfSplineCurve;
  if (!points || points.length < 2 || !knots || !Number.isInteger(degree) || degree < 1 ||
      degree > 12 || knots.length !== points.length + degree + 1 || points.some((p) => !isFinitePoint(p))) {
    return entity.fitPoints?.filter(isFinitePoint) ?? [];
  }
  const weighted = weights?.length === points.length ? weights : null;
  const homogeneous = points.map((p, index) => {
    const weight = weighted?.[index] || 1;
    return [p.x * weight, p.y * weight, weight];
  });
  const result = [];
  for (let span = degree; span < points.length; span++) {
    const from = knots[span];
    const to = knots[span + 1];
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) continue;
    const subdivisions = degree === 1 ? 1 : 16;
    for (let step = 0; step <= subdivisions; step++) {
      if (step === 0 && result.length) continue;
      const t = from + (to - from) * step / subdivisions;
      const window = homogeneous.slice(span - degree, span + 1).map((value) => value.slice());
      for (let iteration = 1; iteration <= degree; iteration++) {
        for (let j = degree; j >= iteration; j--) {
          const k = span - degree + j;
          const width = knots[k + degree - iteration + 1] - knots[k];
          const alpha = width > 0 ? (t - knots[k]) / width : 0;
          window[j] = window[j].map((value, index) => (1 - alpha) * window[j - 1][index] + alpha * value);
        }
      }
      const [x, y, weight] = window[degree];
      const resultPoint = point(x / weight, y / weight);
      if (isFinitePoint(resultPoint)) result.push(resultPoint);
      if (result.length > MAX_POINTS) throw new Error('Le dessin dépasse la limite de 350 000 points affichés.');
    }
  }
  return result;
}

function entityPath(entity, weights) {
  switch (entity.type) {
    case 'LINE':
      return entity.vertices;
    case 'LWPOLYLINE':
    case 'POLYLINE':
      return polyline(entity.vertices, entity.shape);
    case 'CIRCLE':
      return arc(entity.center, entity.radius, 0, TAU);
    case 'ARC':
      return arc(entity.center, entity.radius, entity.startAngle, spanLength(entity.startAngle, entity.endAngle));
    case 'ELLIPSE': {
      const major = entity.majorAxisEndPoint;
      if (!isFinitePoint(major)) return [];
      const start = entity.startAngle ?? 0;
      const end = entity.endAngle ?? TAU;
      return arc(entity.center, Math.hypot(major.x, major.y), start, spanLength(start, end),
        entity.axisRatio, Math.atan2(major.y, major.x));
    }
    case 'SPLINE':
      return bSpline(entity, weights.get(entity.handle));
    default:
      return [];
  }
}

function transform(matrix, p) {
  return point(matrix[0] * p.x + matrix[2] * p.y + matrix[4],
    matrix[1] * p.x + matrix[3] * p.y + matrix[5]);
}

function multiply(a, b) {
  const base = transform(a, point(b[4], b[5]));
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    base.x,
    base.y,
  ];
}

function insertMatrix(entity, definition, row, column) {
  const angle = (entity.rotation || 0) * Math.PI / 180;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const xScale = entity.xScale ?? 1;
  const yScale = entity.yScale ?? 1;
  const position = entity.position ?? point(0, 0);
  const base = definition.position ?? point(0, 0);
  const x = column * (entity.columnSpacing || 0) - base.x * xScale;
  const y = row * (entity.rowSpacing || 0) - base.y * yScale;
  return [xScale * cosine, xScale * sine, -yScale * sine, yScale * cosine,
    position.x + cosine * x - sine * y, position.y + sine * x + cosine * y];
}

function collectPaths(document, weights) {
  const paths = [];
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  let pointCount = 0;
  let visits = 0;

  function walk(entities, matrix, parents) {
    if (parents.length > MAX_BLOCK_DEPTH) throw new Error('Les blocs du dessin DWG sont trop imbriqués.');
    for (const entity of entities ?? []) {
      if (++visits > MAX_POINTS) throw new Error('Le dessin contient trop d’entités.');
      const layer = document.tables?.layer?.layers?.[entity.layer];
      if (entity.inPaperSpace || entity.visible === false || layer?.visible === false || layer?.frozen) continue;
      if (entity.type === 'INSERT') {
        const block = document.blocks?.[entity.name];
        if (!block || parents.includes(entity.name)) continue;
        const rows = entity.rowCount || 1;
        const columns = entity.columnCount || 1;
        if (rows * columns > MAX_POINTS) throw new Error('Le bloc répété contient trop d’instances.');
        for (let row = 0; row < rows; row++) {
          for (let column = 0; column < columns; column++) {
            walk(block.entities, multiply(matrix, insertMatrix(entity, block, row, column)), [...parents, entity.name]);
          }
        }
        continue;
      }
      const points = entityPath(entity, weights)?.filter(isFinitePoint).map((p) => transform(matrix, p));
      if (!points || points.length < 2 || points.some((p) => !isFinitePoint(p))) continue;
      pointCount += points.length;
      if (pointCount > MAX_POINTS) throw new Error('Le dessin dépasse la limite de 350 000 points affichés.');
      for (const p of points) {
        bounds.left = Math.min(bounds.left, p.x);
        bounds.right = Math.max(bounds.right, p.x);
        bounds.top = Math.min(bounds.top, p.y);
        bounds.bottom = Math.max(bounds.bottom, p.y);
      }
      paths.push(points);
    }
  }

  walk(document.entities, identity, []);
  return { paths, bounds };
}

function drawingSvg(paths, bounds) {
  const width = bounds.right - bounds.left;
  const height = bounds.bottom - bounds.top;
  const maxDimension = Math.max(width, height);
  if (!Number.isFinite(maxDimension) || maxDimension <= 0) throw new Error('Le dessin DWG présente des limites invalides.');
  const scale = 900 / maxDimension;
  const fitWidth = width * scale + 100;
  const fitHeight = height * scale + 100;
  const format = (value) => Number(value.toFixed(4));
  const elements = paths.map((points) => {
    const data = points.map((p) => format((p.x - bounds.left) * scale + 50) + ' ' +
      format((bounds.bottom - p.y) * scale + 50)).join(' L');
    return '<path vector-effect="non-scaling-stroke" d="M' + data + '"/>';
  });
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + format(fitWidth) + ' ' + format(fitHeight) +
    '"><g fill="none" stroke="#9fcedd" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' +
    elements.join('') + '</g></svg>';
}

function faceParts(entities) {
  const groups = new Map();
  let triangles = 0;
  for (const face of entities ?? []) {
    if (face.type !== '3DFACE' || face.inPaperSpace || face.visible === false ||
        !(face.vertices?.length >= 3) || !face.vertices.slice(0, 3).every(isFinitePoint)) continue;
    const layer = face.layer || 'Calque 0';
    if (!groups.has(layer)) groups.set(layer, { positions: [], indices: [], color: face.color });
    const { positions, indices } = groups.get(layer);
    const [a, b, c, d] = face.vertices;
    const fourth = isFinitePoint(d) && (c.x !== d.x || c.y !== d.y || (c.z ?? 0) !== (d.z ?? 0));
    const points = fourth ? [a, b, c, d] : [a, b, c];
    const offset = positions.length / 3;
    for (const vertex of points) positions.push(vertex.x, vertex.z ?? 0, -vertex.y);
    indices.push(offset, offset + 1, offset + 2);
    if (fourth) indices.push(offset, offset + 2, offset + 3);
    triangles += fourth ? 2 : 1;
    if (triangles > 2_000_000) throw new Error('Le DWG dépasse la limite de 2 millions de triangles.');
  }

  return Array.from(groups.entries(), ([name, item], index) => {
    const geometry = new BufferGeometry();
    const positions = new Float32BufferAttribute(item.positions, 3);
    const indices = new Uint32BufferAttribute(item.indices, 1);
    geometry.setAttribute('position', positions);
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const color = '#' + (item.color ?? 0x8197a5).toString(16).padStart(6, '0');
    const mesh = new Mesh(geometry, new MeshStandardMaterial({ color, roughness: 0.63, side: DoubleSide }));
    return { id: `part-${index + 1}`, name, positions: positions.array, indices: indices.array, color, mesh };
  });
}

function loadDrawing(file, source, format) {
  const info = dxfInfo(source);
  if (info.solids) {
    const error = new Error(`Ce ${format} contient des solides 3D ACIS. Exportez le modèle vers un maillage STL pour l’ouvrir dans Atelier BIM.`);
    error.code = 'DWG_SOLIDS';
    throw error;
  }
  const document = new DxfParser().parseSync(source);
  if (!document) throw new Error(`Le fichier ${format} est illisible.`);
  const model = {
    name: file.name.slice(0, -4),
    filename: file.name,
    format,
    unit: STANDARD_UNITS[document.header?.$INSUNITS] ?? 'm',
    parts: faceParts(document.entities),
  };
  if (model.parts.length) return model;
  const { paths, bounds } = collectPaths(document, info.weights);
  if (!paths.length) throw new Error(`Aucun tracé pris en charge dans l’espace objet du ${format}.`);
  return { ...model, drawing: { count: paths.length, svg: drawingSvg(paths, bounds), dxf: source } };
}

export async function loadDwgDrawing(file) {
  return loadDrawing(file, await readDwg(file), 'DWG');
}

export async function loadDxfDrawing(file) {
  if (file.size > 90_000_000) throw new Error('L’aperçu DXF accepte des fichiers de 90 Mo au maximum.');
  const source = await file.text();
  if (source.startsWith('AutoCAD Binary DXF')) throw new Error('Ouvrez une version DXF ASCII de ce dessin.');
  return loadDrawing(file, source, 'DXF');
}
