// Frame mesh: embedded default, STL import + IA auto-align, slicing into obstacle points.
import { FRAME_IDX_B64, FRAME_POS_B64 } from './frame_data';
import { Params } from './params';

export type Mesh = { pos: Float32Array; idx: Uint32Array; name: string };

function b64(s: string): ArrayBuffer {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u.buffer;
}

export function embeddedFrame(name: string): Mesh {
  return { pos: new Float32Array(b64(FRAME_POS_B64)), idx: new Uint32Array(b64(FRAME_IDX_B64)), name };
}

/** Binary or ASCII STL -> welded indexed mesh. */
export function parseSTL(buf: ArrayBuffer, name: string): Mesh {
  const dv = new DataView(buf);
  const raw: number[] = [];
  const nTri = buf.byteLength >= 84 ? dv.getUint32(80, true) : 0;
  if (buf.byteLength === 84 + nTri * 50 && nTri > 0) {
    for (let t = 0; t < nTri; t++) {
      const o = 84 + t * 50 + 12;
      for (let k = 0; k < 9; k++) raw.push(dv.getFloat32(o + k * 4, true));
    }
  } else {
    const txt = new TextDecoder().decode(buf);
    const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(txt))) raw.push(+m[1], +m[2], +m[3]);
  }
  if (raw.length < 9) throw new Error('No triangles found in STL');
  const map = new Map<string, number>();
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i < raw.length; i += 3) {
    const key = `${Math.round(raw[i] * 1000)},${Math.round(raw[i + 1] * 1000)},${Math.round(raw[i + 2] * 1000)}`;
    let id = map.get(key);
    if (id === undefined) { id = pos.length / 3; map.set(key, id); pos.push(raw[i], raw[i + 1], raw[i + 2]); }
    idx.push(id);
  }
  return { pos: new Float32Array(pos), idx: new Uint32Array(idx), name };
}

/** Find the IA block (box matching IA_Width x IA_Height x IA_Length), translate the mesh so it
 *  matches the IA parameters, and drop the block itself (the IA is modelled analytically). */
