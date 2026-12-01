// three.js 3D preview: OML/IML surfaces, frame, IA, bulkhead sections, tight spots.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Model, V3 } from './geom';
import { Mesh } from './frame';
import { Params } from './params';
import { Spot } from './validate';

export type ViewOpts = { frame: boolean; heat: boolean; iml: boolean; xray: boolean; guides: boolean };

export class Viewer {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  oml?: THREE.Mesh; iml?: THREE.Mesh; frame?: THREE.Mesh; ia?: THREE.Group;
  sections = new THREE.Group(); spots = new THREE.Group(); zMarker?: THREE.LineLoop;
  opts: ViewOpts = { frame: true, heat: true, iml: false, xray: false, guides: true };
  guides = new THREE.Group();
  private raf = 0;
  active = true;   // paused while the Simulate page is shown, so the CFD gets the GPU

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.localClippingEnabled = true;
    host.appendChild(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(35, 1, 5, 20000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.target.set(0, 330, 780);
    this.setView('iso');
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8d97a3, 1.7));
    const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(900, 1400, 2200); this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x9fb8ff, 0.6); rim.position.set(-1500, 600, -800); this.scene.add(rim);
    const grid = new THREE.GridHelper(4000, 40, 0xb9b2a5, 0xd8d2c7); grid.position.set(0, 0, 700); this.scene.add(grid);
    this.scene.add(this.sections, this.spots, this.guides);
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    const loop = () => { this.raf = requestAnimationFrame(loop); if (!this.active) return; this.controls.update(); this.renderer.render(this.scene, this.camera); };
    loop();
  }

  resize() {
    const w = this.host.clientWidth || 600, h = this.host.clientHeight || 400;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%'; this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  setView(v: 'iso' | 'side' | 'top' | 'front') {
    const t = this.controls.target;
    const d = 2600;
    const pos: Record<string, [number, number, number]> = {
      iso: [d * 0.62, d * 0.42, d * 0.62], side: [d, 0, 0.01], top: [0, d, 0.01], front: [0, 0.01, d],
    };
    const [x, y, z] = pos[v];
    this.camera.position.set(t.x + x, t.y + y, t.z + z);
    this.camera.lookAt(t);
  }

  /** Centre the camera on the nose cone and fit it to the viewport. */
  frameModel(model: Model, view: 'iso' | 'side' | 'top' | 'front' = 'iso') {
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const row of model.oml) for (const p of row) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], k === 0 ? -Math.abs(p[0]) : p[k]); hi[k] = Math.max(hi[k], k === 0 ? Math.abs(p[0]) : p[k]); }
    const c = new THREE.Vector3((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2);
    const r = 0.5 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    const fov = (this.camera.fov * Math.PI) / 180;
    const fit = Math.max(1, 1 / Math.min(1, this.camera.aspect));
    const d = (r / Math.sin(fov / 2)) * 1.05 * fit;
    const dir: Record<string, [number, number, number]> = { iso: [0.62, 0.38, 0.68], side: [1, 0, 0.0001], top: [0, 1, 0.0001], front: [0, 0.0001, 1] };
    const v = new THREE.Vector3(...dir[view]).normalize();
    this.controls.target.copy(c);
    this.camera.position.copy(c).addScaledVector(v, d);
    this.camera.lookAt(c);
    this.controls.update();
  }

  setFrame(mesh: Mesh) {
    if (this.frame) { this.scene.remove(this.frame); this.frame.geometry.dispose(); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(mesh.pos, 3));
    g.setIndex(new THREE.BufferAttribute(mesh.idx, 1));
    g.computeVertexNormals();
    this.frame = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x8e9aa6, metalness: 0.55, roughness: 0.35, clippingPlanes: [new THREE.Plane(new THREE.Vector3(0, 0, 1), -180)] }));
    this.frame.visible = this.opts.frame;
    this.scene.add(this.frame);
  }

  private surface(grid: V3[][], heat: Float32Array | null, minC: number, color: number, opacity: number): THREE.Mesh {
    const rows = grid.length, M = grid[0].length;
    const pos = new Float32Array(rows * M * 2 * 3);
    const col = new Float32Array(rows * M * 2 * 3);
    const base = new THREE.Color(color), tmp = new THREE.Color();
    const tight = new THREE.Color(0xe4572e), warm = new THREE.Color(0xf2a541), cool = new THREE.Color(0x3a86ff);
    for (let side = 0; side < 2; side++) for (let r = 0; r < rows; r++) for (let j = 0; j < M; j++) {
      const p = grid[r][j], i = (side * rows * M + r * M + j) * 3;
      pos[i] = side ? -p[0] : p[0]; pos[i + 1] = p[1]; pos[i + 2] = p[2];
      const h = heat ? heat[r * M + j] : NaN;
      if (!Number.isFinite(h)) tmp.copy(base);
      else if (h < minC) tmp.copy(tight);
      else if (h < minC + 6) tmp.copy(warm).lerp(base, (h - minC) / 6 * 0.4);
      else if (h < minC + 25) tmp.copy(base).lerp(cool, Math.max(0, 1 - (h - minC - 6) / 19) * 0.5);
      else tmp.copy(base);
      col[i] = tmp.r; col[i + 1] = tmp.g; col[i + 2] = tmp.b;
    }
    const idx: number[] = [];
    for (let side = 0; side < 2; side++) {
      const o = side * rows * M;
      for (let r = 0; r < rows - 1; r++) for (let j = 0; j < M - 1; j++) {
        const a = o + r * M + j, b = a + 1, c = a + M + 1, d = a + M;
        if (side) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new THREE.MeshStandardMaterial({
      vertexColors: true, side: THREE.DoubleSide, metalness: 0.2, roughness: 0.38,
      transparent: opacity < 1, opacity, depthWrite: opacity >= 1,
    });
    return new THREE.Mesh(g, m);
  }

  update(model: Model, p: Params, heat: Float32Array | null, spots: Spot[]) {
    for (const k of ['oml', 'iml'] as const) {
      const old = this[k];
      if (old) { this.scene.remove(old); old.geometry.dispose(); (old.material as THREE.Material).dispose(); }
    }
    const op = this.opts.xray ? 0.45 : 1;
    this.oml = this.surface(model.oml, this.opts.heat ? heat : null, p.Clearance_Min, 0x4a525b, op);
    this.iml = this.surface(model.iml, null, 0, 0xb08d57, 1);
    this.iml.visible = this.opts.iml; this.oml.visible = !this.opts.iml;
    this.scene.add(this.oml, this.iml);

    // IA box
    if (this.ia) this.scene.remove(this.ia);
    this.ia = new THREE.Group();
    const box = new THREE.BoxGeometry(p.IA_Width, p.IA_Height, p.IA_Length);
    const iaMesh = new THREE.Mesh(box, new THREE.MeshStandardMaterial({ color: 0xb7791f, transparent: true, opacity: 0.4 }));
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: 0x7a4f12 }));
    for (const o of [iaMesh, edges]) { o.position.set(0, p.IA_Y_Bottom + p.IA_Height / 2, p.IA_Front_Z - p.IA_Length / 2); this.ia.add(o); }
    this.scene.add(this.ia);

    // section curves at bulkheads
    this.sections.clear();
    const mat = new THREE.LineBasicMaterial({ color: 0x15202b });
    for (const s of model.sections) {
      const pts: THREE.Vector3[] = [];
      for (const q of s.pts) pts.push(new THREE.Vector3(q[0], q[1], s.z));
      for (let j = s.pts.length - 2; j >= 1; j--) pts.push(new THREE.Vector3(-s.pts[j][0], s.pts[j][1], s.z));
      const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), mat);
      line.renderOrder = 2;
      this.sections.add(line);
    }
    // guide curves
    this.guides.traverse((o) => { if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose(); });
    this.guides.clear();
    const gcol: Record<string, number> = { top: 0x0e6e86, floor: 0x4c7a10, side: 0x6d3fc0 };
    for (const gd of model.guides) {
      const pts = gd.pts.filter((q, i, a) => i === 0 || Math.hypot(q[0] - a[i - 1][0], q[1] - a[i - 1][1], q[2] - a[i - 1][2]) > 0.5)
        .map((q) => new THREE.Vector3(q[0], q[1], q[2]));
      if (pts.length < 2) continue;
      const curve = new THREE.CatmullRomCurve3(pts);
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.min(400, pts.length * 3), 3.2, 6, false), new THREE.MeshBasicMaterial({ color: gcol[gd.kind] }));
      tube.renderOrder = 3;
      this.guides.add(tube);
    }
    this.guides.visible = this.opts.guides;
    // spots
    this.spots.clear();
    for (const s of spots) {
      const color = s.d < 0 ? 0xc8102e : 0xd98e04;
      for (const sx of [1, -1]) {
        const m = new THREE.Mesh(new THREE.SphereGeometry(9, 16, 12), new THREE.MeshBasicMaterial({ color }));
        m.position.set(sx * s.x, s.y, s.z); this.spots.add(m);
      }
    }
  }

  showSegs(pts: V3[]) {
    if (this.zMarker) { this.scene.remove(this.zMarker); this.zMarker.geometry.dispose(); this.zMarker = undefined; }
    if (!pts.length) return;
    const g = new THREE.BufferGeometry().setFromPoints(pts.map((q) => new THREE.Vector3(q[0], q[1], q[2])));
    this.zMarker = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x1f4e79 })) as unknown as THREE.LineLoop;
    this.scene.add(this.zMarker);
  }

  showZ(poly: [number, number][] | null, z: number) {
    if (this.zMarker) { this.scene.remove(this.zMarker); this.zMarker.geometry.dispose(); this.zMarker = undefined; }
    if (!poly) return;
    const pts = poly.map((q) => new THREE.Vector3(q[0], q[1], z));
    this.zMarker = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x1f4e79 }));
    this.scene.add(this.zMarker);
  }

  applyOpts() {
    if (this.frame) this.frame.visible = this.opts.frame;
    if (this.oml) this.oml.visible = !this.opts.iml;
    if (this.iml) this.iml.visible = this.opts.iml;
    this.guides.visible = this.opts.guides;
  }

  dispose() { cancelAnimationFrame(this.raf); this.renderer.dispose(); }
}
