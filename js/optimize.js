// Load-time optimisation for headsets: fewer draw calls, smaller textures.
//
// A CAD-style bike arrives as hundreds of small parts. Each part is one draw call, and in VR every
// draw call happens twice (once per eye), which is what makes a Quest stutter. Parts that share a
// material look identical to the viewer and to the CMF tools (colour changes are per material),
// so they are baked into one mesh per material.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const IS_HEADSET = /OculusBrowser|Quest|Pico|Wolvic/i.test(navigator.userAgent);

function attrKey(g) {
  return Object.keys(g.attributes)
    .sort()
    .map((k) => {
      const a = g.attributes[k];
      return `${k}:${a.itemSize}:${a.normalized ? 1 : 0}:${a.array.constructor.name}`;
    })
    .join('|');
}

/** Merge static meshes that share a material. Returns { before, after } mesh counts. */
export function mergeByMaterial(root) {
  root.updateMatrixWorld(true);
  const rootInv = root.matrixWorld.clone().invert();
  const groups = new Map();
  let before = 0;
  root.traverse((o) => {
    if (!o.isMesh) return;
    before++;
    if (o.isSkinnedMesh || o.isInstancedMesh || Array.isArray(o.material) || o.morphTargetInfluences || !o.geometry.attributes.position) return;
    const key = o.material.uuid + '#' + attrKey(o.geometry) + '#' + (o.castShadow ? 1 : 0);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    g.push(o);
  });

  const m = new THREE.Matrix4();
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const geos = [];
    for (const o of list) {
      let g = o.geometry.clone();
      m.multiplyMatrices(rootInv, o.matrixWorld);
      g.applyMatrix4(m);
      if (m.determinant() < 0) {
        // mirrored parts: baking the mirror flips the faces inside out, so restore the winding
        if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]);
        const idx = g.index.array;
        for (let i = 0; i < idx.length; i += 3) {
          const t = idx[i + 1];
          idx[i + 1] = idx[i + 2];
          idx[i + 2] = t;
        }
      }
      geos.push(g);
    }
    // all with an index, or all without
    if (geos.some((g) => g.index) && geos.some((g) => !g.index)) {
      for (const g of geos) if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]);
    }
    const merged = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (!merged) continue; // incompatible attributes: leave the parts as they are
    const first = list[0];
    const mesh = new THREE.Mesh(merged, first.material);
    mesh.name = first.material.name || first.name;
    mesh.castShadow = first.castShadow;
    mesh.receiveShadow = first.receiveShadow;
    mesh.renderOrder = first.renderOrder;
    root.add(mesh);
    for (const o of list) {
      // a glTF node can be a mesh *and* a parent of other parts: keep those children (in place)
      for (const ch of [...o.children]) root.attach(ch);
      o.removeFromParent();
      o.geometry.dispose();
    }
  }
  // drop empty groups left behind
  const empty = [];
  root.traverse((o) => {
    if (o !== root && !o.isMesh && o.children.length === 0) empty.push(o);
  });
  empty.forEach((o) => o.removeFromParent());

  let after = 0;
  root.traverse((o) => o.isMesh && after++);
  return { before, after };
}

/** Scale textures larger than `max` down (saves GPU memory and bandwidth on the headset). */
export async function capTextures(root, max = 1024) {
  const seen = new Set();
  const jobs = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (const mat of Array.isArray(o.material) ? o.material : [o.material]) {
      for (const k in mat) {
        const t = mat[k];
        if (!t || !t.isTexture || seen.has(t)) continue;
        seen.add(t);
        const img = t.image;
        const w = img?.width, h = img?.height;
        if (!w || !h || Math.max(w, h) <= max) continue;
        const s = max / Math.max(w, h);
        jobs.push(
          createImageBitmap(img, { resizeWidth: Math.round(w * s), resizeHeight: Math.round(h * s), resizeQuality: 'high', imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
            .then((bmp) => {
              img.close?.();
              t.image = bmp;
              t.needsUpdate = true;
            })
            .catch(() => {}),
        );
      }
    }
  });
  await Promise.all(jobs);
  return jobs.length;
}
