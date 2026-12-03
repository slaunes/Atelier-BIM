import {
  Box, Boxes, Camera, CheckCircle2, ChevronDown, ChevronRight, CircleHelp,
  Download, Eye, EyeOff, FileBox, Focus, FolderOpen, Grid2x2, Layers,
  ListTree, Minus, Moon, Plus, Save, Scan, ScissorsLineDashed, Search, Sun,
  ShieldCheck, SlidersHorizontal, Tag, Trash2, TriangleAlert, Upload, X,
} from 'lucide';
import { createViewer } from './viewer.js';
import { importModel } from './input-router.js';
import { exportIfc, IFC_CLASSES } from './ifc.js';
import { exportRevitPackage } from './revit-package.js';
import { openWorkFile, saveWorkFile, workFileExtension } from './work-file.js';
import { boafocusCatalogueUrl, loadProductInfo, productGroups } from './product-metadata.js';

const $ = (id) => document.getElementById(id);
const icons = {
  box: Box, boxes: Boxes, camera: Camera, 'check-circle': CheckCircle2,
  'chevron-down': ChevronDown, 'chevron-right': ChevronRight, download: Download,
  eye: Eye, 'eye-off': EyeOff, 'file-box': FileBox, focus: Focus,
  'folder-open': FolderOpen, 'grid-2x2': Grid2x2, 'help-circle': CircleHelp,
  layers: Layers, 'list-tree': ListTree, minus: Minus, moon: Moon, plus: Plus,
  save: Save, scan: Scan, 'scissors-line-dashed': ScissorsLineDashed,
  search: Search, 'shield-check': ShieldCheck, 'sliders-horizontal': SlidersHorizontal, sun: Sun,
  tag: Tag, 'trash-2': Trash2, 'triangle-alert': TriangleAlert, upload: Upload, x: X,
};
const svgNamespace = 'http://www.w3.org/2000/svg';

function renderIcon(element, name = element.dataset.icon) {
  element.dataset.icon = name;
  const svg = document.createElementNS(svgNamespace, 'svg');
  const attributes = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
  for (const [key, value] of Object.entries(attributes)) svg.setAttribute(key, value);
  for (const [tag, attributes] of icons[name]) {
    const child = document.createElementNS(svgNamespace, tag);
    for (const [key, value] of Object.entries(attributes)) child.setAttribute(key, value);
    svg.append(child);
  }
  element.replaceChildren(svg);
}

function icon(name) {
  const element = document.createElement('span');
  renderIcon(element, name);
  return element;
}

document.querySelectorAll('[data-icon]').forEach((element) => renderIcon(element));

const number = new Intl.NumberFormat('fr-FR');
const units = { m: 'mètres', cm: 'centimètres', mm: 'millimètres', in: 'pouces', ft: 'pieds' };
const metres = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 };
const measure = new Intl.NumberFormat('fr-FR', { maximumSignificantDigits: 4 });
const viewLabels = { iso: 'Perspective', front: 'Avant', back: 'Arrière', left: 'Gauche', right: 'Droite', top: 'Dessus' };
const partFields = {
  'part-name': 'name',
  'ifc-class': 'ifcClass',
  'part-description': 'description',
  'part-manufacturer': 'manufacturer',
  'part-reference': 'reference',
};
const projectFields = {
  'project-name': 'name',
  'project-author': 'author',
  'project-description': 'description',
  'site-name': 'siteName',
  'building-name': 'buildingName',
  'storey-name': 'storeyName',
  'project-unit': 'unit',
  'project-axis': 'axis',
};
const state = { model: null, project: null, files: [], parts: new Map(), selected: null, expanded: true, busy: false, tab: 'object' };
let viewer;
let toastTimeout;
let drawingUrl;
let drawingZoom = 1;

const systemTheme = matchMedia('(prefers-color-scheme: dark)');
let themePreference = document.documentElement.dataset.themePreference;

function applyTheme(theme) {
  const dark = theme === 'dark';
  document.documentElement.dataset.theme = theme;
  const toggle = $('theme-toggle');
  toggle.setAttribute('aria-pressed', String(dark));
  toggle.title = dark ? 'Passer au thème clair' : 'Passer au thème sombre';
  $('theme-label').textContent = dark ? 'Sombre' : 'Clair';
  renderIcon($('theme-icon'), dark ? 'moon' : 'sun');
  viewer?.setTheme(theme);
  if (state.model?.drawing) updateDrawingPreview(state.model.drawing.svg);
}

$('theme-toggle').addEventListener('click', () => {
  themePreference = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(themePreference);
  try {
    if (location.protocol === 'http:' && location.hostname === '127.0.0.1') {
      document.cookie = 'atelier_bim_theme=' + themePreference + '; Path=/; Max-Age=31536000; SameSite=Lax';
    }
    localStorage.setItem('atelier-bim.theme', themePreference);
  } catch {}
});
systemTheme.addEventListener('change', (event) => {
  if (!themePreference) applyTheme(event.matches ? 'dark' : 'light');
});
applyTheme(document.documentElement.dataset.theme);


function notify(message, error = false) {
  renderIcon($('toast-icon'), error ? 'triangle-alert' : 'check-circle');
  $('toast').classList.toggle('error', error);
  $('toast-text').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => { $('toast').hidden = true; }, error ? 11000 : 5200);
}

$('toast-close').addEventListener('click', () => { $('toast').hidden = true; });

function showViewerProblem(message) {
  $('viewer-error').textContent = message;
  $('viewer-error').hidden = false;
  document.querySelectorAll('.tool-bar button, .camera button, #frame-selection').forEach((button) => { button.disabled = true; });
}


for (const className of IFC_CLASSES) {
  $('ifc-class').add(new Option(className, className));
}

