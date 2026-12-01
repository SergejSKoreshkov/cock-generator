// Exports: binary STL, STEP AP214 (B-spline faces), params JSON.
import { Model, SPLIT_COL, V3 } from './geom';
import { Params } from './params';

type Grid = V3[][]; // [row v][col u]

const mirror = (g: Grid): Grid => g.map((row) => row.map((p) => [-p[0], p[1], p[2]] as V3).reverse());

// ---------------- STL ----------------
export function stlBinary(model: Model, which: 'oml' | 'iml'): ArrayBuffer {
  const right = model[which];
  const grids = [right, mirror(right)];
  const tris: V3[][] = [];
  for (const g of grids) {
    for (let r = 0; r < g.length - 1; r++) for (let j = 0; j < g[0].length - 1; j++) {
      const a = g[r][j], b = g[r][j + 1], c = g[r + 1][j + 1], d = g[r + 1][j];
      tris.push([a, b, c], [a, c, d]);
    }
  }
  const ok = tris.filter(([a, b, c]) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) > 1e-9;
  });
  const buf = new ArrayBuffer(84 + ok.length * 50);
  const dv = new DataView(buf);
  const head = `FS nose cone ${which.toUpperCase()} mm, frame coords`;
  for (let i = 0; i < Math.min(80, head.length); i++) dv.setUint8(i, head.charCodeAt(i));
  dv.setUint32(80, ok.length, true);
  let o = 84;
  for (const [a, b, c] of ok) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    for (const x of [n[0] / l, n[1] / l, n[2] / l, ...a, ...b, ...c]) { dv.setFloat32(o, x, true); o += 4; }
    o += 2;
  }
  return buf;
}

// ---------------- B-spline interpolation ----------------
const P = 3;

function knotsFromParams(t: number[]): number[] {
  const n = t.length;
  const k = [0, 0, 0, 0];
  for (let j = 1; j <= n - P - 1; j++) k.push((t[j] + t[j + 1] + t[j + 2]) / 3);
  k.push(1, 1, 1, 1);
  return k;
}

function basis(k: number[], n: number, u: number): number[] {
  // returns all n basis values at u (Cox–de Boor)
  const m = k.length - 1;
  let N = new Array(m).fill(0);
  for (let i = 0; i < m; i++) N[i] = (u >= k[i] && u < k[i + 1]) || (u === 1 && k[i] < 1 && k[i + 1] === 1) ? 1 : 0;
  for (let d = 1; d <= P; d++) {
    const M2 = new Array(m - d).fill(0);
    for (let i = 0; i < m - d; i++) {
      const a = k[i + d] - k[i], b = k[i + d + 1] - k[i + 1];
      M2[i] = (a > 0 ? ((u - k[i]) / a) * N[i] : 0) + (b > 0 ? ((k[i + d + 1] - u) / b) * N[i + 1] : 0);
    }
    N = M2;
  }
  return N.slice(0, n);
}

function luSolver(A: number[][]) {
  const n = A.length, a = A.map((r) => r.slice()), piv = [...Array(n).keys()];
  for (let c = 0; c < n; c++) {
    let mx = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[mx][c])) mx = r;
    [a[c], a[mx]] = [a[mx], a[c]]; [piv[c], piv[mx]] = [piv[mx], piv[c]];
    for (let r = c + 1; r < n; r++) {
      const f = a[r][c] / a[c][c];
      a[r][c] = f;
      for (let k = c + 1; k < n; k++) a[r][k] -= f * a[c][k];
    }
  }
  return (b: number[]) => {
    const y = piv.map((i) => b[i]);
    for (let r = 0; r < n; r++) for (let k = 0; k < r; k++) y[r] -= a[r][k] * y[k];
    for (let r = n - 1; r >= 0; r--) { for (let k = r + 1; k < n; k++) y[r] -= a[r][k] * y[k]; y[r] /= a[r][r]; }
    return y;
  };
}

function avgChordParams(lines: V3[][]): number[] {
  const n = lines[0].length;
  const acc = new Array(n).fill(0);
  let cnt = 0;
  for (const L of lines) {
    const d = [0];
    for (let i = 1; i < n; i++) d.push(d[i - 1] + Math.hypot(L[i][0] - L[i - 1][0], L[i][1] - L[i - 1][1], L[i][2] - L[i - 1][2]));
    const tot = d[n - 1];
    if (tot < 1e-6) continue;
    cnt++;
    for (let i = 0; i < n; i++) acc[i] += d[i] / tot;
  }
  const t = acc.map((v) => v / (cnt || 1));
  t[0] = 0; t[n - 1] = 1;
  for (let i = 1; i < n; i++) if (t[i] <= t[i - 1] + 1e-6) t[i] = t[i - 1] + 1e-6;
  return t;
}

