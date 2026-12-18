import * as THREE from 'three';

export const PALETTE = [
  ['亮白', '#f5f5f2'], ['珍珠白', '#e9e5dc'], ['銀', '#b8bbbf'], ['水泥灰', '#8b8e91'], ['鐵灰', '#4a4d51'],
  ['亮黑', '#101113'], ['香檳金', '#c8b289'], ['古銅', '#7a5a3a'], ['奶茶', '#cbb59c'], ['卡其', '#a39370'],
  ['賽車紅', '#c4161c'], ['酒紅', '#6b1420'], ['亮橘', '#ef641e'], ['黃', '#f2c200'], ['萊姆綠', '#86c440'],
  ['軍綠', '#4b5a3a'], ['薄荷綠', '#9fd8c3'], ['天空藍', '#6fb3e0'], ['寶藍', '#1d4fa3'], ['深藍', '#16233f'],
];

export const FINISHES = {
  gloss: { label: '亮面', metalness: 0, roughness: 0.15, clearcoat: 1 },
  matte: { label: '消光', metalness: 0, roughness: 0.68, clearcoat: 0 },
  metallic: { label: '金屬漆', metalness: 0.55, roughness: 0.32, clearcoat: 1 },
  satin: { label: '霧金屬', metalness: 0.85, roughness: 0.5, clearcoat: 0 },
  chrome: { label: '電鍍', metalness: 1, roughness: 0.06, clearcoat: 0 },
};

const FLASH = new THREE.Color(0.2, 0.45, 1.0);

function snapshot(m) {
  return {
    color: m.color ? '#' + m.color.getHexString() : null,
    metalness: 'metalness' in m ? m.metalness : null,
    roughness: 'roughness' in m ? m.roughness : null,
    clearcoat: 'clearcoat' in m ? m.clearcoat : null,
    emissive: m.emissive ? m.emissive.clone() : null,
  };
}

export class CMF {
  constructor(app) {
    this.app = app;
    this.groups = new Map(); // material name -> { name, mats:Set<Material>, orig }
    this.selected = null;
    this.flashing = null;
    this.flashT = 0;
  }

  register(root) {
    this.endFlash();
    this.groups.clear();
    this.selected = null;
    let n = 0;
    root.traverse((o) => {
      if (!o.isMesh) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        if (!m.name) m.name = `未命名材質 ${++n}`;
        let g = this.groups.get(m.name);
        if (!g) {
          g = { name: m.name, mats: new Set(), orig: snapshot(m), physical: false };
          this.groups.set(m.name, g);
        }
        g.mats.add(m);
        if ('clearcoat' in m) g.physical = true;
      }
    });
  }

  names() {
    return [...this.groups.keys()].sort((a, b) => a.localeCompare(b, 'zh-Hant'));
  }

  isEdited(name) {
    return !!this.app.data.cmf[name];
  }

  effective(name) {
    const g = this.groups.get(name);
    if (!g) return null;
    const o = g.orig;
    return { color: o.color, metalness: o.metalness, roughness: o.roughness, clearcoat: o.clearcoat, ...(this.app.data.cmf[name] || {}) };
  }

  applyProps(g, p) {
    for (const m of g.mats) {
      if (p.color && m.color) m.color.set(p.color);
      if (p.metalness != null && 'metalness' in m) m.metalness = p.metalness;
      if (p.roughness != null && 'roughness' in m) m.roughness = p.roughness;
      if (p.clearcoat != null && 'clearcoat' in m) {
        m.clearcoat = p.clearcoat;
        if (p.clearcoat > 0 && m.clearcoatRoughness > 0.1) m.clearcoatRoughness = 0.05;
      }
    }
  }

  /** Reset every material to original, then apply app.data.cmf on top. */
  applyAll() {
    this.endFlash();
    const cmf = this.app.data.cmf || {};
    for (const g of this.groups.values()) {
      this.applyProps(g, g.orig);
      if (cmf[g.name]) this.applyProps(g, cmf[g.name]);
    }
  }

  set(name, props) {
    const g = this.groups.get(name);
    if (!g) return;
    const d = this.app.data;
    const cur = { ...(d.cmf[name] || {}), ...props };
    d.cmf[name] = cur;
    d.activePreset = null;
    this.endFlash();
    this.applyProps(g, cur);
    this.app.save();
    this.app.emit('cmf-changed');
  }

  setFinish(name, key) {
    const f = FINISHES[key];
    if (!f) return;
    const { label, ...props } = f;
    this.set(name, props);
  }

  resetOne(name) {
    const g = this.groups.get(name);
    if (!g) return;
    delete this.app.data.cmf[name];
    this.app.data.activePreset = null;
    this.endFlash();
    this.applyProps(g, g.orig);
    this.app.save();
    this.app.emit('cmf-changed');
  }

  resetAll() {
    this.app.data.cmf = {};
    this.app.data.activePreset = null;
    this.applyAll();
    this.app.save();
    this.app.emit('cmf-changed');
  }

  savePreset(name) {
    const d = this.app.data;
    name = (name || '').trim() || `方案 ${d.presets.length + 1}`;
    const existing = d.presets.find((p) => p.name === name);
    const mats = structuredClone(d.cmf);
    if (existing) existing.mats = mats;
    else d.presets.push({ name, mats });
    d.activePreset = name;
    this.app.save();
    this.app.emit('cmf-changed');
  }

  applyPreset(name) {
    const d = this.app.data;
    const p = d.presets.find((x) => x.name === name);
    if (!p) return;
    d.cmf = structuredClone(p.mats);
    d.activePreset = name;
    this.applyAll();
    this.app.save();
    this.app.emit('cmf-changed');
  }

  deletePreset(name) {
    const d = this.app.data;
    d.presets = d.presets.filter((x) => x.name !== name);
    if (d.activePreset === name) d.activePreset = null;
    this.app.save();
    this.app.emit('cmf-changed');
  }

  select(name, flash = true) {
    if (!this.groups.has(name)) return;
    this.selected = name;
    if (flash) this.flash(name);
    this.app.emit('selection-changed');
  }

  flash(name) {
    this.endFlash();
    const g = this.groups.get(name);
    if (!g || !g.orig.emissive) return;
    this.flashing = g;
    this.flashT = 0.7;
  }

  update(dt) {
    const g = this.flashing;
    if (!g) return;
    this.flashT -= dt;
    const k = Math.max(0, this.flashT / 0.7);
    for (const m of g.mats) if (m.emissive) m.emissive.copy(g.orig.emissive).lerp(FLASH, k * 0.85);
    if (this.flashT <= 0) this.endFlash();
  }

  endFlash() {
    const g = this.flashing;
    if (!g) return;
    for (const m of g.mats) if (m.emissive && g.orig.emissive) m.emissive.copy(g.orig.emissive);
    this.flashing = null;
  }
}