function selectedPart() {
  return state.parts.get(state.selected);
}

function selectPart(id) {
  state.selected = state.parts.has(id) ? id : null;
  if (state.selected !== null && !selectedPart().hidden) viewer?.select(state.selected);
  else viewer?.select(null);
  if (state.selected !== null && state.tab === 'project') selectTab('object');
  updateSelection();
  renderProperties();
  renderProduct();
}

function updateSelection() {
  $('selection-actions').hidden = state.selected === null;
  for (const [id, part] of state.parts) {
    if (!part.row) continue;
    part.row.classList.toggle('selected', id === state.selected);
    part.button.setAttribute('aria-pressed', String(id === state.selected));
  }
}

function setPartVisibility(part, id) {
  part.hidden = !part.hidden;
  viewer?.setVisible(id, !part.hidden);
  if (state.selected === id) viewer?.select(part.hidden ? null : id);
  updateVisibility(part);
}

function updateVisibility(part) {
  if (!part.row) return;
  part.row.classList.toggle('is-hidden', part.hidden);
  const label = part.hidden ? 'Afficher cet élément' : 'Masquer cet élément';
  part.eye.setAttribute('aria-label', label);
  part.eye.title = label;
  renderIcon(part.eye, part.hidden ? 'eye-off' : 'eye');
}

function elementName(part) {
  return part.name.trim() || 'Objet sans nom';
}

function renderTree() {
  const query = $('search').value.trim().toLocaleLowerCase('fr');
  const tree = $('tree');
  const focus = document.activeElement;
  const focusSelector = tree.contains(focus) ? focus?.dataset.treeKey : null;
  if (!state.model || state.model.drawing) return;
  const root = document.createElement('button');
  root.type = 'button';
  root.className = 'tree-root';
  root.dataset.treeKey = 'root';
  root.setAttribute('aria-expanded', String(state.expanded || Boolean(query)));
  const rootName = document.createElement('span');
  rootName.textContent = state.project.name.trim() || state.model.name;
  rootName.title = rootName.textContent;
  root.append(icon(state.expanded || query ? 'chevron-down' : 'chevron-right'), icon('layers'), rootName);
  root.addEventListener('click', () => {
    if (query) $('search').value = '';
    state.expanded = !state.expanded;
    renderTree();
  });
  const branch = document.createElement('div');
  branch.className = 'tree-branch';
  let matched = 0;
  for (const [id, part] of state.parts) {
    part.row = null;
    if ((!state.expanded && !query) || !elementName(part).toLocaleLowerCase('fr').includes(query)) continue;
    matched++;
    const row = document.createElement('div');
    row.className = 'tree-row';
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.treeKey = 'part-' + String(id);
    button.className = 'part-button';
    const name = document.createElement('span');
    name.textContent = elementName(part);
    button.title = name.textContent;
    button.append(icon('box'), name);
    button.addEventListener('click', () => selectPart(id));
    button.addEventListener('dblclick', () => {
      setPanel('view');
      viewer?.fit(id);
    });
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'icon-button eye-button';
    eye.dataset.treeKey = 'eye-' + String(id);
    eye.addEventListener('click', () => setPartVisibility(part, id));
    Object.assign(part, { row, button, eye, nameLabel: name });
    row.append(button, eye);
    branch.append(row);
    updateVisibility(part);
  }
  if (query && matched === 0) {
    const empty = document.createElement('p');
    empty.className = 'tree-empty';
    empty.textContent = 'Aucun élément trouvé.';
    branch.append(empty);
  }
  tree.replaceChildren(root, branch);
  updateSelection();
  if (focusSelector) {
    [...tree.querySelectorAll('[data-tree-key]')].find((item) => item.dataset.treeKey === focusSelector)?.focus();
  }
}

function updateSelectedLabel(part) {
  $('selected-name').textContent = elementName(part);
  $('selected-class').textContent = part.ifcClass;
}

