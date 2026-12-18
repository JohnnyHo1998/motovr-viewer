// Virtual environments around the bike: 展間 (showroom), 戶外 (outdoor), 攝影棚 (studio).
// Each scene has its own visible surroundings, its own environment map (what reflects in the paint)
// and its own key light. In passthrough (MR) the showroom lighting is used without the surroundings.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';

export const SCENE_KINDS = ['showroom', 'outdoor', 'studio'];

// outdoor sun: high afternoon sun from the front-left of the default view
const SUN_ELEVATION = 52 * THREE.MathUtils.DEG2RAD;
const SUN_AZIMUTH = 140 * THREE.MathUtils.DEG2RAD;

function canvasTexture(size, draw, repeat) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = 8;
  return t;
}

function gridTexture() {
  return canvasTexture(512, (g) => {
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
  }, 60); // circle radius 30 m -> 1 m per tile
}

/** Dark-grey asphalt: aggregate speckles on a mottled base. One tile = 2 m. */
function asphaltTexture(radius) {
  return canvasTexture(1024, (g, n) => {
    g.fillStyle = '#56585b';
    g.fillRect(0, 0, n, n);
    // large soft mottling
    for (let i = 0; i < 260; i++) {
      const x = Math.random() * n, y = Math.random() * n, r = 20 + Math.random() * 90;
      const v = Math.random() < 0.5 ? 0 : 255;
      const grd = g.createRadialGradient(x, y, 0, x, y, r);
      grd.addColorStop(0, `rgba(${v},${v},${v},0.035)`);
      grd.addColorStop(1, `rgba(${v},${v},${v},0)`);
      g.fillStyle = grd;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    // aggregate stones
    for (let i = 0; i < 60000; i++) {
      const x = Math.random() * n, y = Math.random() * n, s = 0.6 + Math.random() * 1.8;
      const v = Math.random();
      const c = v < 0.55 ? 30 + v * 40 : 95 + v * 70;
      g.fillStyle = `rgba(${c},${c},${c + 2},${0.35 + Math.random() * 0.5})`;
      g.fillRect(x, y, s, s);
    }
  }, radius); // radius r m -> 2r m across / 2 m per tile = r tiles
}

export class Scenes {
  constructor(app) {
    this.app = app;
    this.kind = 'showroom';
    this.pmrem = new THREE.PMREMGenerator(app.renderer);
    this.envMaps = {};
    this.groups = {};
    this.sunDir = new THREE.Vector3().setFromSphericalCoords(1, Math.PI / 2 - SUN_ELEVATION, SUN_AZIMUTH);
    RectAreaLightUniformsLib.init();

    this.root = new THREE.Group();
    this.root.name = 'environment';
    for (const k of SCENE_KINDS) {
      const g = new THREE.Group();
      g.name = k;
      g.visible = false;
      this.groups[k] = g;
      this.root.add(g);
    }
    this.buildShowroom();
    this.buildOutdoor();
    this.buildStudio();
  }

  floor(material, radius) {
    const m = new THREE.Mesh(new THREE.CircleGeometry(radius, 128), material);
    m.rotation.x = -Math.PI / 2;
    m.receiveShadow = true;
    return m;
  }

  // ------------------------------------------------------------------ 展間
  buildShowroom() {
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
    const floor = this.floor(new THREE.MeshStandardMaterial({ color: '#c3c6ca', roughness: 0.92, metalness: 0, map: gridTexture() }), 30);
    this.groups.showroom.add(sky, floor);
    this.envMaps.showroom = this.pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  }

  // ------------------------------------------------------------------ 戶外
  makeSky(scale) {
    const sky = new Sky();
    sky.scale.setScalar(scale);
    const u = sky.material.uniforms;
    u.turbidity.value = 2.2;
    u.rayleigh.value = 1.1;
    u.mieCoefficient.value = 0.004;
    u.mieDirectionalG.value = 0.82;
    u.sunPosition.value.copy(this.sunDir);
    sky.frustumCulled = false;
    sky.renderOrder = -10;
    return sky;
  }

  buildOutdoor() {
    const R = 120;
    // low envMapIntensity: the sunlit asphalt should read neutral dark grey, not take on the sky's blue
    const asphalt = new THREE.MeshStandardMaterial({ color: '#a3a29f', roughness: 0.95, metalness: 0, map: asphaltTexture(R), envMapIntensity: 0.35 });
    this.groups.outdoor.add(this.makeSky(240), this.floor(asphalt, R));

    // reflections: the same sky above, dark asphalt below
    const envScene = new THREE.Scene();
    envScene.add(this.makeSky(40));
    const ground = new THREE.Mesh(new THREE.CircleGeometry(60, 64), new THREE.MeshBasicMaterial({ color: '#2b2c2e' }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -1.2;
    envScene.add(ground);
    this.envMaps.outdoor = this.pmrem.fromScene(envScene, 0.02, 0.1, 100).texture;
  }

  // ------------------------------------------------------------------ 攝影棚
  buildStudio() {
    const g = this.groups.studio;
    const black = new THREE.Mesh(new THREE.SphereGeometry(60, 32, 16), new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.BackSide, depthWrite: false }));
    black.renderOrder = -10;
    black.frustumCulled = false;
    // floor lit only by the real softbox (the env map would put its reflection in the wrong place)
    const floor = this.floor(new THREE.MeshStandardMaterial({ color: '#1c1c1d', roughness: 0.42, metalness: 0, envMapIntensity: 0 }), 30);

    // overhead flat softbox: a glowing panel you can see, plus the light it casts
    this.softbox = new THREE.Group();
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }));
    panel.rotation.x = Math.PI / 2; // face down
    panel.name = 'softbox-panel';
    const frame = new THREE.Mesh(new THREE.BoxGeometry(1, 0.06, 1), new THREE.MeshStandardMaterial({ color: '#1a1a1a', roughness: 0.6 }));
    frame.position.y = 0.032;
    frame.name = 'softbox-frame';
    this.softboxLight = new THREE.RectAreaLight(0xffffff, 16, 1, 1);
    this.softboxLight.rotation.x = -Math.PI / 2; // emit downward; width = X, height = Z
    this.softbox.add(panel, frame, this.softboxLight);
    this.softboxPanel = panel;
    this.softboxFrame = frame;
    g.add(black, floor, this.softbox);

    // reflections: black room with one bright rectangle overhead (rotated with the bike, see update())
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x000000);
    const lightMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    lightMat.color.setScalar(6);
    const rect = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 2.8), lightMat); // long side along bike length (Z)
    rect.rotation.x = Math.PI / 2;
    rect.position.y = 2.2;
    envScene.add(rect);
    // very faint floor bounce so dark paint still shows its shape
    const bounce = new THREE.Mesh(new THREE.CircleGeometry(6, 32), new THREE.MeshBasicMaterial({ color: '#0c0c0c' }));
    bounce.rotation.x = -Math.PI / 2;
    bounce.position.y = -1.1;
    envScene.add(bounce);
    this.envMaps.studio = this.pmrem.fromScene(envScene, 0.015, 0.1, 50).texture;
  }

  // ------------------------------------------------------------------ switching
  /** visible = false in passthrough: no surroundings, neutral showroom lighting. */
  apply(kind, visible) {
    const app = this.app;
    if (SCENE_KINDS.includes(kind)) this.kind = kind;
    const k = visible ? this.kind : 'showroom';
    for (const [name, g] of Object.entries(this.groups)) g.visible = visible && name === this.kind;
    app.scene.environment = this.envMaps[k];
    app.scene.environmentIntensity = k === 'studio' ? 1.0 : 1.0;
    const sun = app.sun;
    if (k === 'outdoor') {
      sun.color.set('#fff3e2');
      sun.intensity = 2.6;
    } else if (k === 'studio') {
      sun.color.set('#ffffff');
      sun.intensity = 0.55; // mostly here for the contact shadow under the bike
    } else {
      sun.color.set('#ffffff');
      sun.intensity = 1.4;
    }
    this.update();
  }

  /** Follow the bike: sun / shadow direction, softbox above the bike. */
  update() {
    const app = this.app;
    const p = app.bike.position;
    const { L, W, H } = app.dims;
    const k = app.envVisible ? this.kind : 'showroom';
    const yaw = app.bike.rotation.y;
    const sun = app.sun;
    if (k === 'outdoor') {
      sun.position.copy(p).addScaledVector(this.sunDir, 7);
    } else if (k === 'studio') {
      // straight down (a hair toward the front so the shadow is not perfectly symmetric)
      sun.position.set(p.x, p.y + 6, p.z);
    } else {
      sun.position.set(p.x + 1.2, p.y + 4, p.z + 1.8);
    }
    sun.target.position.set(p.x, p.y + H * 0.4, p.z);

    // studio softbox sized to the bike: a little longer and wider than the bike, ~1.1 m above it
    const sl = Math.max(L * 1.25, 1.6), sw = Math.max(W * 1.6, 1.1);
    this.softbox.position.set(p.x, p.y + H + 1.1, p.z);
    this.softbox.rotation.set(0, yaw, 0);
    this.softboxPanel.scale.set(sw, sl, 1);
    this.softboxFrame.scale.set(sw + 0.08, 1, sl + 0.08);
    this.softboxLight.width = sw;
    this.softboxLight.height = sl;
    app.scene.environmentRotation.set(0, k === 'studio' ? yaw : 0, 0);
  }
}