/** Tensor-product cubic interpolation. Returns poles[u][v], knots. */
function interpSurface(g: Grid) {
  const nv = g.length, nu = g[0].length;
  const cols: V3[][] = []; // lines along v for each u
  for (let j = 0; j < nu; j++) cols.push(g.map((row) => row[j]));
  const tu = avgChordParams(g), tv = avgChordParams(cols);
  const ku = knotsFromParams(tu), kv = knotsFromParams(tv);
  const solveU = luSolver(tu.map((t) => basis(ku, nu, t)));
  const solveV = luSolver(tv.map((t) => basis(kv, nv, t)));
  // along u for each row
  const R: V3[][] = g.map((row) => {
    const xs = [0, 1, 2].map((c) => solveU(row.map((p) => p[c])));
    return row.map((_, i) => [xs[0][i], xs[1][i], xs[2][i]] as V3);
  });
  // along v for each column
  const poles: V3[][] = [];
  for (let j = 0; j < nu; j++) {
    const col = R.map((row) => row[j]);
    const xs = [0, 1, 2].map((c) => solveV(col.map((p) => p[c])));
    poles.push(col.map((_, i) => [xs[0][i], xs[1][i], xs[2][i]] as V3));
  }
  return { poles, ku, kv };
}

// ---------------- STEP writer ----------------
class StepWriter {
  lines: string[] = [];
  id = 0;
  add(s: string): number { this.id++; this.lines.push(`#${this.id}=${s};`); return this.id; }
}
const f = (x: number) => { const s = x.toFixed(6); return s.includes('.') ? s : s + '.'; };
const refs = (a: number[]) => `(${a.map((i) => '#' + i).join(',')})`;

function compress(k: number[]) {
  const u: number[] = [], m: number[] = [];
  for (const v of k) { if (u.length && Math.abs(u[u.length - 1] - v) < 1e-12) m[m.length - 1]++; else { u.push(v); m.push(1); } }
  return { u, m };
}

function writeFace(w: StepWriter, g: Grid): number {
  const { poles, ku, kv } = interpSurface(g);
  const nu = poles.length, nv = poles[0].length;
  const ptIds = poles.map((col) => col.map((p) => w.add(`CARTESIAN_POINT('',(${f(p[0])},${f(p[1])},${f(p[2])}))`)));
  const cu = compress(ku), cv = compress(kv);
  const surf = w.add(`B_SPLINE_SURFACE_WITH_KNOTS('',3,3,(${ptIds.map((c) => refs(c)).join(',')}),.UNSPECIFIED.,.F.,.F.,.F.,(${cu.m.join(',')}),(${cv.m.join(',')}),(${cu.u.map(f).join(',')}),(${cv.u.map(f).join(',')}),.UNSPECIFIED.)`);
  const curve = (ids: number[], k: { u: number[]; m: number[] }) =>
    w.add(`B_SPLINE_CURVE_WITH_KNOTS('',3,${refs(ids)},.UNSPECIFIED.,.F.,.F.,(${k.m.join(',')}),(${k.u.map(f).join(',')}),.UNSPECIFIED.)`);
  const vtx = (id: number) => w.add(`VERTEX_POINT('',#${id})`);
  const v00 = vtx(ptIds[0][0]), v10 = vtx(ptIds[nu - 1][0]), v11 = vtx(ptIds[nu - 1][nv - 1]), v01 = vtx(ptIds[0][nv - 1]);
  // boundary curves: v=0 (u 0→1), u=1 (v 0→1), v=1 (u 0→1), u=0 (v 0→1)
  const cV0 = curve(ptIds.map((c) => c[0]), cu), cU1 = curve(ptIds[nu - 1], cv);
  const cV1 = curve(ptIds.map((c) => c[nv - 1]), cu), cU0 = curve(ptIds[0], cv);
  const e1 = w.add(`EDGE_CURVE('',#${v00},#${v10},#${cV0},.T.)`);
  const e2 = w.add(`EDGE_CURVE('',#${v10},#${v11},#${cU1},.T.)`);
  const e3 = w.add(`EDGE_CURVE('',#${v01},#${v11},#${cV1},.T.)`);
  const e4 = w.add(`EDGE_CURVE('',#${v00},#${v01},#${cU0},.T.)`);
  const oe = [
    w.add(`ORIENTED_EDGE('',*,*,#${e1},.T.)`), w.add(`ORIENTED_EDGE('',*,*,#${e2},.T.)`),
    w.add(`ORIENTED_EDGE('',*,*,#${e3},.F.)`), w.add(`ORIENTED_EDGE('',*,*,#${e4},.F.)`),
  ];
  const loop = w.add(`EDGE_LOOP('',${refs(oe)})`);
  const bound = w.add(`FACE_OUTER_BOUND('',#${loop},.T.)`);
  return w.add(`ADVANCED_FACE('',(#${bound}),#${surf},.T.)`);
}