function renderCustomProperties(part) {
  const container = $('custom-properties');
  container.replaceChildren();
  part.properties.forEach((property, index) => {
    const row = document.createElement('div');
    row.className = 'custom-row';
    for (const [field, label] of [['name', 'Nom'], ['value', 'Valeur']]) {
      const input = document.createElement('input');
      input.value = property[field];
      input.maxLength = field === 'name' ? 255 : 1000;
      const fieldLabel = document.createElement('label');
      input.setAttribute('aria-label', label + ' de la propriété ' + (index + 1));
      input.addEventListener('input', () => { property[field] = input.value; });
      fieldLabel.append(label, input);
      row.append(fieldLabel);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'icon-button';
    remove.setAttribute('aria-label', 'Supprimer la propriété ' + (index + 1));
    remove.title = 'Supprimer la propriété';
    renderIcon(remove, 'trash-2');
    remove.addEventListener('click', () => {
      part.properties.splice(index, 1);
      renderCustomProperties(part);
      const rows = container.querySelectorAll('.custom-row');
      (rows[Math.min(index, rows.length - 1)]?.querySelector('input') ?? $('add-property')).focus();
    });
    row.append(remove);
    container.append(row);
  });
}

function renderProperties() {
  const part = selectedPart();
  $('object-empty').hidden = Boolean(part);
  $('object-form').hidden = !part;
  if (!part) return;
  updateSelectedLabel(part);
  for (const [id, field] of Object.entries(partFields)) $(id).value = part[field];
  renderCustomProperties(part);
}

function renderProject() {
  for (const [id, field] of Object.entries(projectFields)) $(id).value = state.project[field];
  $('axis-field').hidden = !['OBJ', 'PLY'].includes(state.model.format);
}

const tabs = ['object', 'product', 'project'];
function selectTab(tab, focus = false) {
  state.tab = tab;
  for (const item of tabs) {
    const active = item === tab;
    $(item + '-tab').setAttribute('aria-selected', String(active));
    $(item + '-tab').tabIndex = active ? 0 : -1;
    $(item + '-fields').hidden = !active;
  }
  if (focus) $(tab + '-tab').focus();
}

for (const [index, tab] of tabs.entries()) {
  $(tab + '-tab').addEventListener('click', () => selectTab(tab));
  $(tab + '-tab').addEventListener('keydown', (event) => {
    const next = {
      ArrowLeft: tabs[(index + tabs.length - 1) % tabs.length],
      ArrowRight: tabs[(index + 1) % tabs.length],
      Home: tabs[0],
      End: tabs.at(-1),
    }[event.key];
    if (!next) return;
    event.preventDefault();
    selectTab(next, true);
  });
}

const productFields = productGroups.flatMap((group) => group.fields);
const productInputs = new Map();
const compactProductFields = new Set([
  'group', 'productType', 'publicationDate', 'edition', 'height', 'width',
  'depth', 'netWeight', 'materialMain', 'materialSecondary', 'designedIn', 'manufacturedIn',
]);
$('catalogue-link').href = boafocusCatalogueUrl;

for (const [index, group] of productGroups.entries()) {
  const details = document.createElement('details');
  details.className = 'product-section form-section';
  details.open = index === 0;
  const summary = document.createElement('summary');
  summary.textContent = group.title;
  details.append(summary);
  const fields = document.createElement('div');
  fields.className = 'product-field-grid';
  for (const field of group.fields) {
    const label = document.createElement('label');
    if (compactProductFields.has(field.key)) label.className = 'compact-field';
    const input = document.createElement('input');
    input.id = 'product-' + field.key;
    input.maxLength = 1000;
    input.addEventListener('input', () => {
      const part = selectedPart();
      if (!part) return;
      part.product[field.key] = input.value;
      if (field.key === 'reference') {
        part.reference = input.value;
        $('part-reference').value = input.value;
      }
      if (field.type === 'url') updateProductLink(input.value);
    });
    productInputs.set(field.key, input);
    label.append(field.label, input);
    fields.append(label);
    if (field.type === 'url') {
      const link = document.createElement('a');
      link.id = 'product-url-link';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Ouvrir la page du produit';
      link.hidden = true;
      fields.append(link);
    }
  }
  details.append(fields);
  $('product-groups').append(details);
}

function updateProductLink(value) {
  const link = $('product-url-link');
  if (!link) return;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
    link.href = url.href;
    link.hidden = false;
  } catch {
    link.removeAttribute('href');
    link.hidden = true;
  }
}

function renderProduct() {
  const part = selectedPart();
  $('product-form').hidden = !part;
  $('product-empty').hidden = Boolean(part);
  if (!part) return;
  $('product-name').textContent = elementName(part);
  $('product-manufacturer').textContent = part.manufacturer;
  $('product-catalogue').hidden = !part.catalogue;
  for (const [key, input] of productInputs) input.value = part.product[key] ?? '';
  updateProductLink(part.product.productUrl || '');
}

for (const [id, field] of Object.entries(partFields)) {
  $(id).addEventListener('input', () => {
    const part = selectedPart();
    if (!part) return;
    part[field] = $(id).value;
    updateSelectedLabel(part);
    if (field === 'reference') {
      part.product.reference = part.reference;
      productInputs.get('reference').value = part.reference;
    }
    if (field === 'name') $('product-name').textContent = elementName(part);
    if (field === 'manufacturer') $('product-manufacturer').textContent = part.manufacturer;
    if (field !== 'name') return;
    if ($('search').value) renderTree();
    else if (part.row) {
      part.nameLabel.textContent = elementName(part);
      part.button.title = elementName(part);
    }
  });
}

for (const [id, field] of Object.entries(projectFields)) {
  $(id).addEventListener('input', () => {
    if (!state.project) return;
    state.project[field] = $(id).value;
    if (field === 'name') {
      $('viewport-title').textContent = state.project.name.trim() || state.model.name;
      renderTree();
    }
    if (field === 'axis') viewer?.setOrientation(state.project.axis);
    if (field === 'unit' || field === 'axis') renderStatus();
  });
}

$('add-property').addEventListener('click', () => {
  const part = selectedPart();
  part.properties.push({ name: '', value: '' });
  renderCustomProperties(part);
  $('custom-properties').lastElementChild?.querySelector('input').focus();
});

$('search').addEventListener('input', renderTree);

function fileSize(size) {
  if (size >= 1024 * 1024) return number.format(Number((size / (1024 * 1024)).toFixed(1))) + ' Mo';
  if (size >= 1024) return number.format(Math.round(size / 1024)) + ' Ko';
  return number.format(size) + ' octets';
}

function plural(count, noun) {
  return number.format(count) + ' ' + noun + (count === 1 ? '' : 's');
}

function dimensions(parts) {
  const lower = [Infinity, Infinity, Infinity];
  const upper = [-Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    const positions = part.positions;
    for (let i = 0; i < positions.length; i += 3) {
      for (let axis = 0; axis < 3; axis++) {
        const value = positions[i + axis];
        lower[axis] = Math.min(lower[axis], value);
        upper[axis] = Math.max(upper[axis], value);
      }
    }
  }
  return upper.map((value, axis) => value - lower[axis]);
}

function renderStatus() {
  $('status-parts').textContent = plural(state.parts.size, 'élément');
  $('status-triangles').textContent = plural(state.triangles, 'triangle');
  $('status-unit').textContent = 'Unités en ' + units[state.project.unit];
  const [width, y, z] = state.dimensions;
  const [height, depth] = state.project.axis === 'z' ? [z, y] : [y, z];
  const size = [width, height, depth].map((value) => measure.format(value * metres[state.project.unit]));
  $('model-dimensions').textContent = 'Dimensions exportées (L × H × P) : ' + size.join(' × ') + ' m.';
}

