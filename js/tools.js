// Measure / annotate / seat-point tools. All stored points are in the bike's local space (meters),
// so they follow the bike when it is moved or rotated.
import * as THREE from 'three';
import { Label, setSegment, fmtMM1, uid } from './util.js';

export const TOOL_NAMES = {
  none: '檢視',
  pick: '選材質',
  measure: '量測',
  annotate: '標註',
  seat: '座位點',
};

export const TOOL_HINTS = {
  none: '拖曳旋轉、滾輪縮放、右鍵平移。',
  pick: '點機車任一部位，選取它的材質來換色。',
  measure: '依序點兩個點量距離（可點地面）。Esc 取消。',
  annotate: '點機車放置編號標記，文字可在下方清單輸入。',
  seat: '點座墊表面，設定騎乘視角的位置。',
};

const v3 = (a) => new THREE.Vector3().fromArray(a);

export class Tools {
  constructor(app) {
    this.app = app;
    this.group = new THREE.Group();
    this.group.name = 'tool-visuals';
    app.bike.add(this.group);
    this.pendingA = null;

    this.dotGeo = new THREE.SphereGeometry(0.006, 16, 12);
    this.pinGeo = new THREE.SphereGeometry(0.011, 20, 14);
    this.segGeo = new THREE.CylinderGeometry(0.0022, 0.0022, 1, 8, 1);
    const basic = (color) => new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, toneMapped: false });
    this.mat = {
      measure: basic(0xffc400),
      pin: basic(0xff3b5c),
      seat: basic(0x22d39b),
      preview: basic(0x00d0ff),
    };

    // hover reticle (world space)
    this.reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.007, 0.012, 32),
      new THREE.MeshBasicMaterial({ color: 0x00e0ff, depthTest: false, transparent: true, toneMapped: false, side: THREE.DoubleSide }),
    );
    this.reticle.renderOrder = 998;
    this.reticle.visible = false;
    app.scene.add(this.reticle);

    // live measurement preview (bike-local)
    this.previewSeg = new THREE.Mesh(this.segGeo, this.mat.preview);
    this.previewSeg.renderOrder = 997;
    this.previewLabel = new Label('', { accent: '#00d0ff' });
    this.previewSeg.visible = this.previewLabel.visible = false;
    this.group.add(this.previewSeg, this.previewLabel);
    this.dynamic = new THREE.Group();
    this.group.add(this.dynamic);
  }

  wantsFloor() {
    const t = this.app.tool;
    return t === 'measure' || t === 'annotate';
  }

  toLocal(p) {
    this.app.bike.updateMatrixWorld(true);
    return this.app.bike.worldToLocal(p.clone());
  }

  materialNameOfHit(hit) {
    const m = hit.object.material;
    const mat = Array.isArray(m) ? m[hit.face?.materialIndex ?? 0] : m;
    return mat?.name;
  }

  onHit(hit) {
    const app = this.app;
    if (!hit) return false;
    const d = app.data;
    switch (app.tool) {
      case 'pick': {
        if (!hit.object) return false;
        const name = this.materialNameOfHit(hit);
        if (name) app.cmf.select(name);
        return true;
      }
      case 'measure': {
        const p = this.toLocal(hit.point);
        if (!this.pendingA) {
          this.pendingA = p;
          this.rebuild();
        } else {
          d.measurements.push({ id: uid(), a: this.pendingA.toArray(), b: p.toArray() });
          this.pendingA = null;
          this.commit();
        }
        return true;
      }
      case 'annotate': {
        const n = d.annotations.reduce((mx, a) => Math.max(mx, a.n || 0), 0) + 1;
        d.annotations.push({ id: uid(), n, p: this.toLocal(hit.point).toArray(), note: '', at: new Date().toISOString() });
        this.commit();
        return true;
      }
      case 'seat': {
        if (!hit.object) return false;
        d.seat = this.toLocal(hit.point).toArray();
        this.commit();
        return true;
      }
    }
    return false;
  }

  commit() {
    this.rebuild();
    this.app.save();
  }

  setHover(hit) {
    const r = this.reticle;
    if (!hit || this.app.tool === 'none') {
      r.visible = false;
      this.previewSeg.visible = this.previewLabel.visible = false;
      return;
    }
    r.visible = true;
    r.position.copy(hit.point);
    const n = new THREE.Vector3(0, 1, 0);
    if (hit.face && hit.object) n.copy(hit.face.normal).transformDirection(hit.object.matrixWorld);
    r.lookAt(hit.point.clone().add(n));
    const dist = this.app.camera.getWorldPosition(new THREE.Vector3()).distanceTo(hit.point);
    r.scale.setScalar(THREE.MathUtils.clamp(dist / 1.2, 0.4, 3));

    if (this.app.tool === 'measure' && this.pendingA) {
      const b = this.toLocal(hit.point);
      setSegment(this.previewSeg, this.pendingA, b);
      this.previewLabel.position.copy(this.pendingA).lerp(b, 0.5).add(new THREE.Vector3(0, 0.015, 0));
      this.previewLabel.setText(`${fmtMM1(this.pendingA.distanceTo(b))} mm`);
      this.previewSeg.visible = this.previewLabel.visible = true;
    } else {
      this.previewSeg.visible = this.previewLabel.visible = false;
    }
  }

  cancel() {
    if (this.pendingA) {
      this.pendingA = null;
      this.rebuild();
      return true;
    }
    return false;
  }

  /** A button / Esc: cancel pending point, else delete the newest item of the current tool. */
  undo() {
    if (this.cancel()) return;
    const d = this.app.data;
    if (this.app.tool === 'annotate' && d.annotations.length) d.annotations.pop();
    else if (this.app.tool === 'measure' && d.measurements.length) d.measurements.pop();
    else return;
    this.commit();
  }

  deleteMeasurement(id) {
    const d = this.app.data;
    d.measurements = d.measurements.filter((m) => m.id !== id);
    this.commit();
  }

  deleteAnnotation(id) {
    const d = this.app.data;
    d.annotations = d.annotations.filter((a) => a.id !== id);
    this.commit();
  }

  setNote(id, note) {
    const a = this.app.data.annotations.find((x) => x.id === id);
    if (!a) return;
    a.note = note;
    this.rebuild();
    this.app.save(false);
  }

  clear(kind) {
    this.app.data[kind] = [];
    this.pendingA = null;
    this.commit();
  }

  rebuild() {
    for (const c of [...this.dynamic.children]) {
      this.dynamic.remove(c);
      if (c instanceof Label) c.dispose();
    }
    const d = this.app.data;
    const add = (o) => {
      o.renderOrder = o.renderOrder || 996;
      this.dynamic.add(o);
      return o;
    };
    const dot = (p, mat, geo = this.dotGeo) => {
      const m = add(new THREE.Mesh(geo, mat));
      m.position.copy(p);
      return m;
    };

    d.measurements.forEach((m, i) => {
      const a = v3(m.a), b = v3(m.b);
      dot(a, this.mat.measure);
      dot(b, this.mat.measure);
      setSegment(add(new THREE.Mesh(this.segGeo, this.mat.measure)), a, b);
      const l = add(new Label(`M${i + 1}  ${fmtMM1(a.distanceTo(b))} mm`, { accent: '#ffc400' }));
      l.position.copy(a).lerp(b, 0.5).add(new THREE.Vector3(0, 0.015, 0));
    });

    for (const an of d.annotations) {
      const p = v3(an.p);
      dot(p, this.mat.pin, this.pinGeo);
      const l = add(new Label(an.note ? `#${an.n}  ${an.note}` : `#${an.n}`, { accent: '#ff3b5c' }));
      l.position.copy(p).add(new THREE.Vector3(0, 0.03, 0));
    }

    if (this.pendingA) dot(this.pendingA, this.mat.preview);

    if (this.app.tool === 'seat' || (!this.app.renderer.xr.isPresenting && d.seat)) {
      const s = this.app.seatLocal();
      dot(s, this.mat.seat, this.pinGeo);
      const l = add(new Label(d.seat ? '座位點' : '座位點（預估）', { accent: '#22d39b' }));
      l.position.copy(s).add(new THREE.Vector3(0, 0.03, 0));
    }
    this.app.emit('tools-changed');
  }
}