export function alignOnIA(mesh: Mesh, p: Params): { mesh: Mesh; found: boolean; shift: [number, number, number] } {
  const nV = mesh.pos.length / 3;
  const parent = new Int32Array(nV).map((_, i) => i);
  const find = (a: number): number => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  for (let t = 0; t < mesh.idx.length; t += 3) {
    const a = find(mesh.idx[t]), b = find(mesh.idx[t + 1]), c = find(mesh.idx[t + 2]);
    parent[b] = a; parent[c] = a;
  }
  const box = new Map<number, number[]>();
  for (let i = 0; i < nV; i++) {
    const r = find(i);
    const x = mesh.pos[i * 3], y = mesh.pos[i * 3 + 1], z = mesh.pos[i * 3 + 2];
    const b = box.get(r) ?? [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.min(b[2], z);
    b[3] = Math.max(b[3], x); b[4] = Math.max(b[4], y); b[5] = Math.max(b[5], z);
    box.set(r, b);
  }
  let iaRoot = -1, iaBox: number[] = [];
  for (const [r, b] of box) {
    const ok = Math.abs(b[3] - b[0] - p.IA_Width) < 2 && Math.abs(b[4] - b[1] - p.IA_Height) < 2 && Math.abs(b[5] - b[2] - p.IA_Length) < 2;
    if (ok) { iaRoot = r; iaBox = b; break; }
  }
  if (iaRoot < 0) return { mesh, found: false, shift: [0, 0, 0] };
  const shift: [number, number, number] = [-(iaBox[0] + iaBox[3]) / 2, p.IA_Y_Bottom - iaBox[1], p.IA_Front_Z - iaBox[5]];
  const pos = new Float32Array(mesh.pos.length);
  for (let i = 0; i < nV; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = mesh.pos[i * 3 + k] + shift[k];
  const idx: number[] = [];
  for (let t = 0; t < mesh.idx.length; t += 3) if (find(mesh.idx[t]) !== iaRoot) idx.push(mesh.idx[t], mesh.idx[t + 1], mesh.idx[t + 2]);
  return { mesh: { pos, idx: new Uint32Array(idx), name: mesh.name }, found: true, shift };
}

export type Slices = { z0: number; dz: number; n: number; pts: Float32Array[] };
export const SLICE_Z0 = 150, SLICE_Z1 = 1800, SLICE_DZ = 2.5;

/** Intersect every triangle with planes z = z0 + k*dz -> 2D points (|x|, y) per slice. */
export function sliceMesh(mesh: Mesh): Slices {
  const n = Math.floor((SLICE_Z1 - SLICE_Z0) / SLICE_DZ) + 1;
  const acc: number[][] = Array.from({ length: n }, () => []);
  const P = mesh.pos;
  for (let t = 0; t < mesh.idx.length; t += 3) {
    const a = mesh.idx[t] * 3, b = mesh.idx[t + 1] * 3, c = mesh.idx[t + 2] * 3;
    const zs = [P[a + 2], P[b + 2], P[c + 2]];
    const zmin = Math.min(...zs), zmax = Math.max(...zs);
    const k0 = Math.max(0, Math.ceil((zmin - SLICE_Z0) / SLICE_DZ)), k1 = Math.min(n - 1, Math.floor((zmax - SLICE_Z0) / SLICE_DZ));
    const V = [a, b, c];
    for (let k = k0; k <= k1; k++) {
      const z = SLICE_Z0 + k * SLICE_DZ;
      const hit: number[] = [];
      for (let e = 0; e < 3; e++) {
        const i = V[e], j = V[(e + 1) % 3];
        const za = P[i + 2], zb = P[j + 2];
        if ((za - z) * (zb - z) <= 0 && za !== zb) {
          const s = (z - za) / (zb - za);
          hit.push(P[i] + (P[j] - P[i]) * s, P[i + 1] + (P[j + 1] - P[i + 1]) * s);
        }
      }
      if (hit.length >= 4) {
        const [x0, y0, x1, y1] = hit;
        const segs = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 3));
        for (let s = 0; s <= segs; s++) acc[k].push(Math.abs(x0 + ((x1 - x0) * s) / segs), y0 + ((y1 - y0) * s) / segs);
      }
    }
  }
  // keep only the outer envelope per slice: max x per 3 mm y-band, min/max y per 3 mm x-band
  const pts = acc.map((a) => {
    const byY = new Map<number, [number, number]>(), lo = new Map<number, [number, number]>(), hi = new Map<number, [number, number]>();
    for (let i = 0; i < a.length; i += 2) {
      const x = a[i], y = a[i + 1];
      const ky = Math.round(y / 3), kx = Math.round(x / 3);
      const m1 = byY.get(ky); if (!m1 || x > m1[0]) byY.set(ky, [x, y]);
      const m2 = lo.get(kx); if (!m2 || y < m2[1]) lo.set(kx, [x, y]);
      const m3 = hi.get(kx); if (!m3 || y > m3[1]) hi.set(kx, [x, y]);
    }
    const out: number[] = [];
    for (const m of [byY, lo, hi]) for (const [x, y] of m.values()) out.push(x, y);
    return new Float32Array(out);
  });
  return { z0: SLICE_Z0, dz: SLICE_DZ, n, pts };
}

/** IA cross-section points (right half) at z, or empty. `extendForward` treats the IA as a prism
 *  continuing ahead of its front face (used when fitting the front section). */
export function iaPoints(p: Params, z: number, extendForward = false): number[] {
  const zb = p.IA_Front_Z - p.IA_Length;
  if (z < zb || (!extendForward && z > p.IA_Front_Z)) return [];
  const w = p.IA_Width / 2, y0 = p.IA_Y_Bottom, y1 = y0 + p.IA_Height;
  const out: number[] = [];
  for (let x = 0; x <= w; x += 2) out.push(x, y0, x, y1);
  for (let y = y0; y <= y1; y += 2) out.push(w, y);
  out.push(w, y0, w, y1);
  return out;
}