function setBusy(busy) {
  state.busy = busy;
  for (const id of ['open', 'open-empty']) $(id).disabled = busy;
  for (const id of ['save-project', 'export']) $(id).disabled = busy || !state.model;
  $('status-ready').classList.toggle('busy', busy);
  const failed = state.model && !state.model.drawing && !$('viewer-error').hidden;
  $('status-ready').classList.toggle('problem', !busy && Boolean(failed));
  $('status-ready').textContent = busy ? 'Import en cours' : failed ? 'Aperçu indisponible' : 'Prêt';
}

function updateSource(model, size) {
  const label = model.filename || model.name;
  $('source').hidden = false;
  $('source-filename').textContent = label;
  $('source-filename').title = label;
  $('source-details').textContent = (model.schema || model.format) + ' · ' + fileSize(size);
}

function clearDrawing() {
  $('drawing').hidden = true;
  $('drawing-image').removeAttribute('src');
  if (drawingUrl) URL.revokeObjectURL(drawingUrl);
  drawingUrl = null;
}

function updateDrawingPreview(svg) {
  const preview = document.documentElement.dataset.theme === 'light'
    ? svg.replace('stroke="#9fcedd"', 'stroke="#333333"')
    : svg;
  if (drawingUrl) URL.revokeObjectURL(drawingUrl);
  drawingUrl = URL.createObjectURL(new Blob([preview], { type: 'image/svg+xml' }));
  $('drawing-image').src = drawingUrl;
}

function setDrawingZoom(value) {
  drawingZoom = Math.max(1, Math.min(5, value));
  $('drawing-image').style.width = drawingZoom * 100 + '%';
  $('drawing-image').style.height = drawingZoom * 100 + '%';
  $('drawing-zoom-out').disabled = drawingZoom <= 1;
  $('drawing-zoom-in').disabled = drawingZoom >= 5;
}

function setDrawing(model, sourceSize) {
  viewer?.dispose();
  viewer = null;
  clearDrawing();
  state.model = model;
  state.project = null;
  state.parts.clear();
  state.selected = null;
  $('viewport').dataset.loaded = 'true';
  $('viewport').dataset.kind = 'drawing';
  $('viewport-overline').hidden = false;
  $('selection-actions').hidden = true;
  $('viewport-title').textContent = model.name;
  $('empty-viewport').hidden = true;
  $('viewer-error').hidden = true;
  $('drawing').hidden = false;
  updateDrawingPreview(model.drawing.svg);
  setDrawingZoom(1);
  $('search').disabled = true;
  $('search').value = '';
  $('part-count').textContent = number.format(model.drawing.count);
  const info = document.createElement('p');
  info.className = 'panel-empty';
  info.textContent = plural(model.drawing.count, 'tracé');
  $('tree').replaceChildren(info);
  for (const id of ['property-tabs', 'object-fields', 'product-fields', 'project-fields']) $(id).hidden = true;
  $('properties-empty').textContent = 'Ce plan 2D est exportable en DWG, DXF et SVG.';
  $('properties-empty').hidden = false;
  for (const item of document.querySelectorAll('.status-measure')) item.hidden = true;
  $('status-parts').textContent = 'Plan 2D · ' + plural(model.drawing.count, 'tracé');
  updateSource(model, sourceSize);
}

function setModel(model, sourceSize) {
  if (model.drawing) {
    setDrawing(model, sourceSize);
    return;
  }
  clearDrawing();
  const name = model.name || 'Modèle 3D';
  const savedMetadata = model.metadata || {};
  const sourceProject = Object.fromEntries(
    Object.entries(model.project || {}).filter(([, value]) => typeof value === 'string' && value.trim()),
  );
  state.project = {
    name, author: '', description: '',
    siteName: 'Site principal', buildingName: 'Bâtiment principal', storeyName: 'Niveau 0',
    ...sourceProject,
    unit: Object.hasOwn(units, model.unit) ? model.unit : 'm',
    axis: 'default',
  };
  state.model = model;
  state.expanded = true;
  state.triangles = 0;
  state.parts.clear();
  $('search').value = '';
  $('search').disabled = false;
  state.dimensions = dimensions(model.parts);
  for (const id of ['source', 'property-tabs']) $(id).hidden = false;
  for (const id of ['empty-viewport', 'properties-empty']) $(id).hidden = true;
  $('viewport').dataset.loaded = 'true';
  $('viewport').dataset.kind = 'model';
  $('viewport-overline').hidden = true;
  document.querySelectorAll('.status-measure').forEach((item) => { item.hidden = false; });
  for (const [index, item] of model.parts.entries()) {
    const metadata = { ...savedMetadata, ...item.metadata };
    const {
      description = metadata.Description ?? '',
      manufacturer = metadata.Fabricant ?? '',
      reference = metadata.Référence ?? '',
      properties: customProperties,
      Description: _description,
      Fabricant: _manufacturer,
      Référence: _reference,
      ...otherProperties
    } = metadata;
    const custom = customProperties ?? Object.fromEntries(
      Object.entries(otherProperties).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value)),
    );
    const properties = Array.isArray(custom)
      ? custom.map(({ name, value }) => ({ name: String(name), value: String(value) }))
      : Object.entries(custom).map(([name, value]) => ({ name, value: String(value) }));
    const part = {
      item,
      name: item.name,
      ifcClass: IFC_CLASSES.includes(item.ifcClass) ? item.ifcClass : IFC_CLASSES[0],
      description: String(description ?? ''),
      manufacturer: String(manufacturer ?? ''),
      reference: String(reference),
      properties,
      hidden: false,
    };
    const { values, catalogue } = loadProductInfo(model, item, part, index === 0);
    part.product = values;
    part.catalogue = catalogue;
    if (typeof values.reference === 'string') part.reference = values.reference;
    state.parts.set(item.id, part);
    state.triangles += (item.indices?.length ?? item.positions.length / 3) / 3;
  }
  try {
    viewer ??= createViewer($('viewer'), {
      onSelect: (id) => selectPart(id),
      theme: document.documentElement.dataset.theme,
    });
    viewer.setModel(model);
    viewer.setGrid($('grid').getAttribute('aria-pressed') === 'true');
    viewer.setEdges($('edges').getAttribute('aria-pressed') === 'true');
    viewer.setSection($('section').getAttribute('aria-pressed') === 'true' ? Number($('section-depth').value) / 100 : null);
    if (viewer) {
      $('viewer-error').hidden = true;
      document.querySelectorAll('.tool-bar button, .camera button, #frame-selection').forEach((button) => { button.disabled = false; });
    }
  } catch (error) {
    console.warn(error);
    showViewerProblem('L’aperçu 3D est indisponible. Vous pouvez modifier les propriétés et exporter le modèle.');
  }
  $('part-count').textContent = number.format(state.parts.size);
  $('viewport-title').textContent = state.project.name;
  updateSource(model, sourceSize);
  $('camera-label').textContent = viewLabels.iso;
  renderProject();
  renderTree();
  selectTab('object');
  selectPart(model.parts[0]?.id);
  if (selectedPart()?.catalogue) selectTab('product');
  renderStatus();
}

