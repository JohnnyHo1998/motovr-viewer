// Canvas-drawn menu panel shown inside the headset, clicked with the controller ray.
import * as THREE from 'three';
import { FONT } from './util.js';

export class VRPanel {
  constructor({ px = [1024, 1240], width = 0.46 } = {}) {
    this.W = px[0];
    this.H = px[1];
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.W;
    this.canvas.height = this.H;
    this.ctx = this.canvas.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 8;
    const geo = new THREE.PlaneGeometry(width, (width * this.H) / this.W);
    const mat = new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthTest: false, toneMapped: false });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.renderOrder = 1000;
    this.mesh.visible = false;
    this.mesh.name = 'vr-panel';
    this.buttons = [];
    this.hoverKey = '';
    this.hovers = new Set();
    this.build = () => {};
  }

  redraw() {
    const c = this.ctx;
    c.clearRect(0, 0, this.W, this.H);
    c.fillStyle = 'rgba(20,22,27,0.95)';
    c.beginPath();
    c.roundRect(0, 0, this.W, this.H, 36);
    c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.12)';
    c.lineWidth = 3;
    c.stroke();
    this.buttons = [];
    this.build(this);
    this.tex.needsUpdate = true;
  }

  text(str, x, y, { size = 32, color = '#e6e8eb', weight = 'normal', align = 'left', maxWidth } = {}) {
    const c = this.ctx;
    c.font = `${weight} ${size}px ${FONT}`;
    c.fillStyle = color;
    c.textAlign = align;
    c.textBaseline = 'alphabetic';
    c.fillText(str, x, y, maxWidth);
  }

  button(id, label, x, y, w, h, onClick, { active = false, swatch = null, disabled = false, danger = false, size = 32 } = {}) {
    const c = this.ctx;
    const hover = !disabled && this.hovers.has(id);
    c.beginPath();
    c.roundRect(x, y, w, h, 14);
    if (swatch) {
      c.fillStyle = swatch;
      c.fill();
      c.lineWidth = active ? 8 : hover ? 6 : 2;
      c.strokeStyle = active ? '#ffffff' : hover ? '#9cc2ff' : 'rgba(255,255,255,0.25)';
      c.stroke();
    } else {
      c.fillStyle = disabled ? '#24272d' : active ? '#2f6fe0' : hover ? '#434a58' : danger ? '#3a2427' : '#2d3139';
      c.fill();
      if (hover) {
        c.lineWidth = 3;
        c.strokeStyle = '#9cc2ff';
        c.stroke();
      }
    }
    if (label) {
      c.font = `600 ${size}px ${FONT}`;
      c.fillStyle = disabled ? '#5d636d' : danger ? '#ffb4ad' : '#f2f4f7';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(label, x + w / 2, y + h / 2 + 1, w - 16);
    }
    this.buttons.push({ id, x, y, w, h, onClick, disabled });
  }

  /** uv from a raycast hit on the panel plane -> button or null */
  hit(uv) {
    if (!uv) return null;
    const x = uv.x * this.W;
    const y = (1 - uv.y) * this.H;
    return this.buttons.find((b) => !b.disabled && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || null;
  }

  setHovers(set) {
    const key = [...set].sort().join('|');
    if (key === this.hoverKey) return;
    this.hoverKey = key;
    this.hovers = set;
    if (this.mesh.visible) this.redraw();
  }

  click(btn) {
    if (btn && btn.onClick) btn.onClick();
    this.redraw();
  }
}
