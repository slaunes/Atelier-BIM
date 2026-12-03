export const boafocusCatalogueUrl = 'https://www.bimobject.com/fr/focus/product/boafocus-central';

export const productGroups = [
  {
    title: 'Identification',
    fields: [
      { key: 'reference', label: 'Référence unique' },
      { key: 'family', label: 'Famille de produits' },
      { key: 'group', label: 'Groupe de produits' },
      { key: 'productType', label: 'Type de produit' },
      { key: 'publicationDate', label: 'Date de publication' },
      { key: 'edition', label: 'Numéro d’édition' },
      { key: 'productUrl', label: 'URL du produit', type: 'url' },
    ],
  },
  {
    title: 'Dimensions, matériaux et origine',
    fields: [
      { key: 'height', label: 'Hauteur (mm)' },
      { key: 'width', label: 'Largeur (mm)' },
      { key: 'depth', label: 'Profondeur (mm)' },
      { key: 'netWeight', label: 'Poids net (kg)' },
      { key: 'materialMain', label: 'Matériau principal' },
      { key: 'materialSecondary', label: 'Matériau secondaire' },
      { key: 'designedIn', label: 'Conçu en' },
      { key: 'manufacturedIn', label: 'Fabriqué en' },
    ],
  },
  {
    title: 'Classifications',
    fields: [
      { key: 'bimobjectCategory', label: 'Catégorie BIMobject' },
      { key: 'ifcClassification', label: 'Classification IFC' },
      { key: 'etimCode', label: 'Code ETIM' },
      { key: 'etimName', label: 'Nom ETIM' },
      { key: 'uniclassCode', label: 'Code Uniclass 2015' },
      { key: 'uniclassDescription', label: 'Description Uniclass 2015' },
      { key: 'masterformatCode', label: 'Code CSI MasterFormat 2014' },
      { key: 'masterformatTitle', label: 'Titre CSI MasterFormat 2014' },
      { key: 'omniclassNumber', label: 'Numéro OmniClass' },
      { key: 'omniclassTitle', label: 'Titre OmniClass' },
    ],
  },
];

const aliases = {
  reference: ['SKU', 'BO_prodsku', 'Référence'],
  family: ['ProductFamily', 'BO_prodfam'],
  group: ['ProductGroup', 'BO_prodgroup'],
  productType: ['ProductType', 'BO_prodtype', 'Type'],
  publicationDate: ['PublishDate', 'PublicationDate', 'BO_publisdat'],
  edition: ['EditionNumber', 'BO_edinum'],
  productUrl: ['ProductUrl', 'BO_producturl'],
  height: ['Height', 'BO_height', 'Hauteur'],
  width: ['Width', 'BO_width', 'Largeur'],
  depth: ['Depth', 'BO_depth', 'Profondeur'],
  netWeight: ['Weight', 'NetWeight', 'BO_weight', 'Poids net'],
  materialMain: ['MaterialMain', 'MainMaterial', 'BO_mainmat', 'Matériel principal'],
  materialSecondary: ['MaterialSecondary', 'SecondaryMaterial', 'BO_secmat', 'Matériel secondaire'],
  designedIn: ['DesignCountry', 'BO_designcont', 'DesignedIn'],
  manufacturedIn: ['ManufacturCountry', 'ManufacturingCountry', 'BO_mancont', 'ManufacturedIn'],
  bimobjectCategory: ['BIMobjectCategory', 'BO_bocat'],
  ifcClassification: ['IfcClassification', 'BO_ifcclas'],
  etimCode: ['EtimCode', 'BO_etim_code'],
  etimName: ['EtimName', 'EtimDescription', 'BO_etim_name'],
  uniclassCode: ['Uniclass2015Code', 'BO_uniclass2015_code'],
  uniclassDescription: ['Uniclass2015Description', 'BO_uniclass2015_desc', 'Description de l’Uniclass 2015'],
  masterformatCode: ['MasterFormat2014Code', 'BO_masterformat2014_code'],
  masterformatTitle: ['MasterFormat2014Description', 'MasterFormat2014Title', 'BO_masterformat2014_name'],
  omniclassNumber: ['OmniClassCode', 'OmniClassNumber', 'BO_omniclass_code'],
  omniclassTitle: ['OmniClassDescription', 'OmniClassTitle', 'BO_omniclass_name'],
};

