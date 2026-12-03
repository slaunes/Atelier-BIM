const UNITS = new Map([
  ['m', 1],
  ['cm', 0.01],
  ['mm', 0.001],
  ['in', 0.0254],
  ['ft', 0.3048],
]);

export const IFC_CLASSES = Object.freeze([
  'IfcBuildingElementProxy',
  'IfcFurniture',
  'IfcBuildingElementPart',
  'IfcDoor',
  'IfcWindow',
  'IfcWall',
  'IfcSlab',
  'IfcColumn',
  'IfcBeam',
  'IfcPlate',
  'IfcCovering',
  'IfcSpaceHeater',
  'IfcFan',
  'IfcElectricMotor',
  'IfcJunctionBox',
  'IfcLightFixture',
  'IfcSanitaryTerminal',
]);

const GUID_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
const IFC_PRECISION = '0.000001';

function guid() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  let value = GUID_ALPHABET[bytes[0] >> 6] + GUID_ALPHABET[bytes[0] & 63];
  for (let i = 1; i < bytes.length; i += 3) {
    const block = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    value += GUID_ALPHABET[block >> 18] + GUID_ALPHABET[(block >> 12) & 63]
      + GUID_ALPHABET[(block >> 6) & 63] + GUID_ALPHABET[block & 63];
  }
  return `'${value}'`;
}

function stepString(value) {
  let encoded = "'";
  for (const char of String(value)) {
    const code = char.codePointAt(0);
    if (char === "'") encoded += "''";
    else if (char === '\\') encoded += '\\\\';
    else if (code >= 32 && code <= 126) encoded += char;
    else if (code <= 0xff) encoded += `\\X\\${code.toString(16).toUpperCase().padStart(2, '0')}`;
    else {
      const bytes = code > 0xffff ? 4 : 2;
      const hex = code.toString(16).toUpperCase().padStart(bytes * 2, '0');
      encoded += `\\X${bytes}\\${hex}\\X0\\`;
    }
  }
  return encoded + "'";
}

function optionalString(value) {
  return value == null || value === '' ? '$' : stepString(value);
}

function labelValue(value) {
  return Array.from(String(value ?? '').trim()).slice(0, 255).join('');
}

function stepReal(value) {
  if (!Number.isFinite(value)) throw new Error('Le modèle contient une coordonnée non valide.');
  if (Number.isSafeInteger(value)) return value + '.';
  // Keep STEP real literals compact and retain precision for typical CAD coordinates.
  const literal = Number(value.toPrecision(12)).toString();
  const decimal = literal.includes('.') ? '' : '.';
  const exponent = literal.indexOf('e');
  if (exponent === -1) return literal + decimal;
  return literal.slice(0, exponent) + decimal + 'E' + literal.slice(exponent + 1);
}

function createWriter() {
  const encoder = new TextEncoder();
  const chunks = [];
  let buffer = '';
  let entityNumber = 0;
  function append(text) {
    buffer += text;
    if (buffer.length >= 65536) {
      chunks.push(encoder.encode(buffer));
      buffer = '';
    }
  }
  function add(type, attributes) {
    const ref = `#${++entityNumber}`;
    append(`${ref}=${type}(`);
    if (typeof attributes === 'function') attributes(append);
    else append(attributes);
    append(');\n');
    return ref;
  }
  return { add, append, chunks: () => [...chunks, encoder.encode(buffer)] };
}

function writeGeometry(add, object, bodyContext, scale, name) {
  const { positions, indices } = object;
  if (!positions || positions.length < 9 || positions.length % 3 !== 0) {
    throw new Error(`« ${name} » ne contient pas de coordonnées 3D valides.`);
  }
  const count = indices?.length ?? positions.length / 3;
  if (count < 3 || count % 3 !== 0) {
    throw new Error(`« ${name} » ne contient pas de triangles valides.`);
  }

  // The right-handed change of basis sends viewer Y to IFC Z and viewer Z to IFC -Y.
  const points = add('IFCCARTESIANPOINTLIST3D', (append) => {
    append('(');
    for (let i = 0; i < positions.length; i += 3) {
      const x = stepReal(positions[i] * scale);
      const y = stepReal(-positions[i + 2] * scale);
      const z = stepReal(positions[i + 1] * scale);
      append(`${i ? ',' : ''}(${x},${y},${z})`);
    }
    append(')');
  });
  const vertexCount = positions.length / 3;
  const faceSet = add('IFCTRIANGULATEDFACESET', (append) => {
    // An imported mesh can contain boundaries or unwelded vertices.
    append(`${points},$,$,(`);
    let faces = 0;
    for (let i = 0; i < count; i += 3) {
      const a = indices ? indices[i] : i;
      const b = indices ? indices[i + 1] : i + 1;
      const c = indices ? indices[i + 2] : i + 2;
      if (!validIndex(a, vertexCount) || !validIndex(b, vertexCount) || !validIndex(c, vertexCount)) {
        throw new Error(`« ${name} » contient un indice de sommet non valide.`);
      }
      if (isDegenerate(positions, a * 3, b * 3, c * 3)) continue;
      append(`${faces ? ',' : ''}(${a + 1},${b + 1},${c + 1})`);
      faces += 1;
    }
    if (!faces) throw new Error(`« ${name} » contient uniquement des triangles dégénérés.`);
    append('),$');
  });
  const shape = add('IFCSHAPEREPRESENTATION', `${bodyContext},'Body','Tessellation',(${faceSet})`);
  return { faceSet, representation: add('IFCPRODUCTDEFINITIONSHAPE', `$,$,(${shape})`) };
}