const editablePartFields = ['name', 'ifcClass', 'description', 'manufacturer', 'reference'];
const previewToolIds = ['grid', 'edges', 'section'];

function snapshot() {
  if (state.model.drawing) return { drawingZoom };
  const parts = [...state.parts].map(([id, part]) => ({
    id,
    ...Object.fromEntries(editablePartFields.map((key) => [key, part[key]])),
    properties: part.properties,
    product: part.product,
    hidden: part.hidden,
  }));
  return {
    project: state.project,
    parts,
    selected: state.selected,
    expanded: state.expanded,
    search: $('search').value,
    tab: state.tab,
    preview: {
      camera: viewer?.getCamera(),
      mode: $('camera-label').textContent,
      ...Object.fromEntries(previewToolIds.map((id) => [id, $(id).getAttribute('aria-pressed') === 'true'])),
      sectionDepth: Number($('section-depth').value),
    },
  };
}

function restoreWork(saved) {
  if (state.model.drawing) {
    if (Number.isFinite(saved.drawingZoom)) setDrawingZoom(saved.drawingZoom);
    return;
  }
  for (const field of Object.values(projectFields)) {
    const value = saved.project?.[field];
    if (typeof value !== 'string') continue;
    if (field === 'unit' && !Object.hasOwn(units, value)) continue;
    if (field === 'axis' && !['default', 'z'].includes(value)) continue;
    state.project[field] = value;
  }
  for (const savedPart of Array.isArray(saved.parts) ? saved.parts : []) {
    const part = state.parts.get(savedPart?.id);
    if (!part) continue;
    for (const field of editablePartFields) {
      const value = savedPart[field];
      if (typeof value === 'string' && (field !== 'ifcClass' || IFC_CLASSES.includes(value))) part[field] = value;
    }
    if (Array.isArray(savedPart.properties)) {
      part.properties = savedPart.properties.filter(
        (property) => typeof property?.name === 'string' && typeof property.value === 'string',
      ).map(({ name, value }) => ({ name, value }));
    }
    for (const field of productFields) {
      const value = savedPart.product?.[field.key];
      if (typeof value === 'string') part.product[field.key] = value;
    }
    if (!savedPart.product && (part.reference || Object.hasOwn(part.product, 'reference'))) {
      part.product.reference = part.reference;
    }
    part.hidden = savedPart.hidden === true;
    viewer?.setVisible(savedPart.id, !part.hidden);
  }

  const { preview } = saved;
  viewer?.setOrientation(state.project.axis);
  if (preview && typeof preview === 'object') {
    for (const id of previewToolIds) {
      if (typeof preview[id] === 'boolean') $(id).setAttribute('aria-pressed', String(preview[id]));
    }
    if (Number.isFinite(preview.sectionDepth)) {
      $('section-depth').value = preview.sectionDepth;
      $('section-value').textContent = $('section-depth').value + ' %';
    }
    const clip = $('section').getAttribute('aria-pressed') === 'true';
    $('section-control').hidden = !clip;
    viewer?.setGrid($('grid').getAttribute('aria-pressed') === 'true');
    viewer?.setEdges($('edges').getAttribute('aria-pressed') === 'true');
    viewer?.setSection(clip ? Number($('section-depth').value) / 100 : null);
    viewer?.restoreCamera(preview.camera);
    if (Object.values(viewLabels).includes(preview.mode)) $('camera-label').textContent = preview.mode;
  }
  if (typeof saved.expanded === 'boolean') state.expanded = saved.expanded;
  if (typeof saved.search === 'string') $('search').value = saved.search;
  $('viewport-title').textContent = state.project.name.trim() || state.model.name;
  renderProject();
  renderTree();
  if (saved.selected === null || state.parts.has(saved.selected)) selectPart(saved.selected);
  if (tabs.includes(saved.tab)) selectTab(saved.tab);
  renderStatus();
}