const boafocusProfile = {
  reference: 'boafocus-central',
  family: 'Cheminée design centrale',
  group: 'Base-mounted',
  productType: 'Objet (objet simple)',
  publicationDate: '2025-06-17',
  edition: '1',
  productUrl: 'https://focus-creation.com/fr/cheminee-boafocus-gaz',
  height: '1800',
  width: '500',
  depth: '500',
  netWeight: '59',
  materialMain: 'Acier',
  materialSecondary: 'Verre',
  designedIn: 'France',
  manufacturedIn: 'France',
  bimobjectCategory: 'CVC - Cheminées',
  ifcClassification: 'Appareil de chauffage',
  etimCode: 'EC011719',
  etimName: 'Gas hearth / gas fire',
  uniclassCode: 'Pr_70_60_82_30',
  uniclassDescription: 'Fireplace hearths',
  masterformatCode: '10 31 00',
  masterformatTitle: 'Manufactured Fireplaces',
  omniclassNumber: '23-19 17 15',
  omniclassTitle: 'Gas Fireplace',
};

function normalized(value) {
  return String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function propertyValues(properties) {
  const values = new Map();
  const edited = new Map();
  for (const property of properties ?? []) {
    const { name, value } = property ?? {};
    if (typeof name !== 'string') continue;
    const [prefix, field] = name.split(' · ');
    if (field && ['AtelierBIM_FicheProduit', 'Fiche produit'].includes(prefix)) {
      edited.set(normalized(field), String(value ?? '').trim());
      continue;
    }
    if (value == null || String(value).trim() === '') continue;
    const label = name.split(' · ').at(-1).trim();
    const suffix = label.match(/^(.*?)\s*\((BO_[^)]+)\)$/i);
    for (const alias of suffix ? [label, suffix[1], suffix[2]] : [label]) {
      const key = normalized(alias);
      if (key && !values.has(key)) values.set(key, String(value).trim());
    }
  }
  return { values, edited };
}

function lookup(properties, aliases) {
  for (const alias of aliases) {
    const value = properties.get(normalized(alias));
    if (value !== undefined) return value;
  }
  return '';
}

const BOAFOCUS_PRODUCT_GUID = '0767916a-6521-484c-95e3-d4900c972c6d';
const BOAFOCUS_NAME = 'boafocus central';
const BOAFOCUS_FILENAME = /^hvac_fireplaces_focus-creation_boafocus-central\.(?:ifc|fbx|3ds|stl|obj|skp|dwg|rfa|gsm|ply|glb|gltf|bim\.json)$/i;

function matchesBoafocus(model, item, part, properties, isFirst) {
  const guid = lookup(properties, ['ProductGuid', 'BO_productguid']).toLowerCase();
  const sku = lookup(properties, ['SKU', 'BO_prodsku', 'Référence unique']).toLowerCase();
  const name = [item?.name, part?.name, lookup(properties, ['ProductName', 'BO_prodinfo'])]
    .some((value) => String(value ?? '').trim().toLowerCase() === BOAFOCUS_NAME);
  return guid === BOAFOCUS_PRODUCT_GUID || sku === boafocusProfile.reference ||
    String(part?.reference ?? '').trim().toLowerCase() === boafocusProfile.reference || name ||
    Boolean(isFirst && BOAFOCUS_FILENAME.test(model?.filename ?? ''));
}

export function loadProductInfo(model, item, part, isFirst = false) {
  const { values: properties, edited } = propertyValues(part?.properties);
  const values = {};
  for (const { fields } of productGroups) {
    for (const { key, label } of fields) {
      const value = lookup(properties, [label, ...aliases[key]]);
      if (value) values[key] = value;
    }
  }
  const reference = String(part?.reference ?? '').trim();
  if (reference) values.reference ||= reference;
  const mainCategory = lookup(properties, ['BIMobjectMainCategory', 'BO_bomaincat']);
  if (mainCategory && values.bimobjectCategory && !values.bimobjectCategory.includes(' - ')) {
    values.bimobjectCategory = mainCategory + ' - ' + values.bimobjectCategory;
  }
  const catalogue = matchesBoafocus(model, item, part, properties, isFirst);
  if (catalogue) Object.assign(values, boafocusProfile);
  for (const { fields } of productGroups) {
    for (const { key, label } of fields) {
      const editedValue = edited.get(normalized(label));
      if (editedValue !== undefined) values[key] = editedValue;
    }
  }
  return { values, catalogue };
}