function validIndex(value, count) {
  return Number.isInteger(value) && value >= 0 && value < count;
}

function isDegenerate(positions, a, b, c) {
  const ux = positions[b] - positions[a];
  const uy = positions[b + 1] - positions[a + 1];
  const uz = positions[b + 2] - positions[a + 2];
  const vx = positions[c] - positions[a];
  const vy = positions[c + 1] - positions[a + 1];
  const vz = positions[c + 2] - positions[a + 2];
  return uy * vz === uz * vy && uz * vx === ux * vz && ux * vy === uy * vx;
}

function colorComponents(color) {
  if (typeof color === 'string' && /^#[0-9a-f]{3}$/i.test(color)) {
    color = '#' + Array.from(color.slice(1), (char) => char + char).join('');
  }
  if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) {
    color = Number.parseInt(color.slice(1), 16);
  }
  if (Number.isInteger(color) && color >= 0 && color <= 0xffffff) {
    return [color >> 16, (color >> 8) & 255, color & 255].map((channel) => channel / 255);
  }
  if (color && color.length === 3) {
    const channels = Array.from(color);
    if (channels.every((channel) => Number.isFinite(channel) && channel >= 0 && channel <= 1)) {
      return channels;
    }
  }
  return null;
}

function writeColor(add, styles, faceSet, color) {
  const components = colorComponents(color);
  if (!components) return;
  const rgb = components.map(stepReal).join(',');
  if (!styles.has(rgb)) {
    const shade = add('IFCCOLOURRGB', `$,${rgb}`);
    const shading = add('IFCSURFACESTYLESHADING', `${shade},$`);
    styles.set(rgb, add('IFCSURFACESTYLE', `$,.BOTH.,(${shading})`));
  }
  add('IFCSTYLEDITEM', `${faceSet},(${styles.get(rgb)}),$`);
}

function propertyValue(value) {
  if (typeof value === 'boolean') return `IFCBOOLEAN(.${value ? 'T' : 'F'}.)`;
  if (Number.isSafeInteger(value)) return `IFCINTEGER(${value})`;
  if (Number.isFinite(value)) return `IFCREAL(${stepReal(value)})`;
  return `IFCTEXT(${stepString(value)})`;
}

function customProperties(properties, includeEmpty = false) {
  const result = new Map();
  const entries = Array.isArray(properties)
    ? properties.map(({ name, value }) => [name, value])
    : Object.entries(properties ?? {});
  for (const [name, value] of entries) {
    const label = labelValue(name);
    if (label && value != null && (includeEmpty || value !== '')) result.set(label, propertyValue(value));
  }
  return result;
}

function writePropertySet(add, products, name, properties) {
  if (!properties.size) return;
  const entries = [...properties].map(([key, value]) =>
    add('IFCPROPERTYSINGLEVALUE', `${stepString(key)},$,${value},$`));
  const set = add('IFCPROPERTYSET', `${guid()},$,${stepString(name)},$,(${entries.join(',')})`);
  add('IFCRELDEFINESBYPROPERTIES', `${guid()},$,$,$,(${products.join(',')}),${set}`);
}

