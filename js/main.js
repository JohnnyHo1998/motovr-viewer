import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import { Store, defaultData } from './store.js';
import { CMF } from './cmf.js';
import { Tools } from './tools.js';
import { XRManager } from './xr.js';
import { DesktopUI } from './ui.js';
import { buildDemoBike } from './demo.js';
import { library } from './library.js';
import { DEG, Label, disposeTree, fmtMM } from './util.js';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const THREE_VERSION = '0.170.0';
const params = new URLSearchParams(location.search);
export const UNITS = { m: 1, cm: 0.01, mm: 0.001, inch: 0.0254 };
const UNIT_NAME = { 1: 'm', 0.01: 'cm', 0.001: 'mm', 0.0254: 'inch' };

function autoUnit(maxDim) {
  if (maxDim >= 500) return 0.001; // mm
  if (maxDim >= 20) return 0.01; // cm
  return 1; // m
}

class App extends EventTarget {
  constructor() {
    super();
    this.data = defaultData();
    this.tool = 'none';
    this.meshes = [];
    this.dims = { L: 0, W: 0, H: 0 };
    this.unitScale = 1;
    this.unitAuto = 1;
    this.envVisible = true;
    this.modelKey = null;
    this.modelLabel = '';
    this.modelRoot = null;
    this.modelEntries = [];
    this.shadowDirty = true;
    this.raycaster = new THREE.Raycaster();
    this.raycaster.firstHitOnly = true;
    this.floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

    this.initRenderer();
    this.initScene();
    this.store = new Store(this);
    this.cmf = new CMF(this);
    this.tools = new Tools(this);
    this.xr = new XRManager(this);
    this.ui = new DesktopUI(this);
    this.initDesktopInput();

    this.on('xr-changed', (on) => {
      this.frontArrow.visible = !on;
      this.tools.rebuild();
    });
    this.on('online', (ok) => this.ui.setStatus(ok ? '已重新連線伺服器' : '⚠ 無法連線伺服器，變更未儲存', !ok));

    this.clock = new THREE.Clock();
    this.renderer.setAnimationLoop(() => this.frame());
    this.store.startPolling((d) => this.applyRemoteData(d));
    this.start();
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  on(type, fn) {
    this.addEventListener(type, (e) => fn(e.detail));
  }

  // ------------------------------------------------------------------ setup
  initRenderer() {
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }));
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.setClearColor(0x000000, 0);
    r.toneMapping = THREE.NeutralToneMapping;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.shadowMap.autoUpdate = false;
    r.xr.enabled = true;
    r.xr.setReferenceSpaceType('local-floor');
    r.xr.setFoveation(parseFloat(params.get('foveation') ?? '0.3'));
    r.xr.setFramebufferScaleFactor(parseFloat(params.get('res') ?? '1'));
    const vp = document.getElementById('viewport');
    vp.appendChild(r.domElement);
    this.resizeViewport = () => {
      if (r.xr.isPresenting || !this.camera) return;
      const w = Math.max(1, vp.clientWidth), h = Math.max(1, vp.clientHeight);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      r.setSize(w, h);
    };
    r.setSize(Math.max(1, vp.clientWidth), Math.max(1, vp.clientHeight));
    new ResizeObserver(() => this.resizeViewport()).observe(vp);

    const draco = new DRACOLoader().setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
    const ktx2 = new KTX2Loader()
      .setTranscoderPath(`https://cdn.jsdelivr.net/npm/three@${THREE_VERSION}/examples/jsm/libs/basis/`)
      .detectSupport(r);
    this.loader = new GLTFLoader().setDRACOLoader(draco).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
  }

  initScene() {
    const scene = (this.scene = new THREE.Scene());
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

    this.camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.02, 300);
    this.player = new THREE.Group();
    this.player.name = 'player';
    this.player.add(this.camera);
    scene.add(this.player);
    this.camera.position.set(1.2, 1.5, 1.6);

    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.12;
    this.orbit.maxPolarAngle = Math.PI * 0.495;
    this.orbit.target.set(0, 0.6, -1.6);

    // --- virtual environment (hidden in passthrough)
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(80, 48, 24),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          top: { value: new THREE.Color('#aeb8c4') },
          horizon: { value: new THREE.Color('#e4e7ea') },
          bottom: { value: new THREE.Color('#8f949a') },
        },
        vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom; varying vec3 vDir;
          void main(){ float h = vDir.y; vec3 c = h > 0.0 ? mix(horizon, top, pow(h, 0.7)) : mix(horizon, bottom, pow(-h, 0.35));
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          }`,
      }),
    );
    sky.renderOrder = -10;
    sky.frustumCulled = false;

    const floorTex = this.makeFloorTexture();
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(30, 96),
      new THREE.MeshStandardMaterial({ color: '#c3c6ca', roughness: 0.92, metalness: 0, map: floorTex }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;

    this.env = new THREE.Group();
    this.env.add(sky, floor);
    scene.add(this.env);

    // shadow catcher used in passthrough (MR) mode
    this.shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.38 }));
    this.shadowCatcher.rotation.x = -Math.PI / 2;
    this.shadowCatcher.receiveShadow = true;
    this.shadowCatcher.visible = false;
    scene.add(this.shadowCatcher);

    // --- light for shadows (reflections come from the environment map)
    this.sun = new THREE.DirectionalLight(0xffffff, 1.4);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.sun.shadow.radius = 4;
    scene.add(this.sun, this.sun.target);

    // --- bike pivot: origin = ground contact center, +Z = forward
    this.bike = new THREE.Group();
    this.bike.name = 'bike';
    scene.add(this.bike);

    this.frontArrow = new THREE.Group();
    const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0.005, 0), 0.4, 0x2f6fe0, 0.12, 0.08);
    const lbl = new Label('前', { lineHeight: 0.05, accent: '#2f6fe0' });
    lbl.position.set(0, 0.02, 0.45);
    this.frontArrow.add(arrow, lbl);
    this.bike.add(this.frontArrow);
  }

  makeFloorTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 512, 512);
    g.strokeStyle = 'rgba(0,0,0,0.22)';
    g.lineWidth = 3;
    g.strokeRect(0, 0, 512, 512); // 1 m grid lines
    g.strokeStyle = 'rgba(0,0,0,0.07)';
    g.lineWidth = 2;
    for (let i = 1; i < 10; i++) {
      g.beginPath();
      g.moveTo(i * 51.2, 0);
      g.lineTo(i * 51.2, 512);
      g.moveTo(0, i * 51.2);
      g.lineTo(512, i * 51.2);
      g.stroke();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(60, 60); // circle radius 30 m -> 1 m per tile
    t.anisotropy = 8;
    return t;
  }

  // ------------------------------------------------------------------ models
  async start() {
    await this.refreshModelList();
    const want = params.get('model') || localStorage.getItem('motovr.lastModel');
    const entry =
      this.modelEntries.find((e) => e.id === want) ||
      this.modelEntries.find((e) => e.key === want) ||
      this.modelEntries.find((e) => !e.demo) ||
      this.modelEntries[0];
    if (entry) await this.loadEntry(entry);
  }

  /** Server mode = started from start.bat on a PC (models/ folder + data/ sync).
   *  Standalone mode = opened from any static HTTPS host: models and settings live in this device's browser. */
  async detectMode() {
    if (params.has('standalone')) {
      this.mode = 'standalone';
      return [];
    }
    try {
      const r = await fetch('/api/models', { cache: 'no-store' });
      const list = r.ok ? await r.json() : null;
      if (Array.isArray(list)) {
        this.mode = 'server';
        return list;
      }
    } catch (e) {
      /* no server */
    }
    this.mode = 'standalone';
    return [];
  }

  async refreshModelList() {
    const list = await this.detectMode();
    const entries = list.map((m) => ({
      id: 'srv:' + m.name,
      key: m.name,
      label: m.name,
      url: '/models/' + m.name.split('/').map(encodeURIComponent).join('/'),
      size: m.size,
    }));
    for (const m of await library.list()) {
      entries.push({ id: 'dev:' + m.name, key: m.name, label: m.name, device: true, size: m.size });
    }
    entries.push({ id: '__demo__', key: '__demo__', label: '示範機車（內建簡易模型）', demo: true });
    this.modelEntries = entries;
    this.emit('models-listed');
  }

  /** Save GLB files picked by the user into this device's library, then open the first one. */
  async addDeviceModels(files) {
    const ui = this.ui;
    let first = null;
    for (const f of files) {
      if (!/\.glb$/i.test(f.name)) {
        ui.setStatus(`略過 ${f.name}：只支援 .glb`, true);
        continue;
      }
      ui.setStatus(`儲存 ${f.name} 到此裝置 …`);
      try {
        await library.add(f);
        first = first || f.name;
      } catch (e) {
        console.error(e);
        ui.setStatus(`無法儲存 ${f.name}：${e.message || e}（裝置空間不足？）`, true);
        return;
      }
    }
    await this.refreshModelList();
    const entry = first && this.modelEntries.find((e) => e.id === 'dev:' + first);
    if (entry) await this.loadEntry(entry);
  }

  async removeDeviceModel(entry) {
    await library.remove(entry.key);
    await this.refreshModelList();
    if (this.modelId === entry.id) {
      const next = this.modelEntries.find((e) => !e.demo) || this.modelEntries[0];
      await this.loadEntry(next);
    }
  }

  async loadEntry(entry) {
    const ui = this.ui;
    ui.setStatus(`載入 ${entry.label} …`);
    let root;
    try {
      if (entry.demo) {
        root = buildDemoBike();
      } else {
        if (entry.device) {
          const blob = await library.get(entry.key);
          if (!blob) throw new Error('此裝置找不到這個模型');
          entry = { ...entry, url: URL.createObjectURL(blob), blobUrl: true };
        }
        const gltf = await this.loader.loadAsync(entry.url, (e) => {
          if (e.total) ui.setStatus(`載入 ${entry.label} … ${Math.round((e.loaded / e.total) * 100)}%`);
          else ui.setStatus(`載入 ${entry.label} … ${(e.loaded / 1048576).toFixed(1)} MB`);
        });
        root = gltf.scene || gltf.scenes[0];
      }
    } catch (err) {
      console.error(err);
      ui.setStatus(`載入失敗：${err.message || err}`, true);
      return;
    } finally {
      if (entry.blobUrl) URL.revokeObjectURL(entry.url);
    }

    ui.setStatus('建立加速結構 …');
    await new Promise((r) => setTimeout(r, 0));
    this.clearModel();
    this.modelRoot = new THREE.Group();
    this.modelRoot.name = 'model';
    this.modelRoot.add(root);
    this.bike.add(this.modelRoot);
    let tris = 0;
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      // refraction (transmission) needs an extra full render pass: too heavy for Quest,
      // so show transmissive parts (lenses, glass) as simple see-through material instead
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (m && m.transmission > 0) {
          m.transmission = 0;
          m.transparent = true;
          m.opacity = Math.min(m.opacity, 0.45);
          m.depthWrite = false;
        }
        if (m && m.transparent && m.opacity < 1) o.castShadow = false;
      }
      if (!o.isSkinnedMesh && !o.isInstancedMesh && !o.geometry.boundsTree) o.geometry.computeBoundsTree();
      tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
      this.meshes.push(o);
    });
    this.triangles = tris;
    this.cmf.register(root);

    this.modelKey = entry.key;
    this.modelId = entry.id;
    this.modelLabel = entry.label;
    this.data = await this.store.load(entry.key);
    this.renderer.toneMappingExposure = this.data.exposure;
    this.tools.pendingA = null;
    this.layoutModel();
    this.cmf.applyAll();
    this.resetBikePlacement();
    this.tools.rebuild();
    this.frameDesktopCamera();
    localStorage.setItem('motovr.lastModel', entry.id);
    this.emit('model-loaded', entry);
    this.emit('data-changed');
    const { L, W, H } = this.dims;
    ui.setStatus(`${entry.label}　${fmtMM(L)} × ${fmtMM(W)} × ${fmtMM(H)} mm　${Math.round(tris / 1000).toLocaleString()} k 面`);
  }

  clearModel() {
    if (this.modelRoot) {
      this.bike.remove(this.modelRoot);
      disposeTree(this.modelRoot);
    }
    this.modelRoot = null;
    this.meshes = [];
  }

  /** Box of `obj` expressed in the bike pivot's local space. */
  localBox(obj) {
    this.bike.updateMatrixWorld(true);
    const inv = this.bike.matrixWorld.clone().invert();
    const box = new THREE.Box3();
    const m = new THREE.Matrix4();
    obj.updateWorldMatrix(true, true);
    obj.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      box.union(o.geometry.boundingBox.clone().applyMatrix4(m.multiplyMatrices(inv, o.matrixWorld)));
    });
    return box;
  }

  /** Apply unit + rotation, then put the model's ground-contact center at the pivot origin. */
  layoutModel() {
    const m = this.modelRoot;
    if (!m) return;
    const d = this.data;
    const [rx, ry, rz] = d.rot || [0, 0, 0];
    m.rotation.set(rx * DEG, ry * DEG, rz * DEG);
    m.scale.setScalar(1);
    m.position.set(0, 0, 0);
    const raw = this.localBox(m).getSize(new THREE.Vector3());
    this.unitAuto = autoUnit(Math.max(raw.x, raw.y, raw.z));
    this.unitScale = d.unit === 'auto' ? this.unitAuto : UNITS[d.unit] || 1;
    m.scale.setScalar(this.unitScale);
    const box = this.localBox(m);
    const c = box.getCenter(new THREE.Vector3());
    m.position.set(-c.x, -box.min.y, -c.z);
    const s = box.getSize(new THREE.Vector3());
    this.dims = { L: s.z, W: s.x, H: s.y };
    this.frontArrow.position.set(0, 0, s.z / 2 + 0.05);
    this.updateLight();
  }

  unitName(scale = this.unitScale) {
    return UNIT_NAME[scale] || String(scale);
  }

  seatLocal() {
    const d = this.data;
    if (d.seat) return new THREE.Vector3().fromArray(d.seat);
    return new THREE.Vector3(0, this.dims.H * 0.68, -this.dims.L * 0.12);
  }

  resetBikePlacement() {
    // side view: bike 1.2 m in front of the user, front pointing to the user's right
    this.bike.position.set(0, 0, -(1.2 + this.dims.W / 2));
    this.bike.rotation.set(0, Math.PI / 2, 0);
    this.updateLight();
  }

  updateLight() {
    const p = this.bike.position;
    const s = Math.max(this.dims.L, this.dims.W, 0.5) * 0.75 + 0.3;
    this.sun.position.set(p.x + 1.2, p.y + 4, p.z + 1.8);
    this.sun.target.position.set(p.x, p.y + this.dims.H * 0.4, p.z);
    const c = this.sun.shadow.camera;
    c.left = -s;
    c.right = s;
    c.top = s;
    c.bottom = -s;
    c.near = 0.5;
    c.far = 12;
    c.updateProjectionMatrix();
    this.shadowCatcher.position.set(p.x, 0.001, p.z);
    this.shadowCatcher.scale.set(s * 2, s * 2, 1);
    this.shadowDirty = true;
  }

  frameDesktopCamera() {
    if (this.renderer.xr.isPresenting) return;
    const { L, H } = this.dims;
    const target = this.bike.position.clone().add(new THREE.Vector3(0, H * 0.45, 0));
    const dist = Math.max(L, H, 1) * 1.5 + 0.4;
    this.orbit.target.copy(target);
    this.camera.position.copy(target).add(new THREE.Vector3(dist * 0.35, dist * 0.3, dist * 0.9));
    this.orbit.update();
  }

  desktopRideView() {
    if (this.renderer.xr.isPresenting) return;
    this.bike.updateMatrixWorld(true);
    const seat = this.bike.localToWorld(this.seatLocal());
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.bike.quaternion);
    const eye = seat.clone().addScaledVector(fwd, 0.04);
    eye.y += this.data.eyeAboveSeat;
    this.camera.position.copy(eye);
    this.orbit.target.copy(eye).addScaledVector(fwd, 0.6).add(new THREE.Vector3(0, -0.35, 0));
    this.orbit.update();
  }

  // ------------------------------------------------------------------ state changes
  save(emit = true) {
    this.store.save();
    if (emit) this.emit('data-changed');
  }

  setTool(t) {
    if (this.tool === t) return;
    this.tool = t;
    this.tools.pendingA = null;
    this.tools.setHover(null);
    this.tools.rebuild();
    this.emit('tool-changed', t);
  }

  setEnvVisible(v) {
    this.envVisible = v;
    this.env.visible = v;
    this.shadowCatcher.visible = !v;
    this.shadowDirty = true;
    this.emit('env-changed', v);
  }

  setExposure(v) {
    this.data.exposure = Math.round(v * 100) / 100;
    this.renderer.toneMappingExposure = this.data.exposure;
    this.save();
  }

  setUnit(u) {
    this.data.unit = u;
    this.relayout();
  }

  rotate(axis) {
    const r = (this.data.rot = [...(this.data.rot || [0, 0, 0])]);
    r[axis] = (r[axis] + 90) % 360;
    this.relayout();
  }

  resetRotation() {
    this.data.rot = [0, 0, 0];
    this.relayout();
  }

  relayout() {
    this.layoutModel();
    this.resetBikePlacement();
    this.frameDesktopCamera();
    this.tools.rebuild();
    this.save();
  }

  applyRemoteData(d) {
    const old = this.data;
    this.data = Object.assign(defaultData(), d);
    if (JSON.stringify(old.rot) !== JSON.stringify(this.data.rot) || old.unit !== this.data.unit) {
      this.layoutModel();
      this.updateLight();
    }
    this.renderer.toneMappingExposure = this.data.exposure;
    this.cmf.applyAll();
    this.tools.rebuild();
    this.emit('data-changed');
    this.emit('cmf-changed');
  }

  // ------------------------------------------------------------------ picking
  raycast(raycaster, includeFloor) {
    let best = null;
    if (this.meshes.length) {
      const hits = raycaster.intersectObjects(this.meshes, false);
      if (hits.length) best = hits[0];
    }
    if (includeFloor) {
      const p = raycaster.ray.intersectPlane(this.floorPlane, new THREE.Vector3());
      if (p) {
        const dist = raycaster.ray.origin.distanceTo(p);
        if (!best || dist < best.distance) best = { point: p, distance: dist, object: null, floor: true };
      }
    }
    return best;
  }

  raycastFromScreen(x, y) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycast(this.raycaster, this.tools.wantsFloor());
  }

  initDesktopInput() {
    const el = this.renderer.domElement;
    let down = null;
    el.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY, b: e.button }));
    el.addEventListener('pointerup', (e) => {
      if (!down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const b = down.b;
      down = null;
      if (moved > 5 || b !== 0 || this.tool === 'none') return;
      this.tools.onHit(this.raycastFromScreen(e.clientX, e.clientY));
    });
    el.addEventListener('pointermove', (e) => {
      this.pointer = { x: e.clientX, y: e.clientY };
      this.hoverDirty = true;
    });
    el.addEventListener('pointerleave', () => {
      this.pointer = null;
      this.hoverDirty = true;
    });
    addEventListener('keydown', (e) => {
      if (e.target.matches('input, select, textarea')) return;
      if (e.key === 'Escape') this.tools.cancel();
    });
  }

  updateDesktopHover() {
    if (!this.hoverDirty) return;
    this.hoverDirty = false;
    if (this.tool === 'none' || !this.pointer) return this.tools.setHover(null);
    this.tools.setHover(this.raycastFromScreen(this.pointer.x, this.pointer.y));
  }

  // ------------------------------------------------------------------ loop
  frame() {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    if (this.renderer.xr.isPresenting) {
      this.xr.update(dt);
    } else {
      this.orbit.update();
      this.updateDesktopHover();
    }
    this.cmf.update(dt);
    if (this.shadowDirty) {
      this.renderer.shadowMap.needsUpdate = true;
      this.shadowDirty = false;
    }
    this.renderer.render(this.scene, this.camera);
  }
}

window.app = new App();

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('offline cache unavailable', e));
}
