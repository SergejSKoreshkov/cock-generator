// Geometry core: section curves (fixed topology), spline loft, nose cap, OML offset.
import { BH_IDS, BhId, Params } from './params';

export type V2 = [number, number];
export type V3 = [number, number, number];

// Fixed sample counts per section piece => identical topology for every bulkhead.
// Pieces: bottom flat, bottom corner, lower side, knee, upper side, top corner, top flat
export const SEG_COUNTS = [5, 10, 8, 10, 10, 10, 5];
export const M_COLS = SEG_COUNTS.reduce((a, b) => a + b, 0) + 1;
// Index of the "knee" mid sample: splits upper/lower patches for STEP.
export const SPLIT_COL = SEG_COUNTS[0] + SEG_COUNTS[1] + SEG_COUNTS[2] + Math.floor(SEG_COUNTS[3] / 2);

const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const len = (a: V2) => Math.hypot(a[0], a[1]);
const norm = (a: V2): V2 => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };
const lerp2 = (a: V2, b: V2, t: number): V2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

export type SectionIn = {
  id: BhId; z: number; yb: number; yt: number; wb: number; wp: number; py: number; wt: number;
  rb: number; rt: number; rp: number;
};

export type SectionOut = SectionIn & { pts: V2[]; clamped: string[]; rEff: [number, number, number] };

type Corner = { t1: V2; t2: V2; c: V2; r: number; straight: boolean };

function roundCorner(P: V2, V: V2, N: V2, R: number, tmax: number): Corner {
  const d1 = norm(sub(P, V)), d2 = norm(sub(N, V));
  const cosT = Math.max(-1, Math.min(1, d1[0] * d2[0] + d1[1] * d2[1]));
  const theta = Math.acos(cosT); // interior angle
  if (theta > Math.PI - 1e-4) {
    const t = Math.min(tmax, 5);
    return { t1: [V[0] + d1[0] * t, V[1] + d1[1] * t], t2: [V[0] + d2[0] * t, V[1] + d2[1] * t], c: V, r: Infinity, straight: true };
  }
  let t = R / Math.tan(theta / 2);
  let r = R;
  if (t > tmax) { t = tmax; r = t * Math.tan(theta / 2); }
  const bis = norm([d1[0] + d2[0], d1[1] + d2[1]]);
  const h = r / Math.sin(theta / 2);
  return {
    t1: [V[0] + d1[0] * t, V[1] + d1[1] * t],
    t2: [V[0] + d2[0] * t, V[1] + d2[1] * t],
    c: [V[0] + bis[0] * h, V[1] + bis[1] * h],
    r, straight: false,
  };
}

function sampleLine(a: V2, b: V2, n: number, out: V2[]) {
  for (let i = 0; i < n; i++) out.push(lerp2(a, b, i / n));
}
function sampleArc(k: Corner, n: number, out: V2[]) {
  if (k.straight) { sampleLine(k.t1, k.t2, n, out); return; }
  const a0 = Math.atan2(k.t1[1] - k.c[1], k.t1[0] - k.c[0]);
  let a1 = Math.atan2(k.t2[1] - k.c[1], k.t2[0] - k.c[0]);
  let d = a1 - a0;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  for (let i = 0; i < n; i++) {
    const a = a0 + (d * i) / n;
    out.push([k.c[0] + k.r * Math.cos(a), k.c[1] + k.r * Math.sin(a)]);
  }
}

/** Right-half section from bottom centre (x=0) to top centre (x=0). Never fails: inputs are guarded. */
export function buildSection(s: SectionIn): SectionOut {
  const clamped: string[] = [];
  const yb = s.yb;
  const yt = Math.max(s.yt, yb + 20);
  if (yt !== s.yt) clamped.push('Y_Top');
  const py = Math.min(yt - 5, Math.max(yb + 5, s.py));
  if (py !== s.py) clamped.push('Peak_Y');
  const wb = Math.max(5, s.wb), wp = Math.max(5, s.wp), wt = Math.max(5, s.wt);
  const A: V2 = [0, yb], B: V2 = [wb, yb], C: V2 = [wp, py], D: V2 = [wt, yt], E: V2 = [0, yt];
  const lAB = len(sub(B, A)), lBC = len(sub(C, B)), lCD = len(sub(D, C)), lDE = len(sub(E, D));
  const kB = roundCorner(A, B, C, s.rb, Math.min(0.9 * lAB, 0.45 * lBC));
  const kC = roundCorner(B, C, D, s.rp, Math.min(0.45 * lBC, 0.45 * lCD));
  const kD = roundCorner(C, D, E, s.rt, Math.min(0.45 * lCD, 0.9 * lDE));
  if (!kB.straight && kB.r < s.rb - 1e-6) clamped.push('R_Bottom');
  if (!kD.straight && kD.r < s.rt - 1e-6) clamped.push('R_Top');
  if (!kC.straight && kC.r < s.rp - 1e-6) clamped.push('R_Peak');
  const pts: V2[] = [];
  const [n0, n1, n2, n3, n4, n5, n6] = SEG_COUNTS;
  sampleLine(A, kB.t1, n0, pts);
  sampleArc(kB, n1, pts);
  sampleLine(kB.t2, kC.t1, n2, pts);
  sampleArc(kC, n3, pts);
  sampleLine(kC.t2, kD.t1, n4, pts);
  sampleArc(kD, n5, pts);
  sampleLine(kD.t2, E, n6, pts);
  pts.push(E);
  return { ...s, yt, py, pts, clamped, rEff: [kB.r, kD.r, kC.r] };
}