function writeIfc(model) {
  const { objects } = model;
  if (!Array.isArray(objects) || !objects.length) {
    throw new Error('Ajoutez au moins un objet pour exporter un fichier IFC.');
  }
  const scale = UNITS.get(model.unit ?? 'm');
  if (!scale) throw new Error(`Unité du modèle non prise en charge : ${model.unit}`);

  const { append, add, chunks } = createWriter();
  const name = labelValue(model.name) || 'Projet BIM';
  const filename = model.filename || `${name.replace(/[\\/:*?"<>|]/g, '_')}.ifc`;
  const application = stepString(model.application || 'Atelier BIM');
  const stamp = new Date().toISOString().slice(0, 19);
  append("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('Atelier BIM'),'2;1');\n");
  append(`FILE_NAME(${stepString(filename)},'${stamp}',(${stepString(model.author || '')}),(''),${application},${application},'');\n`);
  append("FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n");

  const origin = add('IFCCARTESIANPOINT', '(0.,0.,0.)');
  const axis = add('IFCAXIS2PLACEMENT3D', `${origin},$,$`);
  const context = add('IFCGEOMETRICREPRESENTATIONCONTEXT', `$,'Model',3,${IFC_PRECISION},${axis},$`);
  const body = add('IFCGEOMETRICREPRESENTATIONSUBCONTEXT', `'Body','Model',*,*,*,*,${context},$,.MODEL_VIEW.,$`);
  const metre = add('IFCSIUNIT', '*,.LENGTHUNIT.,$,.METRE.');
  const squareMetre = add('IFCSIUNIT', '*,.AREAUNIT.,$,.SQUARE_METRE.');
  const cubicMetre = add('IFCSIUNIT', '*,.VOLUMEUNIT.,$,.CUBIC_METRE.');
  const radian = add('IFCSIUNIT', '*,.PLANEANGLEUNIT.,$,.RADIAN.');
  const units = add('IFCUNITASSIGNMENT', `(${metre},${squareMetre},${cubicMetre},${radian})`);
  const project = add('IFCPROJECT', `${guid()},$,${stepString(name)},${optionalString(model.description)},$,$,$,(${context}),${units}`);
  const sitePlacement = add('IFCLOCALPLACEMENT', `$,${axis}`);
  const buildingPlacement = add('IFCLOCALPLACEMENT', `${sitePlacement},${axis}`);
  const storeyPlacement = add('IFCLOCALPLACEMENT', `${buildingPlacement},${axis}`);
  const site = add('IFCSITE', `${guid()},$,${stepString(labelValue(model.siteName) || 'Site')},$,$,${sitePlacement},$,$,.ELEMENT.,$,$,$,$,$`);
  const building = add('IFCBUILDING', `${guid()},$,${stepString(labelValue(model.buildingName) || 'Bâtiment')},$,$,${buildingPlacement},$,$,.ELEMENT.,$,$,$`);
  const storey = add('IFCBUILDINGSTOREY', `${guid()},$,${stepString(labelValue(model.storeyName) || 'Niveau 0')},$,$,${storeyPlacement},$,$,.ELEMENT.,0.`);
  add('IFCRELAGGREGATES', `${guid()},$,$,$,${project},(${site})`);
  add('IFCRELAGGREGATES', `${guid()},$,$,$,${site},(${building})`);
  add('IFCRELAGGREGATES', `${guid()},$,$,$,${building},(${storey})`);

  const styles = new Map();
  const products = [];
  const manufacturerGroups = new Map();
  for (const [index, object] of objects.entries()) {
    const objectName = labelValue(object.name) || `Objet ${index + 1}`;
    const ifcClass = object.ifcClass || IFC_CLASSES[0];
    if (!IFC_CLASSES.includes(ifcClass)) throw new Error(`Classe IFC non prise en charge : ${ifcClass}`);
    const { faceSet, representation } = writeGeometry(add, object, body, scale, objectName);
    writeColor(add, styles, faceSet, object.color);
    const placement = add('IFCLOCALPLACEMENT', `${storeyPlacement},${axis}`);
    const optionalAttributes = ifcClass === 'IfcDoor' || ifcClass === 'IfcWindow' ? '$,$,$,$,$' : '$';
    const product = add(ifcClass.toUpperCase(),
      `${guid()},$,${stepString(objectName)},${optionalString(object.description)},$,${placement},${representation},${optionalString(labelValue(object.tag))},${optionalAttributes}`);
    products.push(product);

    const manufacturer = labelValue(object.manufacturer ?? model.manufacturer);
    const reference = labelValue(object.reference ?? model.reference);
    if (manufacturer || reference) {
      const key = JSON.stringify([manufacturer, reference]);
      if (!manufacturerGroups.has(key)) manufacturerGroups.set(key, { manufacturer, reference, products: [] });
      manufacturerGroups.get(key).products.push(product);
    }
    writePropertySet(add, [product], 'AtelierBIM_FicheProduit', customProperties(object.productProperties, true));
    writePropertySet(add, [product], 'AtelierBIM_Properties', customProperties(object.properties));
  }
  add('IFCRELCONTAINEDINSPATIALSTRUCTURE', `${guid()},$,$,$,(${products.join(',')}),${storey}`);
  for (const group of manufacturerGroups.values()) {
    const properties = new Map();
    if (group.manufacturer) properties.set('Manufacturer', `IFCLABEL(${stepString(group.manufacturer)})`);
    if (group.reference) properties.set('ModelReference', `IFCLABEL(${stepString(group.reference)})`);
    writePropertySet(add, group.products, 'Pset_ManufacturerTypeInformation', properties);
  }
  append('ENDSEC;\nEND-ISO-10303-21;\n');
  return chunks();
}

export function exportIfc(model) {
  return new Blob(writeIfc(model), { type: 'application/x-step' });
}

export function exportIfcText(model) {
  const decoder = new TextDecoder();
  return writeIfc(model).map(chunk => decoder.decode(chunk)).join('');
}
