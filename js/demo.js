// Simple procedural motorcycle (meters, +Z forward, Y up) so the viewer can be tried without a model.
import * as THREE from 'three';

export function buildDemoBike() {
  const root = new THREE.Group();
  root.name = 'demo-bike';

  const M = {
    paint: new THREE.MeshPhysicalMaterial({ name: '車殼烤漆', color: '#c4161c', metalness: 0.1, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.04 }),
    side: new THREE.MeshPhysicalMaterial({ name: '側蓋', color: '#e9e5dc', metalness: 0, roughness: 0.4, clearcoat: 0.6 }),
    seat: new THREE.MeshStandardMaterial({ name: '座墊', color: '#1b1b1c', roughness: 0.75 }),
    tire: new THREE.MeshStandardMaterial({ name: '輪胎', color: '#141414', roughness: 0.92 }),
    rim: new THREE.MeshStandardMaterial({ name: '輪框', color: '#2a2b2e', metalness: 0.8, roughness: 0.35 }),
    frame: new THREE.MeshStandardMaterial({ name: '車架', color: '#3a3d42', metalness: 0.6, roughness: 0.45 }),
    chrome: new THREE.MeshStandardMaterial({ name: '前叉電鍍', color: '#d8dadd', metalness: 1, roughness: 0.08 }),
    engine: new THREE.MeshStandardMaterial({ name: '引擎', color: '#55585d', metalness: 0.7, roughness: 0.4 }),
    exhaust: new THREE.MeshStandardMaterial({ name: '排氣管', color: '#b9bcc0', metalness: 1, roughness: 0.2 }),
    grip: new THREE.MeshStandardMaterial({ name: '握把', color: '#202020', roughness: 0.85 }),
    lamp: new THREE.MeshStandardMaterial({ name: '大燈', color: '#ffffff', emissive: '#fff6e0', emissiveIntensity: 1.2, roughness: 0.1 }),
  };

  const add = (geo, mat, name, pos, rot) => {
    const m = new THREE.Mesh(geo, mat);
    m.name = name;
    if (pos) m.position.set(...pos);
    if (rot) m.rotation.set(...rot);
    root.add(m);
    return m;
  };

  const tube = (a, b, r, mat, name) => {
    const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
    const d = vb.clone().sub(va);
    const m = add(new THREE.CylinderGeometry(r, r, d.length(), 20), mat, name);
    m.position.copy(va).addScaledVector(d, 0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
    return m;
  };

  // wheels (axis along X)
  const R = 0.315;
  for (const [z, n] of [[0.7, '前輪'], [-0.68, '後輪']]) {
    add(new THREE.TorusGeometry(R - 0.055, 0.055, 24, 64), M.tire, n + '胎', [0, R, z], [0, Math.PI / 2, 0]);
    add(new THREE.CylinderGeometry(0.21, 0.21, 0.04, 48), M.rim, n + '框', [0, R, z], [0, 0, Math.PI / 2]);
    add(new THREE.CylinderGeometry(0.05, 0.05, 0.16, 24), M.frame, n + '軸', [0, R, z], [0, 0, Math.PI / 2]);
  }

  // body
  const tank = add(new THREE.SphereGeometry(1, 48, 32), M.paint, '油箱', [0, 0.92, 0.18]);
  tank.scale.set(0.17, 0.12, 0.3);
  const sidePanel = add(new THREE.BoxGeometry(0.28, 0.17, 0.42, 4, 4, 4), M.side, '側蓋', [0, 0.72, -0.32]);
  sidePanel.rotation.x = -0.12;
  add(new THREE.BoxGeometry(0.25, 0.08, 0.56), M.seat, '座墊', [0, 0.82, -0.28], [-0.05, 0, 0]);
  add(new THREE.BoxGeometry(0.2, 0.03, 0.45), M.paint, '後土除', [0, 0.72, -0.78], [0.35, 0, 0]);
  const fender = add(new THREE.TorusGeometry(R + 0.03, 0.06, 12, 32, Math.PI * 0.55), M.paint, '前土除', [0, R, 0.7], [0, Math.PI / 2, Math.PI * 0.22]);
  fender.scale.set(1, 1, 0.9);

  // frame & fork
  tube([0, 0.98, 0.52], [0, 0.48, -0.22], 0.025, M.frame, '主車架');
  tube([0, 0.98, 0.52], [0, 0.82, -0.6], 0.022, M.frame, '上車架');
  tube([0.09, 0.45, -0.2], [0.09, R, -0.68], 0.022, M.frame, '後搖臂右');
  tube([-0.09, 0.45, -0.2], [-0.09, R, -0.68], 0.022, M.frame, '後搖臂左');
  tube([0.09, 0.72, -0.45], [0.09, R + 0.05, -0.62], 0.02, M.chrome, '後避震右');
  tube([-0.09, 0.72, -0.45], [-0.09, R + 0.05, -0.62], 0.02, M.chrome, '後避震左');
  tube([0.08, R, 0.7], [0.08, 1.02, 0.5], 0.022, M.chrome, '前叉右');
  tube([-0.08, R, 0.7], [-0.08, 1.02, 0.5], 0.022, M.chrome, '前叉左');

  // cockpit
  tube([-0.36, 1.1, 0.46], [0.36, 1.1, 0.46], 0.012, M.chrome, '把手');
  tube([0.27, 1.1, 0.46], [0.37, 1.1, 0.46], 0.017, M.grip, '握把右');
  tube([-0.37, 1.1, 0.46], [-0.27, 1.1, 0.46], 0.017, M.grip, '握把左');
  add(new THREE.SphereGeometry(0.085, 32, 16), M.lamp, '大燈', [0, 0.98, 0.64]);
  add(new THREE.CylinderGeometry(0.06, 0.06, 0.03, 32), M.frame, '儀表', [0, 1.1, 0.42], [-0.6, 0, 0]);

  // engine & exhaust
  add(new THREE.BoxGeometry(0.28, 0.3, 0.36, 4, 4, 4), M.engine, '引擎', [0, 0.48, 0.06]);
  add(new THREE.CylinderGeometry(0.09, 0.09, 0.3, 32), M.engine, '汽缸', [0, 0.7, 0.18], [0.35, 0, 0]);
  tube([0.12, 0.42, 0.22], [0.16, 0.34, -0.15], 0.025, M.exhaust, '排氣管前段');
  tube([0.16, 0.34, -0.15], [0.2, 0.5, -0.8], 0.05, M.exhaust, '消音器');

  return root;
}
