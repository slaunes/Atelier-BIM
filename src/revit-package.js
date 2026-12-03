const METRES = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 };
const encoder = new TextEncoder();

function fields(entries) {
  return Object.fromEntries(entries.filter(([, value]) => value !== ''));
}

function partProperties(part) {
  const properties = new Map();
  const standard = [
    ['Description', part.description],
    ['Fabricant', part.manufacturer],
    ['Référence', part.reference],
  ];
  for (const [key, value] of standard) {
    if (value) properties.set(key, value);
  }
  for (const { name, value } of part.properties) {
    let key = name;
    while (properties.has(key)) key = 'Personnalisé · ' + key;
    properties.set(key, value);
  }
  return Object.fromEntries(properties);
}

export function exportRevitPackage(model) {
  const multiplier = METRES[model.unit];
  if (!multiplier) throw new Error('Sélectionnez une unité source valide.');
  const metadata = fields([
    ['Auteur', model.author],
    ['Description', model.description],
    ['Site', model.siteName],
    ['Bâtiment', model.buildingName],
    ['Niveau', model.storeyName],
  ]);
  const header = JSON.stringify({ version: 1, name: model.name, metadata });
  const chunks = [encoder.encode(header.slice(0, -1) + ',"parts":[')];

  for (const [index, part] of model.objects.entries()) {
    const positions = new Array(part.positions.length);
    for (let i = 0; i < positions.length; i += 3) {
      // Three.js Y up to Revit Z up, preserving handedness.
      positions[i] = part.positions[i] * multiplier;
      positions[i + 1] = -part.positions[i + 2] * multiplier;
      positions[i + 2] = part.positions[i + 1] * multiplier;
    }
    const indices = part.indices ? Array.from(part.indices) : Array.from({ length: positions.length / 3 }, (_, i) => i);
    const encoded = JSON.stringify({
      name: part.name, ifcClass: part.ifcClass, color: parseColor(part.color),
      positions, indices, properties: partProperties(part),
    });
    if (index > 0) chunks.push(',');
    chunks.push(encoder.encode(encoded));
  }
  chunks.push(']}');
  return new Blob(chunks, { type: 'application/json' });
}

function parseColor(value) {
  if (Array.isArray(value)) return value;
  const hex = typeof value === 'string' ? /^#([a-f0-9]{6})$/i.exec(value)?.[1] : null;
  return hex ? [0, 2, 4].map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255) : undefined;
}
