import * as THREE from 'three';

export const FONT = '"Noto Sans TC","Noto Sans CJK TC","Microsoft JhengHei","PingFang TC",sans-serif';
export const UP = new THREE.Vector3(0, 1, 0);
export const DEG = Math.PI / 180;

/** meters -> "1,234" (mm) */
export const fmtMM = (m) => Math.round(m * 1000).toLocaleString('en-US');
/** meters -> "1234.5" (mm, 1 decimal) */
export const fmtMM1 = (m) => (m * 1000).toFixed(1);

export const uid = () => Math.random().toString(36).slice(2, 10);

export function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Text sprite that keeps a constant world height per line (meters). Anchored at bottom-center. */
export class Label extends THREE.Sprite {
  constructor(text = '', { lineHeight = 0.032, bg = 'rgba(16,18,22,0.86)', fg = '#ffffff', accent = null } = {}) {
    super(new THREE.SpriteMaterial({ depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
    this.opts = { lineHeight, bg, fg, accent };
    this.renderOrder = 999;
    this.center.set(0.5, 0);
    this._text = null;
    this.setText(text);
  }

  setText(text) {
    text = String(text);
    if (text === this._text) return;
    this._text = text;
    const { bg, fg, accent, lineHeight } = this.opts;
    const lines = text.split('\n');
    const fs = 44, lh = 58, pad = 16, bar = accent ? 10 : 0;
    const canvas = document.createElement('canvas');
    let ctx = canvas.getContext('2d');
    ctx.font = `600 ${fs}px ${FONT}`;
    const tw = Math.max(...lines.map((l) => ctx.measureText(l).width));
    canvas.width = Math.ceil(tw + pad * 2 + bar);
    canvas.height = lines.length * lh + pad;
    ctx = canvas.getContext('2d');
    ctx.font = `600 ${fs}px ${FONT}`;
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(0, 0, canvas.width, canvas.height, 14);
    ctx.fill();
    if (accent) {
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.roundRect(0, 0, bar + 4, canvas.height, [14, 0, 0, 14]);
      ctx.fill();
    }
    ctx.fillStyle = fg;
    ctx.textBaseline = 'middle';
    lines.forEach((l, i) => ctx.fillText(l, pad + bar, pad / 2 + lh * (i + 0.5)));

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    if (this.material.map) this.material.map.dispose();
    this.material.map = tex;
    this.material.needsUpdate = true;
    const h = lineHeight * (canvas.height / lh);
    this.scale.set(h * (canvas.width / canvas.height), h, 1);
  }

  dispose() {
    if (this.material.map) this.material.map.dispose();
    this.material.dispose();
  }
}

/** Orient + scale a unit-height Y cylinder to span a -> b (both in the mesh's parent space). */
export function setSegment(mesh, a, b) {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  mesh.position.copy(a).addScaledVector(d, 0.5);
  if (len > 1e-6) mesh.quaternion.setFromUnitVectors(UP, d.multiplyScalar(1 / len));
  mesh.scale.set(1, Math.max(len, 1e-6), 1);
}

export function disposeTree(obj) {
  obj.traverse((o) => {
    if (o.geometry) {
      o.geometry.disposeBoundsTree?.();
      o.geometry.dispose();
    }
    if (o.isLabel || o instanceof Label) { o.dispose(); return; }
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) {
      for (const k in m) if (m[k] && m[k].isTexture) m[k].dispose();
      m.dispose();
    }
  });
}