/** Split a half-surface grid into lower/upper patches (rows = v, cols = u). Grid for STEP: [v][u]. */
function patches(right: Grid): Grid[] {
  const lower = right.map((row) => row.slice(0, SPLIT_COL + 1));
  const upper = right.map((row) => row.slice(SPLIT_COL));
  return [lower, upper, ...[lower, upper].map(mirror)];
}

export function stepFile(model: Model, name = 'NoseCone'): string {
  const w = new StepWriter();
  const ctx = w.add(`APPLICATION_CONTEXT('automotive design')`);
  w.add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${ctx})`);
  const pctx = w.add(`PRODUCT_CONTEXT('',#${ctx},'mechanical')`);
  const prod = w.add(`PRODUCT('${name}','${name}','',(#${pctx}))`);
  w.add(`PRODUCT_RELATED_PRODUCT_CATEGORY('part','',(#${prod}))`);
  const pdf = w.add(`PRODUCT_DEFINITION_FORMATION('','',#${prod})`);
  const pdc = w.add(`PRODUCT_DEFINITION_CONTEXT('part definition',#${ctx},'design')`);
  const pd = w.add(`PRODUCT_DEFINITION('design','',#${pdf},#${pdc})`);
  const pds = w.add(`PRODUCT_DEFINITION_SHAPE('','',#${pd})`);
  const lu = w.add(`(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))`);
  const au = w.add(`(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))`);
  const su = w.add(`(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())`);
  const unc = w.add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-05),#${lu},'distance_accuracy_value','')`);
  const gctx = w.add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${unc}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lu},#${au},#${su}))REPRESENTATION_CONTEXT('',''))`);
  const o = w.add(`CARTESIAN_POINT('',(0.,0.,0.))`);
  const dz = w.add(`DIRECTION('',(0.,0.,1.))`), dx = w.add(`DIRECTION('',(1.,0.,0.))`);
  const ax = w.add(`AXIS2_PLACEMENT_3D('',#${o},#${dz},#${dx})`);
  const shells: number[] = [];
  for (const which of ['oml', 'iml'] as const) {
    const faces = patches(model[which]).map((g) => writeFace(w, g));
    shells.push(w.add(`OPEN_SHELL('${which.toUpperCase()}',${refs(faces)})`));
  }
  const sbsm = w.add(`SHELL_BASED_SURFACE_MODEL('',${refs(shells)})`);
  const rep = w.add(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION('${name}',(#${ax},#${sbsm}),#${gctx})`);
  w.add(`SHAPE_DEFINITION_REPRESENTATION(#${pds},#${rep})`);
  const now = new Date().toISOString().slice(0, 19);
  return [
    'ISO-10303-21;', 'HEADER;',
    `FILE_DESCRIPTION(('FS nose cone: OML + IML reference surfaces, mm, frame coordinates'),'2;1');`,
    `FILE_NAME('${name}.step','${now}',(''),(''),'FS Nose Cone Generator','FS Nose Cone Generator','');`,
    `FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));`, 'ENDSEC;', 'DATA;',
    ...w.lines, 'ENDSEC;', 'END-ISO-10303-21;', '',
  ].join('\n');
}

export function paramsJson(p: Params, frameName: string): string {
  return JSON.stringify({ generator: 'FS Nose Cone Generator', version: 1, frame: frameName, units: 'mm', params: p }, null, 2);
}
