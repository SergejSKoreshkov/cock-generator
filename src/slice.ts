// Planar slices along X (side profile) and Y (plan) through the surface grids and the frame mesh.
import { Mesh } from './frame';
import { V3 } from './geom';

export type Axis = 'x' | 'y';
/** 2D segment in slice coords: u = Z, v = Y (x-slice) or X (y-slice). */
export type Seg = [number, number, number, number];

const comp = (axis: Axis) => (axis === 'x' ? 0 : 1);

function cutTri(a: V3, b: V3, c: V3, axis: Axis, k: number, out: Seg[], out3?: V3[]) {
  const i = comp(axis), o = axis === 'x' ? 1 : 0;
  const pts: V3[] = [];
  for (const [p, q] of [[a, b], [b, c], [c, a]] as [V3, V3][]) {
    const dp = p[i] - k, dq = q[i] - k;
    if ((dp <= 0 && dq > 0) || (dp > 0 && dq <= 0)) {
      const t = dp / (dp - dq);
      pts.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]);
    }
  }
  if (pts.length === 2) {
    out.push([pts[0][2], pts[0][o], pts[1][2], pts[1][o]]);
    if (out3) out3.push(pts[0], pts[1]);
  }
}

/** Slice a right-half grid and its mirror. */
export function sliceGrid(grid: V3[][], axis: Axis, k: number, out3?: V3[]): Seg[] {
  const out: Seg[] = [];
  for (const side of [1, -1]) {
    const P = (r: number, j: number): V3 => { const q = grid[r][j]; return [side * q[0], q[1], q[2]]; };
    for (let r = 0; r < grid.length - 1; r++) for (let j = 0; j < grid[0].length - 1; j++) {
      const a = P(r, j), b = P(r, j + 1), c = P(r + 1, j + 1), d = P(r + 1, j);
      cutTri(a, b, c, axis, k, out, out3);
      cutTri(a, c, d, axis, k, out, out3);
    }
  }
  return out;
}

export function sliceMeshAxis(mesh: Mesh, axis: Axis, k: number): Seg[] {
  const out: Seg[] = [];
  const P = mesh.pos, i = comp(axis);
  const v = (n: number): V3 => [P[n * 3], P[n * 3 + 1], P[n * 3 + 2]];
  for (let t = 0; t < mesh.idx.length; t += 3) {
    const a = mesh.idx[t], b = mesh.idx[t + 1], c = mesh.idx[t + 2];
    const lo = Math.min(P[a * 3 + i], P[b * 3 + i], P[c * 3 + i]), hi = Math.max(P[a * 3 + i], P[b * 3 + i], P[c * 3 + i]);
    if (k < lo || k > hi) continue;
    cutTri(v(a), v(b), v(c), axis, k, out);
  }
  return out;
}

function ptSeg(px: number, py: number, s: Seg): number {
  const [x0, y0, x1, y1] = s;
  const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / l2)) : 0;
  return Math.hypot(x0 + t * dx - px, y0 + t * dy - py);
}

/** Closest approach between obstacle segments (sampled every 2 mm) and the IML outline. */
export function closest(obst: Seg[], iml: Seg[]): { d: number; u: number; v: number } | null {
  let best: { d: number; u: number; v: number } | null = null;
  if (!iml.length) return null;
  for (const s of obst) {
    const n = Math.max(1, Math.ceil(Math.hypot(s[2] - s[0], s[3] - s[1]) / 2));
    for (let i = 0; i <= n; i++) {
      const u = s[0] + ((s[2] - s[0]) * i) / n, v = s[1] + ((s[3] - s[1]) * i) / n;
      let d = Infinity;
      for (const m of iml) { const e = ptSeg(u, v, m); if (e < d) d = e; }
      if (!best || d < best.d) best = { d, u, v };
    }
  }
  return best;
}
