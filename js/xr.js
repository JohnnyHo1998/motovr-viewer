// WebXR session, Quest Touch controllers, locomotion, grabbing the bike, riding view and the in-headset menu.
import * as THREE from 'three';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';
import { VRPanel } from './vrpanel.js';
import { PALETTE, FINISHES } from './cmf.js';
import { TOOL_NAMES } from './tools.js';
import { Label, UP, fmtMM, fmtMM1, wrapAngle } from './util.js';

const TOOL_CYCLE = ['none', 'measure', 'annotate', 'pick'];
export const SCENE_NAMES = { showroom: '展間', outdoor: '戶外', studio: '攝影棚' };

function yawOf(matrixWorld) {
  // yaw from the controller's right (+X) axis: robust even when the controller points down
  const r = new THREE.Vector3(1, 0, 0).transformDirection(matrixWorld);
  return Math.atan2(-r.z, r.x);
}

export class XRManager {
  constructor(app) {
    this.app = app;
    this.mode = null;
    this.page = 'view';
    this.riding = false;
    this.savedPlayer = null;
    this.grab = null;
    this.confirm = null;
    this.message = null;
    this.prevButtons = {};
    this.snapReady = true;
    this.placePanelFrames = 0;
    this.stickArmed = {};
    this.sessionStart = 0;
    this.rideBaseY = 0;
    this.panelGrab = null;
    this.raycaster = new THREE.Raycaster();
    this.raycaster.firstHitOnly = true;

    this.panel = new VRPanel();
    this.panel.build = (p) => this.buildPanel(p);
    app.scene.add(this.panel.mesh);

    const r = app.renderer;
    const factory = new XRControllerModelFactory();
    this.controllers = [];
    for (let i = 0; i < 2; i++) {
      const c = r.xr.getController(i);
      c.userData = { index: i, source: null, hand: null, onPanel: false, panelBtn: null };
      c.addEventListener('connected', (e) => {
        c.userData.source = e.data;
        c.userData.hand = e.data.handedness;
        c.visible = e.data.targetRayMode === 'tracked-pointer';
      });
      c.addEventListener('disconnected', () => {
        c.userData.source = null;
        if (this.grab && this.grab.c === c) this.endGrab();
        if (this.panelGrab && this.panelGrab.c === c) this.panelGrab = null;
      });
      c.addEventListener('selectstart', () => this.onSelect(c));
      c.addEventListener('squeezestart', () => (c.userData.onPanel ? this.startPanelGrab(c) : this.startGrab(c)));
      c.addEventListener('squeezeend', () => {
        if (this.grab && this.grab.c === c) this.endGrab();
        if (this.panelGrab && this.panelGrab.c === c) this.panelGrab = null;
      });

      const rayGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]);
      const ray = new THREE.Line(rayGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55 }));
      ray.scale.z = 3;
      c.add(ray);
      c.userData.ray = ray;

      const tag = new Label('', { lineHeight: 0.016, accent: '#2f6fe0' });
      tag.position.set(0, 0.03, -0.04);
      tag.visible = false;
      c.add(tag);
      c.userData.tag = tag;

      app.player.add(c);
      const grip = r.xr.getControllerGrip(i);
      grip.add(factory.createControllerModel(grip));
      app.player.add(grip);
      this.controllers.push(c);
    }

    r.xr.addEventListener('sessionstart', () => this.onSessionStart());
    r.xr.addEventListener('sessionend', () => this.onSessionEnd());

    const refresh = () => {
      if (this.panel.mesh.visible) this.panel.redraw();
    };
    for (const ev of ['data-changed', 'cmf-changed', 'selection-changed', 'tool-changed', 'tools-changed', 'model-loaded']) app.on(ev, refresh);
  }

  get presenting() {
    return this.app.renderer.xr.isPresenting;
  }

  async enter(mode) {
    if (!navigator.xr) throw new Error('此瀏覽器不支援 WebXR');
    const session = await navigator.xr.requestSession(mode, {
      requiredFeatures: ['local-floor'],
      optionalFeatures: ['bounded-floor'],
    });
    this.mode = mode;
    await this.app.renderer.xr.setSession(session);
  }

  exit() {
    this.app.renderer.xr.getSession()?.end();
  }

  onSessionStart() {
    const app = this.app;
    const cam = app.camera;
    this.saved = { pos: cam.position.clone(), quat: cam.quaternion.clone(), target: app.orbit.target.clone() };
    app.orbit.enabled = false;
    app.player.position.set(0, 0, 0);
    app.player.rotation.set(0, 0, 0);
    this.riding = false;
    this.page = 'view';
    this.sessionStart = performance.now();
    this.stickArmed = {};
    this.prevButtons = {};
    this.panelGrab = null;
    app.setEnvVisible(true);
    this.placePanelFrames = 30; // open the menu in front of the user once the head pose is known
    app.emit('xr-changed', true);
  }

  onSessionEnd() {
    const app = this.app;
    const cam = app.camera;
    this.endGrab();
    app.player.position.set(0, 0, 0);
    app.player.rotation.set(0, 0, 0);
    cam.position.copy(this.saved.pos);
    cam.quaternion.copy(this.saved.quat);
    cam.fov = 50;
    cam.zoom = 1;
    cam.updateProjectionMatrix();
    setTimeout(() => app.resizeViewport(), 0);
    app.orbit.target.copy(this.saved.target);
    app.orbit.enabled = true;
    app.orbit.update();
    this.panel.mesh.visible = false;
    this.riding = false;
    this.mode = null;
    app.setEnvVisible(true);
    app.tools.setHover(null);
    app.emit('xr-changed', false);
  }

  // ---------------------------------------------------------------- per frame
  update(dt) {
    const app = this.app;
    app.player.updateMatrixWorld(true);

    if (this.placePanelFrames > 0 && --this.placePanelFrames === 0) this.placePanel();

    this.handleGamepads(dt);
    this.updateGrab();
    this.updatePanelGrab();

    const hovers = new Set();
    let toolHover = null;
    const active = this.activeController();
    for (const c of this.controllers) {
      const u = c.userData;
      u.panelBtn = null;
      u.onPanel = false;
      u.tag.visible = false;
      if (!u.source) continue;
      this.setRay(c);
      let len = 3;
      if (this.panel.mesh.visible) {
        const hit = this.raycaster.intersectObject(this.panel.mesh, false)[0];
        if (hit) {
          len = hit.distance;
          u.onPanel = true;
          const b = this.panel.hit(hit.uv);
          if (b) {
            u.panelBtn = b;
            hovers.add(b.id);
          }
        }
      }
      if (!u.onPanel && c === active && app.tool !== 'none') {
        const h = app.raycast(this.raycaster, app.tools.wantsFloor());
        if (h) len = h.distance;
        toolHover = h;
        u.tag.setText(TOOL_NAMES[app.tool]);
        u.tag.visible = true;
      }
      u.ray.scale.z = len;
    }
    app.tools.setHover(toolHover);
    this.panel.setHovers(hovers);
  }

  setRay(c) {
    c.updateMatrixWorld(true);
    const m = new THREE.Matrix4().extractRotation(c.matrixWorld);
    this.raycaster.ray.origin.setFromMatrixPosition(c.matrixWorld);
    this.raycaster.ray.direction.set(0, 0, -1).applyMatrix4(m).normalize();
  }

  activeController() {
    const live = this.controllers.filter((c) => c.userData.source);
    if (this.lastActive && this.lastActive.userData.source) return this.lastActive;
    return live.find((c) => c.userData.hand === 'right') || live[0] || null;
  }

  pulse(c, intensity = 0.35, ms = 35) {
    const h = c.userData.source?.gamepad?.hapticActuators?.[0];
    if (h && h.pulse) h.pulse(intensity, ms).catch?.(() => {});
  }

  onSelect(c) {
    const app = this.app;
    if (c.userData.onPanel) {
      if (c.userData.panelBtn) {
        this.panel.click(c.userData.panelBtn);
        this.pulse(c, 0.25, 20);
      }
      return;
    }
    this.lastActive = c;
    if (app.tool === 'none') return;
    this.setRay(c);
    const hit = app.raycast(this.raycaster, app.tools.wantsFloor());
    if (hit && app.tools.onHit(hit)) this.pulse(c);
  }

  // ---------------------------------------------------------------- input
  handleGamepads(dt) {
    const app = this.app;
    const session = app.renderer.xr.getSession();
    if (!session) return;
    for (const src of session.inputSources) {
      const gp = src.gamepad;
      if (!gp) continue;
      const hand = src.handedness;
      const ax = gp.axes.length >= 4 ? gp.axes[2] : gp.axes[0] || 0;
      const ay = gp.axes.length >= 4 ? gp.axes[3] : gp.axes[1] || 0;
      const prev = this.prevButtons[hand] || [];
      const pressed = (i) => !!(gp.buttons[i] && gp.buttons[i].pressed);
      const edge = (i) => pressed(i) && !prev[i];
      // Ignore a stick until it has been seen centred once since the session started:
      // a stick that is held, drifting or reporting a stale value at entry must not move the user.
      const mag = Math.hypot(ax, ay);
      if (!this.stickArmed[hand]) {
        if (mag < 0.12 && performance.now() - this.sessionStart > 400) this.stickArmed[hand] = true;
      }
      const armed = this.stickArmed[hand];

      if (hand === 'left') {
        if (armed && mag > 0.25) this.move(ax, ay, dt);
        if (edge(4)) this.togglePanel();
        if (edge(5)) this.toggleRide();
      } else if (hand === 'right') {
        if (armed && this.snapReady && Math.abs(ax) > 0.7) {
          this.snapTurn(-Math.sign(ax) * (Math.PI / 6));
          this.snapReady = false;
        }
        if (Math.abs(ax) < 0.3) this.snapReady = true;
        // up/down only fine-tunes the eye height while riding, within ±40 cm
        if (armed && this.riding && Math.abs(ay) > 0.35 && Math.abs(ax) < 0.5) {
          const y = app.player.position.y - ay * 0.3 * dt;
          app.player.position.y = THREE.MathUtils.clamp(y, this.rideBaseY - 0.4, this.rideBaseY + 0.4);
        }
        if (edge(4)) app.tools.undo();
        if (edge(5)) this.cycleTool();
      }
      this.prevButtons[hand] = gp.buttons.map((b) => b.pressed);
    }
    // standing: the floor is always at the user's real floor
    if (!this.riding) app.player.position.y = 0;
  }

  move(ax, ay, dt) {
    const app = this.app;
    const fwd = app.camera.getWorldDirection(new THREE.Vector3());
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) return;
    fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, UP);
    const speed = 1.4 * dt;
    app.player.position.addScaledVector(fwd, -ay * speed).addScaledVector(right, ax * speed);
  }

  snapTurn(angle) {
    const app = this.app;
    const head = app.camera.getWorldPosition(new THREE.Vector3());
    const p = app.player.position;
    p.sub(head).applyAxisAngle(UP, angle).add(head);
    app.player.rotation.y += angle;
  }

  cycleTool() {
    const app = this.app;
    const i = TOOL_CYCLE.indexOf(app.tool);
    app.setTool(TOOL_CYCLE[(i + 1) % TOOL_CYCLE.length]);
  }

  // ---------------------------------------------------------------- grab bike
  startGrab(c) {
    if (this.grab) return;
    const app = this.app;
    c.updateMatrixWorld(true);
    this.grab = {
      c,
      startPos: new THREE.Vector3().setFromMatrixPosition(c.matrixWorld),
      startYaw: yawOf(c.matrixWorld),
      bikePos: app.bike.position.clone(),
      bikeYaw: app.bike.rotation.y,
    };
    this.pulse(c, 0.5, 40);
  }

  updateGrab() {
    const g = this.grab;
    if (!g) return;
    const app = this.app;
    g.c.updateMatrixWorld(true);
    const cp = new THREE.Vector3().setFromMatrixPosition(g.c.matrixWorld);
    const dy = wrapAngle(yawOf(g.c.matrixWorld) - g.startYaw);
    const off = g.bikePos.clone().sub(g.startPos).applyAxisAngle(UP, dy);
    const np = cp.add(off);
    app.bike.position.set(np.x, g.bikePos.y, np.z);
    app.bike.rotation.y = g.bikeYaw + dy;
    app.updateLight();
  }

  endGrab() {
    this.grab = null;
  }

  // ---------------------------------------------------------------- grab menu panel
  /** Point at the menu and hold Grip: the menu follows the controller and keeps facing the user. */
  startPanelGrab(c) {
    if (this.panelGrab || !this.panel.mesh.visible) return;
    c.updateMatrixWorld(true);
    this.panelGrab = { c, local: c.worldToLocal(this.panel.mesh.position.clone()) };
    this.pulse(c, 0.4, 30);
  }

  updatePanelGrab() {
    const g = this.panelGrab;
    if (!g) return;
    g.c.updateMatrixWorld(true);
    const p = g.c.localToWorld(g.local.clone());
    this.panel.mesh.position.copy(p);
    const head = this.app.camera.getWorldPosition(new THREE.Vector3());
    this.panel.mesh.lookAt(head);
  }

  // ---------------------------------------------------------------- views
  standView() {
    const app = this.app;
    if (this.riding && this.savedPlayer) {
      app.player.position.copy(this.savedPlayer.pos);
      app.player.rotation.y = this.savedPlayer.rotY;
    } else {
      app.player.position.set(0, 0, 0);
      app.player.rotation.set(0, 0, 0);
    }
    this.riding = false;
    if (this.panel.mesh.visible) this.placePanel();
  }

  toggleRide() {
    if (this.riding) {
      this.standView();
      return;
    }
    const app = this.app;
    this.savedPlayer = { pos: app.player.position.clone(), rotY: app.player.rotation.y };
    this.riding = true;
    this.applyRide();
    if (this.panel.mesh.visible) this.placePanel();
    app.emit('tools-changed');
  }

  /** Put the user's eyes above the seat point, facing the bike's forward (+Z) direction. */
  applyRide() {
    const app = this.app;
    app.bike.updateMatrixWorld(true);
    const seatW = app.bike.localToWorld(app.seatLocal());
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(app.bike.quaternion);
    fwd.y = 0;
    fwd.normalize();
    const desired = seatW.addScaledVector(fwd, 0.04);
    desired.y += app.data.eyeAboveSeat;
    const camLocal = app.camera.position.clone();
    const look = new THREE.Vector3(0, 0, -1).applyQuaternion(app.camera.quaternion);
    const theta = Math.atan2(fwd.x, fwd.z) - Math.atan2(look.x, look.z);
    app.player.rotation.set(0, theta, 0);
    app.player.position.copy(desired).sub(camLocal.applyAxisAngle(UP, theta));
    this.rideBaseY = app.player.position.y;
  }

  // ---------------------------------------------------------------- panel
  togglePanel() {
    if (this.panel.mesh.visible) this.panel.mesh.visible = false;
    else this.placePanel();
  }

  placePanel() {
    const cam = this.app.camera;
    const head = cam.getWorldPosition(new THREE.Vector3());
    const dir = cam.getWorldDirection(new THREE.Vector3());
    dir.y = 0;
    if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
    dir.normalize();
    const p = head.clone().addScaledVector(dir, 0.62);
    p.y -= 0.2;
    this.panel.mesh.position.copy(p);
    this.panel.mesh.lookAt(head);
    this.panel.mesh.visible = true;
    this.panel.redraw();
  }

  say(text) {
    this.message = { text, until: performance.now() + 2500 };
    setTimeout(() => this.panel.mesh.visible && this.panel.redraw(), 2600);
  }

  confirmed(id, fn) {
    return () => {
      const now = performance.now();
      if (this.confirm && this.confirm.id === id && now < this.confirm.until) {
        this.confirm = null;
        fn();
      } else {
        this.confirm = { id, until: now + 3000 };
        setTimeout(() => this.panel.mesh.visible && this.panel.redraw(), 3100);
      }
    };
  }

  confirmLabel(id, label) {
    return this.confirm && this.confirm.id === id && performance.now() < this.confirm.until ? '再按一次確認' : label;
  }

  buildPanel(p) {
    const app = this.app;
    const d = app.data;
    const muted = '#8e96a1';
    p.text('機車 1:1 檢視', 40, 72, { size: 46, weight: 'bold' });
    p.text(app.modelLabel || '（未載入模型）', 40, 120, { size: 28, color: muted, maxWidth: 944 });
    const { L, W, H } = app.dims;
    p.text(`長 ${fmtMM(L)} × 寬 ${fmtMM(W)} × 高 ${fmtMM(H)} mm　比例 1:1`, 40, 162, { size: 28, color: muted });

    const tabs = [['view', '檢視'], ['cmf', 'CMF 配色'], ['tools', '量測 / 標註']];
    tabs.forEach(([id, label], i) => p.button('tab-' + id, label, 40 + i * 322, 190, 300, 76, () => (this.page = id), { active: this.page === id }));

    if (this.page === 'view') this.buildViewPage(p, d);
    else if (this.page === 'cmf') this.buildCmfPage(p, d);
    else this.buildToolsPage(p, d);

    if (this.message && performance.now() < this.message.until) {
      p.ctx.fillStyle = 'rgba(212,71,63,0.95)';
      p.ctx.beginPath();
      p.ctx.roundRect(40, this.H_MSG || 1150, 944, 64, 14);
      p.ctx.fill();
      p.text(this.message.text, 512, (this.H_MSG || 1150) + 43, { size: 30, align: 'center', weight: '600' });
    }
  }

  buildViewPage(p, d) {
    const app = this.app;
    const muted = '#8e96a1';
    p.text('視角', 40, 318, { size: 28, color: muted });
    p.button('stand', '站立視角', 40, 332, 462, 76, () => this.standView(), { active: !this.riding });
    p.button('ride', '騎乘視角（Y）', 522, 332, 462, 76, () => this.toggleRide(), { active: this.riding });

    p.text(`騎乘時眼睛高於座墊：${fmtMM(d.eyeAboveSeat)} mm（坐在椅子上效果最好）`, 40, 452, { size: 28, color: muted, maxWidth: 944 });
    const eye = (delta) => () => {
      d.eyeAboveSeat = Math.round((d.eyeAboveSeat + delta) * 100) / 100;
      app.save();
      if (this.riding) this.applyRide();
    };
    p.button('eye-', '降低 2 cm', 40, 466, 462, 70, eye(-0.02));
    p.button('eye+', '升高 2 cm', 522, 466, 462, 70, eye(0.02));

    p.text(`機車位置（離地 ${fmtMM(app.bike.position.y)} mm）　Grip 抓住機車可移動／旋轉`, 40, 580, { size: 28, color: muted, maxWidth: 944 });
    const lift = (delta) => () => {
      app.bike.position.y = Math.round((app.bike.position.y + delta) * 1000) / 1000;
      app.updateLight();
    };
    p.button('down', '下降 1 cm', 40, 594, 300, 70, lift(-0.01));
    p.button('up', '上升 1 cm', 362, 594, 300, 70, lift(0.01));
    p.button('reset-bike', '重設位置', 684, 594, 300, 70, () => {
      app.resetBikePlacement();
      this.standView();
    });

    const isAR = this.mode === 'immersive-ar';
    p.text(isAR && !app.envVisible ? '場景（目前為透視，按場景按鈕可切回虛擬環境）' : '場景', 40, 708, { size: 28, color: muted });
    Object.entries(SCENE_NAMES).forEach(([k, label], i) => {
      p.button('scene-' + k, label, 40 + i * 322, 722, 300, 70, () => {
        app.setSceneKind(k);
        if (!app.envVisible) app.setEnvVisible(true);
      }, { active: app.envVisible && app.sceneKind === k });
    });

    p.text(`曝光 ${d.exposure.toFixed(2)}`, 40, 836, { size: 28, color: muted });
    p.button('env', isAR ? (app.envVisible ? '切換到透視（真實空間）' : '透視中') : '透視需用「進入 MR」', 40, 850, 462, 70,
      () => app.setEnvVisible(!app.envVisible), { disabled: !isAR, active: isAR && !app.envVisible, size: 28 });
    p.button('exp-', '曝光 −', 522, 850, 220, 70, () => app.setExposure(Math.max(0.3, d.exposure - 0.1)));
    p.button('exp+', '曝光 ＋', 764, 850, 220, 70, () => app.setExposure(Math.min(2.5, d.exposure + 0.1)));

    const hints = [
      'X 選單　Y 騎乘視角　Grip 抓住機車或此選單可移動',
      '左搖桿 走動　右搖桿 轉向（騎乘時上下＝微調高度）',
      '扳機 使用工具　A 取消／刪除上一筆　B 切換工具',
    ];
    hints.forEach((h, i) => p.text(h, 40, 976 + i * 42, { size: 27, color: '#b6bcc5' }));
    this.H_MSG = 1060;
    p.button('exit', '離開頭盔', 40, 1146, 944, 70, () => this.exit(), { danger: true });
  }

  buildCmfPage(p, d) {
    const app = this.app;
    const cmf = app.cmf;
    p.button('pick', app.tool === 'pick' ? '選材質中：用扳機點機車部位' : '選材質（點這裡後用扳機點機車）', 40, 300, 944, 80,
      () => app.setTool(app.tool === 'pick' ? 'none' : 'pick'), { active: app.tool === 'pick' });
    const sel = cmf.selected;
    p.text(sel ? `材質：${sel}` : '材質：尚未選擇', 40, 438, { size: 34, weight: '600', maxWidth: 944, color: sel ? '#ffffff' : '#8e96a1' });

    const need = (fn) => () => (sel ? fn() : this.say('請先選取材質'));
    const eff = sel ? cmf.effective(sel) : null;
    PALETTE.forEach(([name, hex], i) => {
      const col = i % 5, row = Math.floor(i / 5);
      p.button('sw-' + i, '', 40 + col * 192, 466 + row * 80, 176, 68, need(() => cmf.set(sel, { color: hex })), {
        swatch: hex,
        active: !!eff && eff.color && eff.color.toLowerCase() === hex,
      });
    });
    Object.entries(FINISHES).forEach(([key, f], i) => {
      const on = !!eff && Math.abs((eff.metalness ?? -1) - f.metalness) < 0.01 && Math.abs((eff.roughness ?? -1) - f.roughness) < 0.01;
      p.button('fin-' + key, f.label, 40 + i * 192, 794, 176, 70, need(() => cmf.setFinish(sel, key)), { active: on });
    });

    p.text('配色方案', 40, 918, { size: 30, color: '#8e96a1' });
    const items = [{ name: '原始', fn: () => cmf.resetAll(), active: !d.activePreset && !Object.keys(d.cmf).length }]
      .concat(d.presets.slice(0, 8).map((ps) => ({ name: ps.name, fn: () => cmf.applyPreset(ps.name), active: d.activePreset === ps.name })));
    items.forEach((it, i) => {
      const col = i % 3, row = Math.floor(i / 3);
      p.button('ps-' + i, it.name, 40 + col * 322, 936 + row * 82, 300, 70, it.fn, { active: it.active, size: 28 });
    });
    this.H_MSG = 380;
  }

  buildToolsPage(p, d) {
    const app = this.app;
    p.text('工具（B 鍵也可切換）', 40, 330, { size: 30, color: '#8e96a1' });
    const tools = [['measure', '量測'], ['annotate', '標註'], ['seat', '座位點'], ['none', '關閉工具']];
    tools.forEach(([t, label], i) => p.button('tool-' + t, label, 40 + i * 241, 348, 221, 80, () => app.setTool(t), { active: app.tool === t }));
    const hint = {
      none: '選一個工具後，用扳機點機車或地面。',
      measure: '量測：扳機依序點兩點；A 鍵取消第一點或刪除上一筆。',
      annotate: '標註：扳機放置編號標記；文字請在電腦端輸入。',
      seat: '座位點：用扳機點座墊表面，騎乘視角會以此為準。',
      pick: '選材質：到「CMF 配色」頁換顏色。',
    }[app.tool];
    p.text(hint, 40, 476, { size: 28, color: '#b6bcc5', maxWidth: 944 });

    p.text(`量測結果（${d.measurements.length}）`, 40, 552, { size: 30, color: '#8e96a1' });
    const list = d.measurements.slice(-6);
    const off = d.measurements.length - list.length;
    list.forEach((m, i) => {
      const a = new THREE.Vector3().fromArray(m.a), b = new THREE.Vector3().fromArray(m.b);
      p.text(`M${off + i + 1}　${fmtMM1(a.distanceTo(b))} mm`, 60, 600 + i * 46, { size: 32 });
    });
    p.button('m-undo', '刪除最後量測', 40, 884, 462, 76, () => {
      d.measurements.pop();
      app.tools.commit();
    }, { disabled: !d.measurements.length });
    p.button('m-clear', this.confirmLabel('m-clear', '清除全部量測'), 522, 884, 462, 76, this.confirmed('m-clear', () => app.tools.clear('measurements')),
      { disabled: !d.measurements.length, danger: true });

    p.text(`標註（${d.annotations.length}）`, 40, 1012, { size: 30, color: '#8e96a1' });
    p.button('a-undo', '刪除最後標註', 40, 1030, 462, 76, () => {
      d.annotations.pop();
      app.tools.commit();
    }, { disabled: !d.annotations.length });
    p.button('a-clear', this.confirmLabel('a-clear', '清除全部標註'), 522, 1030, 462, 76, this.confirmed('a-clear', () => app.tools.clear('annotations')),
      { disabled: !d.annotations.length, danger: true });
    this.H_MSG = 1140;
  }
}