export function readSection(p: Params, id: BhId): SectionIn {
  const k = (f: string) => p[`${id}_${f}`];
  return {
    id, z: k('Z'), yb: k('Y_Bottom'), yt: k('Y_Top'), wb: k('HalfW_Bottom'), wp: k('HalfW_Peak'),
    py: k('Peak_Y'), wt: k('HalfW_Top'), rb: k('R_Bottom'), rt: k('R_Top'), rp: k('R_Peak'),
  };
}

// ---------- monotone cubic (Fritsch–Carlson PCHIP), slope 0 at the front end ----------
// No overshoot between bulkheads => the loft never bulges away from (or into) the frame.
type Spline = { x: number[]; y: number[]; d: number[] };

function spline(x: number[], y: number[], endSlope: number | null): Spline {
  const n = x.length;
  const h = x.slice(1).map((v, i) => v - x[i]);
  const del = h.map((hi, i) => (y[i + 1] - y[i]) / hi);
  const d = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    if (del[i - 1] * del[i] <= 0) d[i] = 0;
    else {
      const w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1];
      d[i] = (w1 + w2) / (w1 / del[i - 1] + w2 / del[i]);
    }
  }
  // rear end: shape-preserving three-point estimate
  let d0 = ((2 * h[0] + h[1]) * del[0] - h[0] * del[1]) / (h[0] + h[1]);
  if (Math.sign(d0) !== Math.sign(del[0])) d0 = 0;
  else if (Math.sign(del[0]) !== Math.sign(del[1]) && Math.abs(d0) > Math.abs(3 * del[0])) d0 = 3 * del[0];
  d[0] = d0;
  d[n - 1] = endSlope ?? del[n - 2];
  return { x, y, d };
}

function evalSpline(s: Spline, t: number): number {
  const { x, y, d } = s, n = x.length;
  if (t <= x[0]) return y[0] + d[0] * (t - x[0]);
  if (t >= x[n - 1]) return y[n - 1] + d[n - 1] * (t - x[n - 1]);
  let i = 0;
  while (i < n - 2 && t > x[i + 1]) i++;
  const h = x[i + 1] - x[i], u = (t - x[i]) / h;
  const h00 = (1 + 2 * u) * (1 - u) * (1 - u), h10 = u * (1 - u) * (1 - u), h01 = u * u * (3 - 2 * u), h11 = u * u * (u - 1);
  return h00 * y[i] + h10 * h * d[i] + h01 * y[i + 1] + h11 * h * d[i + 1];
}

// ---------- model ----------
export type Guide = { name: string; kind: 'top' | 'floor' | 'side'; pts: V3[] };
// Guide columns in the fixed section topology
export const COL_SIDE_LOWER = SEG_COUNTS[0] + SEG_COUNTS[1];
export const COL_SIDE_UPPER = SEG_COUNTS[0] + SEG_COUNTS[1] + SEG_COUNTS[2] + SEG_COUNTS[3] + SEG_COUNTS[4];

export type Model = {
  guides: Guide[];
  rearId: BhId;
  domeTop: (z: number) => number;
  frontId: BhId;
  floorEndZ: number;
  sections: SectionOut[];        // sorted by Z ascending
  M: number;                     // columns (right half)
  rows: number;
  loftRows: number;              // rows 0..loftRows-1 loft, row loftRows-1 == front section
  iml: V3[][];                   // [row][col]
  oml: V3[][];
  z1: number; L: number; zTipOml: number;
  zcut: number[]; zcutMax: number;
  tipY: number; tipHW: number; capN: number;
  notes: string[];
  sectionAtZ: (z: number) => V2[] | null;
};