async function importFiles(files) {
  if (!files.length || state.busy) return;
  setBusy(true);
  try {
    let restored;
    if (files.some((file) => file.name.toLowerCase().endsWith(workFileExtension))) {
      if (files.length !== 1) throw new Error('Ouvrez un seul fichier projet à la fois.');
      restored = await openWorkFile(files[0]);
      files = restored.files;
    }
    const { model, assisted, filename } = await importModel(files);
    if (assisted) {
      if (restored) throw new Error('Le modèle de ce projet ne peut pas être chargé directement.');
      showFormats(assisted, filename);
      return;
    }
    setPanel('view');
    setModel(model, files.reduce((total, file) => total + file.size, 0));
    state.files = files;
    if (restored) restoreWork(restored.snapshot);
    notify(restored ? 'Projet rouvert.' : 'Modèle importé.');
  } catch (error) {
    notify(error.message || 'Impossible de lire ce fichier.', true);
  } finally {
    setBusy(false);
    $('files').value = '';
  }
}

for (const id of ['open', 'open-empty']) $(id).addEventListener('click', () => $('files').click());
$('files').addEventListener('change', () => importFiles([...$('files').files]));

let dragDepth = 0;
window.addEventListener('dragover', (event) => {
  if (event.dataTransfer.types.includes('Files')) event.preventDefault();
});
$('viewport').addEventListener('dragenter', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  dragDepth++;
  if (!state.busy) $('drop-overlay').hidden = false;
});
$('viewport').addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) $('drop-overlay').hidden = true;
});
async function walkEntry(entry, files) {
  if (entry.isFile) {
    if (files.length >= 512) throw new Error('Le dossier contient trop de fichiers. Sélectionnez le modèle et ses ressources.');
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    if (!file.name.startsWith('.')) files.push(file);
    return;
  }
  if (!entry.isDirectory || entry.name.startsWith('.')) return;
  const reader = entry.createReader();
  while (true) {
    const entries = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!entries.length) return;
    for (const child of entries) await walkEntry(child, files);
  }
}

window.addEventListener('drop', async (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  dragDepth = 0;
  $('drop-overlay').hidden = true;
  if (state.busy) return;
  const entries = [...event.dataTransfer.items].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.some((entry) => entry.isDirectory)) {
    importFiles([...event.dataTransfer.files]);
    return;
  }
  const files = [];
  setBusy(true);
  try {
    for (const entry of entries) await walkEntry(entry, files);
  } catch (error) {
    notify(error.message || 'Impossible de lire ce dossier.', true);
    return;
  } finally {
    setBusy(false);
  }
  importFiles(files);
});

