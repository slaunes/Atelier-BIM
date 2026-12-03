import {
  ACESFilmicToneMapping,
  Box3,
  Color,
  DirectionalLight,
  EdgesGeometry,
  GridHelper,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  PCFShadowMap,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  PMREMGenerator,
  Raycaster,
  Scene,
  ShadowMaterial,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const FRAME_DIRECTIONS = {
  iso: [3.15, 2.05, 5.3],
  front: [0, 0, 1],
  right: [1, 0, 0],
  left: [-1, 0, 0],
  back: [0, 0, -1],
  top: [0, 1, 0.0001],
  bottom: [0, -1, 0.0001],
};
const EDGES_LIMIT = 160_000;
const VIEWER_PALETTES = {
  dark: {
    grid: [[0x748490, 0.24], [0x81909b, 0.32]],
    edge: 0xe7b195,
    edgeOpacity: 0.68,
    selection: 0xf0a576,
    shadowOpacity: 0.38,
    exposure: 1.18,
  },
  light: {
    grid: [[0x727272, 0.18], [0x5e5e5e, 0.25]],
    edge: 0x454545,
    edgeOpacity: 0.72,
    selection: 0x4a4a4a,
    shadowOpacity: 0.24,
    exposure: 1.03,
  },
};

export function createViewer(container, { onSelect, theme = 'dark' } = {}) {
  const renderer = new WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.setClearColor(0, 0);

  const canvas = renderer.domElement;
  canvas.setAttribute('aria-label', 'Aperçu du modèle en trois dimensions');
  canvas.className = 'viewer-canvas';
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.touchAction = 'none';
  container.append(canvas);

  const scene = new Scene();
  const room = new RoomEnvironment();
  const pmrem = new PMREMGenerator(renderer);
  const environment = pmrem.fromScene(room, 0.035);
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.69;
  room.dispose();
  pmrem.dispose();

  const camera = new PerspectiveCamera(34, 1, 0.025, 130);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.minDistance = 0.12;
  controls.maxDistance = 48;
  controls.zoomToCursor = true;
  controls.rotateSpeed = 0.68;
  controls.zoomSpeed = 0.9;
  controls.panSpeed = 0.9;

  const sceneParts = new Group();
  scene.add(sceneParts);
  const hemi = new HemisphereLight(0xe6f3ff, 0x4a5460, 0.86);
  const mainLight = new DirectionalLight(0xffeddb, 2.48);
  mainLight.position.set(-3.5, 6.8, 5.3);
  mainLight.castShadow = true;
  mainLight.shadow.mapSize.set(1536, 1536);
  Object.assign(mainLight.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 0.2, far: 19 });
  mainLight.shadow.normalBias = 0.035;
  mainLight.shadow.bias = -0.00014;
  mainLight.shadow.radius = 2.4;
  const rim = new DirectionalLight(0xb2d9f5, 1.65);
  rim.position.set(4.5, 3.6, -3.6);
  const fill = new DirectionalLight(0x9fb8d6, 0.57);
  fill.position.set(4.3, 1.9, 4.5);
  scene.add(hemi, mainLight, rim, fill);

  const grid = new Group();
  const grids = [new GridHelper(18, 36), new GridHelper(18, 9)];
  grids.forEach((lines, i) => {
    lines.material.vertexColors = false;
    lines.material.transparent = true;
    lines.material.depthWrite = false;
    lines.position.y = -0.011 + i * 0.001;
    grid.add(lines);
  });
  scene.add(grid);
  const floor = new Mesh(new PlaneGeometry(80, 80), new ShadowMaterial({ depthWrite: false }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.013;
  floor.receiveShadow = true;
  scene.add(floor);

  const selectionColor = new Color();
  const white = new Color(0xffffff);
  const edgeMaterial = new LineBasicMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  const sectionPlane = new Plane(new Vector3(0, -1, 0), 0);
  const raycaster = new Raycaster();
  const pointer = new Vector2();
  const parts = new Map();
  const bounds = new Box3();
  let currentTheme;
  let selectedId = null;
  let edgesVisible = false;
  let section = null;
  let frameId;
  let animationFrame = 0;
  let pressed = null;

  function paint() {
    if (!animationFrame) {
      animationFrame = requestAnimationFrame(() => {
        animationFrame = 0;
        renderer.render(scene, camera);
      });
    }
  }

  function resize() {
    const { clientWidth, clientHeight } = container;
    if (!clientWidth || !clientHeight) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.setSize(clientWidth, clientHeight, false);
    camera.aspect = clientWidth / clientHeight;
    camera.updateProjectionMatrix();
    if (frameId !== undefined) fit(frameId);
    paint();
  }

  function applyMaterialAppearance({ visual, color, emissive, luminance }, active) {
    if (color) {
      visual.color.copy(color);
      if (currentTheme === 'light' && luminance > 0.54) {
        const adjusted = 0.54 + (luminance - 0.54) * 0.22;
        visual.color.multiplyScalar(adjusted / luminance);
      } else if (currentTheme === 'dark' && luminance !== null && luminance < 0.08) {
        const blend = 0.55 * (0.08 - luminance) / (1 - luminance);
        visual.color.lerp(white, blend);
      }
      if (active) visual.color.lerp(selectionColor, 0.13);
    }
    if (emissive) {
      visual.emissive.copy(emissive);
      if (active) visual.emissive.lerp(selectionColor, 0.08);
    }
  }

  function indicate(record, active) {
    if (!record) return;
    for (const material of record.materials.values()) applyMaterialAppearance(material, active);
  }

  function setTheme(value) {
    const nextTheme = value === 'light' ? 'light' : 'dark';
    if (nextTheme === currentTheme) return;
    currentTheme = nextTheme;
    const palette = VIEWER_PALETTES[currentTheme];
    renderer.toneMappingExposure = palette.exposure;
    selectionColor.setHex(palette.selection);
    edgeMaterial.color.setHex(palette.edge);
    edgeMaterial.opacity = palette.edgeOpacity;
    floor.material.opacity = palette.shadowOpacity;
    grids.forEach((lines, index) => {
      const [color, opacity] = palette.grid[index];
      lines.material.color.setHex(color);
      lines.material.opacity = opacity;
    });
    for (const [id, record] of parts) indicate(record, id === selectedId);
    paint();
  }

  function select(id) {
    indicate(parts.get(selectedId), false);
    selectedId = parts.has(id) ? id : null;
    indicate(parts.get(selectedId), true);
    paint();
  }

  function materialFor(original, copies) {
    if (copies.has(original)) return copies.get(original).visual;
    const visual = original.clone();
    const color = original.color?.clone();
    const emissive = original.emissive?.clone();
    // A material tint alone cannot describe the brightness of sampled textures or vertex colors.
    const luminance = color && !visual.map && !visual.vertexColors
      ? 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b
      : null;
    const material = { visual, color, emissive, luminance };
    copies.set(original, material);
    applyMaterialAppearance(material, false);
    return visual;
  }

  function release() {
    const geometries = new Set();
    const textures = new Set();
    for (const record of parts.values()) {
      for (const { visual } of record.materials.values()) {
        for (const value of Object.values(visual)) {
          if (value?.isTexture) textures.add(value);
        }
        visual.dispose();
      }
      record.meshes.forEach(mesh => geometries.add(mesh.geometry));
      record.edges.forEach(line => line.geometry.dispose());
    }
    geometries.forEach(geometry => geometry.dispose());
    textures.forEach(texture => texture.dispose());
    parts.clear();
    sceneParts.clear();
    selectedId = null;
    frameId = undefined;
  }

  function addPart(part) {
    const object = part.mesh.clone(true);
    const materials = new Map();
    const meshes = [];
    object.traverse(mesh => {
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.partId = part.id;
      mesh.material = Array.isArray(mesh.material)
        ? mesh.material.map(material => materialFor(material, materials))
        : materialFor(mesh.material, materials);
      meshes.push(mesh);
    });
    parts.set(part.id, { object, meshes, materials, edges: [], triangles: part.indices.length / 3 });
    sceneParts.add(object);
  }

  function setEdges(visible) {
    edgesVisible = visible;
    for (const record of parts.values()) {
      if (visible && record.edges.length === 0 && record.triangles <= EDGES_LIMIT) {
        record.edges = record.meshes.map(mesh => {
          const line = new LineSegments(new EdgesGeometry(mesh.geometry, 24), edgeMaterial);
          mesh.add(line);
          return line;
        });
      }
      for (const line of record.edges) line.visible = visible;
    }
    paint();
  }

  function setSection(value) {
    section = Number.isFinite(value) && !bounds.isEmpty() ? Math.max(0, Math.min(1, value)) : null;
    sectionPlane.constant = bounds.min.y + (bounds.max.y - bounds.min.y) * (section ?? 1);
    renderer.clippingPlanes = section === null ? [] : [sectionPlane];
    paint();
  }

  function fitBox(box, direction) {
    if (box.isEmpty()) return;
    const target = box.getCenter(new Vector3());
    const size = box.getSize(new Vector3());
    const vertical = Math.tan(camera.fov * Math.PI / 360);
    const horizontal = vertical * camera.aspect;
    const forward = direction.clone().normalize();
    const right = new Vector3().crossVectors(camera.up, forward).normalize();
    const up = new Vector3().crossVectors(forward, right);
    let distance = 0;
    for (const x of [-0.5, 0.5]) {
      for (const y of [-0.5, 0.5]) {
        for (const z of [-0.5, 0.5]) {
          const corner = new Vector3(x * size.x, y * size.y, z * size.z);
          const margin = 0.76;
          const xDepth = Math.abs(corner.dot(right)) / (horizontal * margin);
          const yDepth = Math.abs(corner.dot(up)) / (vertical * margin);
          distance = Math.max(distance, corner.dot(forward) + Math.max(xDepth, yDepth));
        }
      }
    }
    controls.target.copy(target);
    camera.position.copy(target).addScaledVector(forward, Math.max(distance, 0.15));
    controls.update();
    paint();
  }

  function getVisibleBox(id) {
    const box = new Box3();
    for (const [key, record] of parts) {
      if (id ? key === id : record.object.visible) box.expandByObject(record.object);
    }
    return box.isEmpty() ? bounds : box;
  }

  function fit(id) {
    const direction = camera.position.clone().sub(controls.target).normalize();
    if (direction.lengthSq() === 0) direction.fromArray(FRAME_DIRECTIONS.iso);
    frameId = id ?? null;
    fitBox(getVisibleBox(id), direction);
  }

  function setView(view) {
    const direction = FRAME_DIRECTIONS[view] ?? FRAME_DIRECTIONS.iso;
    frameId = null;
    fitBox(getVisibleBox(), new Vector3(...direction));
  }

  function setOrientation(axis) {
    sceneParts.position.set(0, 0, 0);
    sceneParts.scale.setScalar(1);
    sceneParts.rotation.x = axis === 'z' ? -Math.PI / 2 : 0;

    sceneParts.updateMatrixWorld(true);
    bounds.setFromObject(sceneParts, true);
    if (!bounds.isEmpty()) {
      const size = bounds.getSize(new Vector3());
      const center = bounds.getCenter(new Vector3());
      const scale = 4.2 / (Math.max(size.x, size.y, size.z) || 1);
      sceneParts.scale.setScalar(scale);
      sceneParts.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
      sceneParts.updateMatrixWorld(true);
      bounds.min.multiplyScalar(scale).add(sceneParts.position);
      bounds.max.multiplyScalar(scale).add(sceneParts.position);
      setView('iso');
    }
    setSection(section);
    paint();
  }

  function setModel(model) {
    release();
    for (const part of model.parts) addPart(part);
    setOrientation('default');
    setEdges(edgesVisible);
  }

  function setVisible(id, visible) {
    const record = parts.get(id);
    if (record) record.object.visible = visible;
    paint();
  }

  const handleDown = event => {
    pressed = event.button === 0 && event.isPrimary ? new Vector2(event.clientX, event.clientY) : null;
  };
  const handleUp = event => {
    if (!pressed || pressed.distanceTo(new Vector2(event.clientX, event.clientY)) > 5) return;
    pressed = null;
    const rect = canvas.getBoundingClientRect();
    pointer.set(
      (event.clientX - rect.left) / rect.width * 2 - 1,
      -(event.clientY - rect.top) / rect.height * 2 + 1,
    );
    raycaster.setFromCamera(pointer, camera);
    const meshes = Array.from(parts.values()).filter(record => record.object.visible).flatMap(record => record.meshes);
    const hit = raycaster.intersectObjects(meshes, false).find(
      item => section === null || sectionPlane.distanceToPoint(item.point) >= 0,
    );
    const id = hit?.object.userData.partId ?? null;
    select(id);
    onSelect?.(id);
  };

  const observer = new ResizeObserver(resize);
  observer.observe(container);
  canvas.addEventListener('pointerdown', handleDown);
  canvas.addEventListener('pointerup', handleUp);
  controls.addEventListener('start', () => {
    frameId = undefined;
  });
  controls.addEventListener('change', paint);
  camera.position.set(...FRAME_DIRECTIONS.iso);
  controls.update();
  setTheme(theme);
  resize();

  return {
    setModel,
    setTheme,
    setOrientation,
    select,
    setVisible,
    setGrid(visible) {
      grid.visible = visible;
      paint();
    },
    setEdges,
    setSection,
    fit,
    setView,
    getCamera() {
      return { position: camera.position.toArray(), target: controls.target.toArray() };
    },
    restoreCamera(view) {
      const vector = (value) => Array.isArray(value) && value.length === 3 &&
        value.every((coordinate) => Number.isFinite(coordinate) && Math.abs(coordinate) < 100_000);
      if (!vector(view?.position) || !vector(view.target)) return;
      camera.position.fromArray(view.position);
      controls.target.fromArray(view.target);
      frameId = undefined;
      controls.update();
      paint();
    },
    takeScreenshot() {
      renderer.render(scene, camera);
      return canvas.toDataURL('image/png');
    },
    dispose() {
      if (animationFrame) cancelAnimationFrame(animationFrame);
      observer.disconnect();
      canvas.removeEventListener('pointerdown', handleDown);
      canvas.removeEventListener('pointerup', handleUp);
      controls.dispose();
      release();
      grids.forEach(lines => lines.dispose());
      floor.geometry.dispose();
      floor.material.dispose();
      mainLight.shadow.dispose();
      edgeMaterial.dispose();
      environment.dispose();
      renderer.dispose();
      canvas.remove();
    },
  };
}