export const LOFT_ROWS = 90;
export const CAP_ROWS = 28;

export function buildModel(p: Params): Model {
  const notes: string[] = [];
  // Bottom guide: every section except the front one sits on the flat floor (Floor_Y).
  const raw = BH_IDS.map((id) => readSection(p, id));
  const frontId = raw.reduce((a, b) => (b.z > a.z ? b : a)).id;
  const rearId = raw.reduce((a, b) => (b.z < a.z ? b : a)).id;
  const rear = raw.find((s) => s.id === rearId)!, frontS = raw.find((s) => s.id === frontId)!;
  const dome = (z: number) => {
    const t = Math.min(1, Math.max(0, (z - rear.z) / Math.max(1, frontS.z - rear.z)));
    return frontS.yt + (rear.yt - frontS.yt) * (1 - Math.pow(t, p.Top_Fullness));
  };
  const secs = raw.map((s) => {
    let q = s.id === frontId ? s : { ...s, yb: p.Floor_Y };
    if (p.Top_Dome >= 0.5 && s.id !== frontId && s.id !== rearId) q = { ...q, yt: dome(s.z) };
    return buildSection(q);
  }).sort((a, b) => a.z - b.z);
  for (let i = 1; i < secs.length; i++) {
    if (secs[i].z < secs[i - 1].z + 20) { secs[i] = { ...secs[i], z: secs[i - 1].z + 20 }; notes.push(`${secs[i].id}_Z pushed to keep 20 mm spacing`); }
  }
  for (const s of secs) for (const c of s.clamped) notes.push(`${s.id}_${c} clamped to fit section`);
  const M = M_COLS;
  const zs = secs.map((s) => s.z);
  const front = secs[secs.length - 1];
  const z1 = front.z;
  // Column splines (zero slope at the front section => G1 with the cap)
  const sx: Spline[] = [], sy: Spline[] = [];
  for (let j = 0; j < M; j++) {
    sx.push(spline(zs, secs.map((s) => s.pts[j][0]), 0));
    sy.push(spline(zs, secs.map((s) => s.pts[j][1]), 0));
  }
  const wall = p.Wall_Thickness;
  let L = p.IA_Front_Z + p.Nose_Tip_Length - wall - z1;
  if (L < 10) { L = 10; notes.push('Nose too short for front section position: cap length clamped to 10 mm'); }
  const capN = p.Nose_Cap_Exponent;
  const ys = front.pts.map((q) => q[1]);
  const tipY = Math.min(Math.max(...ys) - 5, Math.max(Math.min(...ys) + 5, p.Nose_Tip_Y));
  if (tipY !== p.Nose_Tip_Y) notes.push('Nose_Tip_Y clamped inside the front section');
  const minW = Math.min(front.wb, front.wp, front.wt);
  const tipHW = Math.max(0, Math.min(p.Nose_Tip_HalfWidth, minW - 5));
  if (tipHW !== p.Nose_Tip_HalfWidth) notes.push('Nose_Tip_HalfWidth clamped below front section width');
  const anchor = (q: V2): V2 => [Math.min(q[0], tipHW), tipY];

  // Cut plane per column: z = Cut_Z + (y - pivot) * tan(tilt)
  const tanT = Math.tan((p.Cutout_Tilt * Math.PI) / 180);
  const zcut: number[] = [];
  for (let j = 0; j < M; j++) {
    let z = p.Cutout_Z;
    for (let it = 0; it < 6; it++) z = p.Cutout_Z + (evalSpline(sy[j], z) - p.Cutout_Pivot_Y) * tanT;
    z = Math.min(z, z1 - 50);
    zcut.push(z);
  }
  const zcutMax = Math.max(...zcut);

  const iml: V3[][] = [];
  for (let r = 0; r < LOFT_ROWS; r++) {
    const t = r / (LOFT_ROWS - 1);
    const row: V3[] = [];
    for (let j = 0; j < M; j++) {
      const z = zcut[j] + t * (z1 - zcut[j]);
      row.push([evalSpline(sx[j], z), evalSpline(sy[j], z), z]);
    }
    iml.push(row);
  }
  const capPoint = (q: V2, phi: number): V3 => {
    const c = anchor(q);
    const ct = Math.pow(Math.max(0, Math.cos(phi)), 2 / capN);
    const st = Math.pow(Math.max(0, Math.sin(phi)), 2 / capN);
    return [c[0] + (q[0] - c[0]) * ct, c[1] + (q[1] - c[1]) * ct, z1 + L * st];
  };
  for (let i = 1; i <= CAP_ROWS; i++) {
    const phi = (Math.PI / 2) * (i / CAP_ROWS);
    iml.push(front.pts.map((q) => capPoint(q, phi)));
  }
  const rows = iml.length;

  // OML = IML offset along outward normal
  const mir = (v: V3): V3 => [-v[0], v[1], v[2]];
  const at = (r: number, j: number): V3 => (j < 0 ? mir(iml[r][-j]) : j >= M ? mir(iml[r][2 * (M - 1) - j]) : iml[r][j]);
  const oml: V3[][] = [];
  for (let r = 0; r < rows; r++) {
    const row: V3[] = [];
    for (let j = 0; j < M; j++) {
      const P = iml[r][j];
      let n: V3;
      if (r === rows - 1) n = [0, 0, 1];
      else {
        const a = at(r, j + 1), b = at(r, j - 1);
        const du: V3 = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
        const c = iml[Math.min(rows - 1, r + 1)][j], d = iml[Math.max(0, r - 1)][j];
        const dv: V3 = [c[0] - d[0], c[1] - d[1], c[2] - d[2]];
        n = [du[1] * dv[2] - du[2] * dv[1], du[2] * dv[0] - du[0] * dv[2], du[0] * dv[1] - du[1] * dv[0]];
        const l = Math.hypot(n[0], n[1], n[2]);
        if (l < 1e-9) n = r > 0 ? [0, 0, 1] : [0, 0, -1];
        else n = [n[0] / l, n[1] / l, n[2] / l];
      }
      row.push([P[0] + n[0] * wall, P[1] + n[1] * wall, P[2] + n[2] * wall]);
    }
    oml.push(row);
  }
  // orientation check: top-centre normal must point up
  const rm = Math.floor(LOFT_ROWS / 2);
  if (oml[rm][M - 1][1] < iml[rm][M - 1][1]) {
    for (let r = 0; r < rows - 1; r++) for (let j = 0; j < M; j++) {
      const P = iml[r][j], O = oml[r][j];
      oml[r][j] = [2 * P[0] - O[0], 2 * P[1] - O[1], 2 * P[2] - O[2]];
    }
  }

  const sectionAtZ = (z: number): V2[] | null => {
    if (z < zcutMax || z > z1 + L) return null;
    if (z <= z1) return sx.map((s, j) => [evalSpline(s, z), evalSpline(sy[j], z)] as V2);
    const sv = Math.min(1, Math.pow((z - z1) / L, capN / 2));
    const ct = Math.pow(Math.cos(Math.asin(sv)), 2 / capN);
    return front.pts.map((q) => { const c = anchor(q); return [c[0] + (q[0] - c[0]) * ct, c[1] + (q[1] - c[1]) * ct] as V2; });
  };

  const col = (j: number, mirror = false): V3[] => iml.map((r) => (mirror ? [-r[j][0], r[j][1], r[j][2]] : r[j]) as V3);
  const guides: Guide[] = [
    { name: 'Top guide (spline, X = 0)', kind: 'top', pts: col(M - 1) },
    { name: 'Bottom guide (flat floor → spline to tip)', kind: 'floor', pts: col(0) },
    { name: 'Side guide lower R', kind: 'side', pts: col(COL_SIDE_LOWER) },
    { name: 'Side guide lower L', kind: 'side', pts: col(COL_SIDE_LOWER, true) },
    { name: 'Side guide upper R', kind: 'side', pts: col(COL_SIDE_UPPER) },
    { name: 'Side guide upper L', kind: 'side', pts: col(COL_SIDE_UPPER, true) },
  ];
  const floorEndZ = secs.length > 1 ? secs[secs.length - 2].z : z1;

  return {
    guides, frontId, floorEndZ, rearId, domeTop: dome,
    sections: secs, M, rows, loftRows: LOFT_ROWS, iml, oml, z1, L, zTipOml: z1 + L + wall,
    zcut, zcutMax, tipY, tipHW, capN, notes, sectionAtZ,
  };
}

/** Full closed polygon (mirrored) from a right-half section. */
export function fullPolygon(half: V2[]): V2[] {
  const out = half.slice();
  for (let j = half.length - 2; j >= 1; j--) out.push([-half[j][0], half[j][1]]);
  return out;
}