function setPanel(panel) {
  document.querySelector('.workspace').dataset.activePanel = panel;
  document.querySelectorAll('[data-panel]').forEach((button) => {
    const active = button.dataset.panel === panel;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

document.querySelectorAll('[data-panel]').forEach((button) => {
  button.addEventListener('click', () => setPanel(button.dataset.panel));
});
$('inspect-selection').addEventListener('click', () => {
  setPanel('properties');
  $(state.tab + '-tab').focus();
});
$('frame-selection').addEventListener('click', () => {
  setPanel('view');
  $('fit').focus();
  viewer?.fit(state.selected);
});
setPanel('view');

function toggleTool(id, callback) {
  const button = $(id);
  button.addEventListener('click', () => {
    const on = button.getAttribute('aria-pressed') !== 'true';
    button.setAttribute('aria-pressed', String(on));
    callback(on);
  });
}

function closeCamera() {
  $('camera-menu').hidden = true;
  $('camera-mode').setAttribute('aria-expanded', 'false');
}

$('camera-mode').addEventListener('click', () => {
  const open = $('camera-menu').hidden;
  $('camera-menu').hidden = !open;
  $('camera-mode').setAttribute('aria-expanded', String(open));
});
document.querySelectorAll('[data-view]').forEach((button) => {
  button.addEventListener('click', () => {
    viewer?.setView(button.dataset.view);
    $('camera-label').textContent = viewLabels[button.dataset.view];
    const fromMenu = $('camera-menu').contains(button);
    closeCamera();
    if (fromMenu) $('camera-mode').focus();
  });
});
document.addEventListener('click', (event) => {
  if (!event.target.closest('.camera')) closeCamera();
});

$('fit').addEventListener('click', () => viewer?.fit());
$('drawing-fit').addEventListener('click', () => setDrawingZoom(1));
$('drawing-zoom-in').addEventListener('click', () => setDrawingZoom(drawingZoom + 0.35));
$('drawing-zoom-out').addEventListener('click', () => setDrawingZoom(drawingZoom - 0.35));
toggleTool('grid', (on) => viewer?.setGrid(on));
toggleTool('edges', (on) => viewer?.setEdges(on));
toggleTool('section', (on) => {
  $('section-control').hidden = !on;
  viewer?.setSection(on ? Number($('section-depth').value) / 100 : null);
});
$('section-depth').addEventListener('input', () => {
  $('section-value').textContent = $('section-depth').value + ' %';
  viewer?.setSection(Number($('section-depth').value) / 100);
});

function safeName(name) {
  return (name || 'modele').trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/, '').slice(0, 120) || 'modele';
}

$('save-project').addEventListener('click', () => {
  try {
    const name = state.project?.name.trim() || state.model.name;
    download(saveWorkFile(state.files, snapshot()), safeName(name) + workFileExtension);
    notify('Projet téléchargé.');
  } catch (error) {
    notify(error.message || 'Impossible d’enregistrer le projet.', true);
  }
});

function download(payload, filename) {
  const url = payload instanceof Blob ? URL.createObjectURL(payload) : payload;
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  if (payload instanceof Blob) setTimeout(() => URL.revokeObjectURL(url), 30000);
}

$('capture').addEventListener('click', () => {
  try {
    download(viewer.takeScreenshot(), safeName(state.project.name) + '.png');
    notify('Capture téléchargée.');
  } catch (error) {
    notify(error.message || 'Impossible de capturer l’aperçu.', true);
  }
});

document.addEventListener('keydown', (event) => {
  if (state.model && (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's') {
    event.preventDefault();
    if (!event.repeat && !document.querySelector('dialog[open]')) $('save-project').click();
    return;
  }
  if (event.key === 'Escape' && !$('camera-menu').hidden) {
    closeCamera();
    $('camera-mode').focus();
  }
  if (!viewer || event.altKey || event.ctrlKey || event.metaKey || event.repeat ||
      document.querySelector('dialog[open]') || event.target.closest('input, textarea, select, [contenteditable]')) return;
  if (event.key.toLowerCase() === 'f') $('fit').click();
  if (event.key.toLowerCase() === 'g') $('grid').click();
});

function positionsForExport(positions) {
  if (state.project.axis !== 'z') return positions;
  const rotated = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    rotated[i] = positions[i];
    rotated[i + 1] = positions[i + 2];
    rotated[i + 2] = -positions[i + 1];
  }
  return rotated;
}

function getExportModel() {
  const objects = [...state.parts.values()].map((part) => {
    const properties = [];
    const names = new Set();
    for (const property of part.properties) {
      const name = property.name.trim();
      const value = property.value.trim();
      if (!name && !value) continue;
      if (!name) throw new Error('Renseignez le nom de chaque propriété de « ' + elementName(part) + ' ».');
      if (names.has(name.toLocaleLowerCase('fr'))) throw new Error('La propriété « ' + name + ' » est présente plusieurs fois sur « ' + elementName(part) + ' ».');
      names.add(name.toLocaleLowerCase('fr'));
      properties.push({ name, value });
    }
    return {
      name: elementName(part),
      description: part.description.trim(),
      manufacturer: part.manufacturer.trim(),
      reference: part.reference.trim(),
      ifcClass: part.ifcClass,
      properties,
      productProperties: productFields.filter((field) => Object.hasOwn(part.product, field.key))
        .map((field) => ({ name: field.label, value: part.product[field.key].trim() })),
      positions: positionsForExport(part.item.positions),
      indices: part.item.indices,
      color: part.item.color,
    };
  });
  return {
    ...state.project,
    name: state.project.name.trim() || state.model.name,
    objects,
  };
}

const exportDialog = $('export-dialog');
const exportGroups = [
  ['BIM et CAO', [
    ['ifc', 'IFC4', 'Maillage et propriétés BIM'],
    ['bim-json', 'BIM JSON', 'Maillage et propriétés'],
    ['dwg', 'DWG', 'Dessin AutoCAD'],
    ['dxf', 'DXF', 'Échange CAO'],
    ['skp', 'SKP', 'Modèle SketchUp'],
    ['rfa', 'RFA', 'Moteur de création RFA requis'],
  ]],
  ['Scènes 3D', [
    ['fbx', 'FBX', 'Scène et maillage'],
    ['glb', 'GLB', 'Scène dans un fichier binaire'],
    ['gltf', 'glTF', 'Scène dans un fichier JSON'],
    ['dae', 'DAE', 'Scène COLLADA'],
    ['3ds', '3DS', 'Maillage 3D Studio'],
  ]],
  ['Maillages et fabrication', [
    ['obj', 'OBJ + MTL', 'Maillage et matériaux dans un ZIP'],
    ['ply', 'PLY', 'Maillage et couleurs'],
    ['stl', 'STL', 'Maillage pour fabrication'],
    ['3mf', '3MF', 'Maillage pour impression 3D'],
  ]],
];
let exporting = false;
let exportDialogRevision = 0;

function renderExportOptions(groups) {
  const options = $('export-options');
  options.replaceChildren();
  for (const [groupName, formats] of groups) {
    const group = document.createElement('section');
    group.className = 'export-group';
    const title = document.createElement('h3');
    title.textContent = groupName;
    const list = document.createElement('div');
    list.className = 'export-list';
    for (const [format, title, description] of formats) {
      const button = document.createElement('button');
      button.className = 'export-option';
      button.type = 'button';
      button.dataset.format = format;
      button.disabled = format === 'rfa' || format === 'skp';
      const text = document.createElement('span');
      const heading = document.createElement('strong');
      heading.textContent = title;
      const detail = document.createElement('small');
      detail.textContent = format === 'skp' ? 'Lanceur Mac et SDK SketchUp requis' : description;
      text.append(heading, detail);
      button.append(text, icon('download'));
      button.addEventListener('click', () => performExport(format));
      list.append(button);
    }
    group.append(title, list);
    options.append(group);
  }
}

$('export').addEventListener('click', async () => {
  if (exporting) {
    exportDialog.showModal();
    return;
  }
  const revision = ++exportDialogRevision;
  $('export-title').textContent = state.model.drawing ? 'Exporter le plan' : 'Exporter le modèle';
  $('export-filename').textContent = state.project?.name.trim() || state.model.name;
  $('export-feedback').hidden = true;
  renderExportOptions(state.model.drawing
    ? [['Formats de plan', [
      ['svg', 'SVG', 'Tracé de l’aperçu'],
      ['dwg', 'DWG', state.model.format === 'DWG' ? 'Copie du dessin source' : 'Dessin AutoCAD'],
      ['dxf', 'DXF', 'Échange CAO'],
    ]]]
    : exportGroups);
  exportDialog.showModal();
  $('export-options').scrollTop = 0;
  const skp = $('export-options').querySelector('[data-format="skp"]');
  if (!skp) return;
  try {
    const { canExportSkp } = await import('./cad/skp-export.js');
    const available = await canExportSkp();
    if (revision !== exportDialogRevision || !available) return;
    skp.dataset.available = 'true';
    skp.disabled = exporting;
    skp.querySelector('small').textContent = 'Modèle SketchUp';
  } catch {
    // Le SDK SketchUp est facultatif.
  }
});
$('help').addEventListener('click', () => $('help-dialog').showModal());
const formatHelp = [
  { title: 'Import direct', text: 'IFC, FBX, 3DS, DXF, OBJ + MTL, STL, GLB, glTF, PLY avec faces, 3MF et projet Atelier BIM.' },
  { extension: 'dwg', title: 'DWG · AutoCAD', text: 'Affichez les plans 2D directement. Pour un fichier contenant des solides ACIS, ouvrez le DWG dans AutoCAD, exportez les solides avec STLOUT, puis ouvrez le STL dans Atelier BIM.', link: 'cad/README.md' },
  { extension: 'skp', title: 'SKP · SketchUp', text: 'Sur Mac, utilisez Convertir-SKP.command avec le lecteur SketchUp de Cinema 4D. Vous pouvez aussi exporter en FBX depuis SketchUp Pro.', link: 'cad/README.md' },
  { extension: 'gsm', title: 'GSM · Archicad', text: 'Chargez le GSM dans la bibliothèque Archicad, placez l’objet dans un projet, puis exportez la vue 3D en IFC.', link: 'cad/README.md' },
  { extension: 'rfa', title: 'RFA · Revit', text: 'Dans Revit sous Windows, utilisez la commande Atelier BIM – Exporter une famille. Ouvrez ensuite le fichier .bim.json dans Atelier BIM.', link: 'revit/README.md' },
];

function showFormats(extension, filename) {
  $('format-message').textContent = filename || 'Choisissez un modèle et ses fichiers associés.';
  const container = $('format-help');
  container.replaceChildren();
  for (const item of formatHelp) {
    const article = document.createElement('article');
    if (extension && item.extension === extension) article.className = 'highlight';
    const title = document.createElement('strong');
    title.textContent = item.title;
    const body = document.createElement('p');
    body.textContent = item.text;
    article.append(title, body);
    if (item.link) {
      const link = document.createElement('a');
      link.href = item.link;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = 'Ouvrir le guide';
      body.append(' ', link);
    }
    container.append(article);
  }
  $('formats-dialog').showModal();
  container.querySelector('.highlight')?.scrollIntoView({ block: 'nearest' });
}

$('formats-empty').addEventListener('click', () => showFormats());
$('formats-help').addEventListener('click', () => {
  $('help-dialog').close();
  showFormats();
});
document.querySelectorAll('[data-close]').forEach((button) => {
  button.addEventListener('click', () => $(button.dataset.close).close());
});
document.querySelectorAll('dialog').forEach((dialog) => {
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  });
});

function withProductProperties(model) {
  return {
    ...model,
    objects: model.objects.map((object) => ({
      ...object,
      properties: [
        ...object.properties,
        ...object.productProperties.map(({ name, value }) => ({ name: 'Fiche produit · ' + name, value })),
      ],
    })),
  };
}

async function exportPayload(format, model, name, sourceFiles) {
  if (format === 'ifc') return { blob: exportIfc({ ...model, filename: name + '.ifc' }), extension: 'ifc' };
  if (format === 'bim-json') return { blob: exportRevitPackage(withProductProperties(model)), extension: 'bim.json' };
  if (format === 'svg') return { blob: new Blob([model.drawing.svg], { type: 'image/svg+xml' }), extension: 'svg' };
  if (format === 'dwg' && model.drawing) {
    const original = sourceFiles.find((source) => source.name === model.filename && /\.dwg$/i.test(source.name));
    if (original) return { blob: original, extension: 'dwg' };
  }
  if (format === 'dwg' || format === 'dxf') {
    const { exportDwg, exportDxf } = await import('./cad/dwg-export.js');
    return { blob: format === 'dwg' ? await exportDwg(model) : exportDxf(model), extension: format };
  }
  if (format === 'skp') {
    const { exportSkp } = await import('./cad/skp-export.js');
    return { blob: await exportSkp(model), extension: 'skp' };
  }
  if (format === 'dae') {
    const { exportCollada } = await import('./collada-export.js');
    return exportCollada(withProductProperties(model));
  }
  const { exportMesh } = await import('./mesh-export.js');
  return exportMesh(withProductProperties(model), format);
}

async function performExport(format) {
  if (exporting) return;
  exporting = true;
  const feedback = $('export-feedback');
  const options = $('export-options');
  const buttons = options.querySelectorAll('button');
  const origin = options.querySelector('[data-format="' + format + '"]');
  const restoreFocus = document.activeElement === origin;
  options.setAttribute('aria-busy', 'true');
  feedback.classList.remove('error');
  feedback.textContent = 'Préparation du fichier…';
  feedback.hidden = false;
  if (restoreFocus) feedback.focus({ preventScroll: true });
  buttons.forEach((button) => { button.disabled = true; });
  try {
    const sourceFiles = state.files;
    const model = state.model.drawing ? state.model : getExportModel();
    await new Promise((resolve) => setTimeout(resolve, 25));
    const name = safeName(model.name);
    const { blob, extension } = await exportPayload(format, model, name, sourceFiles);
    const filename = name + (format === 'obj' ? '-obj' : '') + '.' + extension;
    download(blob, filename);
    feedback.textContent = filename + ' téléchargé.';
  } catch (error) {
    feedback.classList.add('error');
    feedback.textContent = error.message || 'L’export a échoué.';
  } finally {
    exporting = false;
    options.removeAttribute('aria-busy');
    for (const button of buttons) {
      const format = button.dataset.format;
      button.disabled = format === 'rfa' || (format === 'skp' && button.dataset.available !== 'true');
    }
    if (exportDialog.open && document.activeElement === feedback) origin?.focus({ preventScroll: true });
  }
}

setBusy(false);
