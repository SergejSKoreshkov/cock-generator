// Validation (clearance to frame & IA, nose radius) and Fit-to-frame.
import { iaPoints, Slices } from './frame';
import { buildSection, fullPolygon, Model, readSection, SectionIn, SEG_COUNTS, V2 } from './geom';
import { BhId, BH_IDS, Params } from './params';

/** Signed distance: + inside polygon, - outside. */
export function signedDist(px: number, py: number, poly: V2[]): number {
  let best = Infinity, inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    const dx = xi - xj, dy = yi - yj, l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? ((px - xj) * dx + (py - yj) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const ex = xj + t * dx - px, ey = yj + t * dy - py;
    const d = ex * ex + ey * ey;
    if (d < best) best = d;
  }
  const d = Math.sqrt(best);
  return inside ? d : -d;
}

export type Spot = { z: number; x: number; y: number; d: number; src: 'frame' | 'IA' };
export type Validation = {
  frameMin: Spot | null;
  iaMin: Spot | null;
  intersections: number;
  spots: Spot[];
  radiusMin: { r: number; z: number; x: number; y: number } | null;
  capCols: number;
  heat: Float32Array; // per IML vertex clearance (NaN = no obstacle near)
  symmetry: number;   // max |x| on the centreline (IML + OML)
  floorDev: number;   // max |y - Floor_Y| on the flat floor piece
};

export function validate(model: Model, p: Params, sl: Slices, quick = false, withHeat = true): Validation {
  let frameMin: Spot | null = null, iaMin: Spot | null = null, intersections = 0;
  const perSlice: Spot[] = [];
  const zEnd = model.z1 + model.L;
  for (let k = 0; k < sl.n; k++) {
    const z = sl.z0 + k * sl.dz;
    if (z < model.zcutMax || z > zEnd) continue;
    const half = model.sectionAtZ(z);
    if (!half) continue;
    const poly = fullPolygon(half);
    let worst: Spot | null = null;
    const test = (arr: ArrayLike<number>, src: 'frame' | 'IA') => {
      for (let i = 0; i < arr.length; i += 2) {
        const d = signedDist(arr[i], arr[i + 1], poly);
        if (d < 0) intersections++;
        const s: Spot = { z, x: arr[i], y: arr[i + 1], d, src };
        if (src === 'frame') { if (!frameMin || d < frameMin.d) frameMin = s; }
        else if (!iaMin || d < iaMin.d) iaMin = s;
        if (!worst || d < worst.d) worst = s;
      }
    };
    test(sl.pts[k], 'frame');
    test(iaPoints(p, z), 'IA');
    if (worst) perSlice.push(worst);
  }
  // tight spots: local minima, at least 40 mm apart along Z
  const spots: Spot[] = [];
  for (const s of perSlice.slice().sort((a, b) => a.d - b.d)) {
    if (s.d > p.Clearance_Min + 2) break;
    if (spots.every((o) => Math.abs(o.z - s.z) > 40)) spots.push(s);
    if (spots.length >= 6) break;
  }

  if (quick) return { frameMin, iaMin, intersections, spots, radiusMin: null, capCols: model.M, heat: new Float32Array(0), symmetry: 0, floorDev: 0 };
  // Forward-facing zone radius along cap meridians (normal within 45° of +Z)
  const wall = p.Wall_Thickness;
  let radiusMin: Validation['radiusMin'] = null;
  const { iml, oml, rows, M, loftRows } = model;
  for (let j = 0; j < M; j++) {
    for (let r = loftRows - 4; r < rows - 1; r++) {
      const a = iml[r - 1][j], b = iml[r][j], c = iml[r + 1][j];
      const nz = (oml[r][j][2] - b[2]) / wall;
      if (nz < Math.SQRT1_2) continue;
      const ab = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      const bc = Math.hypot(b[0] - c[0], b[1] - c[1], b[2] - c[2]);
      const ca = Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
      const s = (ab + bc + ca) / 2;
      const area = Math.sqrt(Math.max(0, s * (s - ab) * (s - bc) * (s - ca)));
      if (area < 1e-9) continue;
      const R = (ab * bc * ca) / (4 * area) + wall;
      if (!radiusMin || R < radiusMin.r) radiusMin = { r: R, z: b[2], x: b[0], y: b[1] };
    }
  }
  // tip row itself: use the analytic tip radius of each meridian (|u|^2/L for n=2, flatter for n>2)
  // (covered by the discrete check above on the last rows)

  // heat map per IML vertex
  const heat = new Float32Array(withHeat ? rows * M : 0).fill(NaN);
  if (withHeat) for (let r = 0; r < rows; r++) for (let j = 0; j < M; j++) {
    const P = iml[r][j];
    const k = Math.round((P[2] - sl.z0) / sl.dz);
    if (k < 0 || k >= sl.n || P[2] < model.zcutMax - 1) continue;
    let best = Infinity;
    const scan = (arr: ArrayLike<number>) => {
      for (let i = 0; i < arr.length; i += 2) {
        const dx = arr[i] - Math.abs(P[0]), dy = arr[i + 1] - P[1];
        const d = dx * dx + dy * dy;
        if (d < best) best = d;
      }
    };
    scan(sl.pts[k]);
    scan(iaPoints(p, P[2]));
    if (best < 3600) heat[r * M + j] = Math.sqrt(best);
  }
  let symmetry = 0, floorDev = 0;
  for (const g of [model.iml, model.oml]) for (const r of g) symmetry = Math.max(symmetry, Math.abs(r[0][0]), Math.abs(r[M - 1][0]));
  for (let r = 0; r < model.loftRows; r++) for (let j = 0; j <= SEG_COUNTS[0]; j++) {
    const q = model.iml[r][j];
    if (q[2] <= model.floorEndZ + 1e-6) floorDev = Math.max(floorDev, Math.abs(q[1] - p.Floor_Y));
  }
  return { frameMin, iaMin, intersections, spots, radiusMin, capCols: M, heat, symmetry, floorDev };
}

// ---------------- Fit to frame ----------------

function gatherPoints(p: Params, sl: Slices, z: number, isFront: boolean): number[] {
  const out: number[] = [];
  for (let dzs = -2; dzs <= 2; dzs++) {
    const k = Math.round((z - sl.z0) / sl.dz) + dzs;
    if (k >= 0 && k < sl.n) for (const v of sl.pts[k]) out.push(v);
  }
  for (const v of iaPoints(p, z, isFront)) out.push(v);
  return out;
}

/** Fit one bulkhead's section params so the IML encloses frame + IA with Clearance_IML. Radii are kept. */
export function fitSection(p: Params, sl: Slices, id: BhId): Partial<Params> | null {
  const maxZ = Math.max(...BH_IDS.map((b) => p[`${b}_Z`]));
  const z = p[`${id}_Z`];
  const pts = gatherPoints(p, sl, z, z === maxZ);
  if (pts.length < 4) return null;
  const c = p.Clearance_IML;
  let minY = Infinity, maxY = -Infinity, maxX = -Infinity, yAtMax = 0;
  for (let i = 0; i < pts.length; i += 2) {
    minY = Math.min(minY, pts[i + 1]); maxY = Math.max(maxY, pts[i + 1]);
    if (pts[i] > maxX) { maxX = pts[i]; yAtMax = pts[i + 1]; }
  }
  const onFloor = z !== maxZ;
  const yb = onFloor ? p.Floor_Y : minY - c, yt = maxY + c;
  let wb = 10, wt = 10;
  for (let i = 0; i < pts.length; i += 2) {
    if (pts[i + 1] < minY + 40) wb = Math.max(wb, pts[i] + c);
    if (pts[i + 1] > maxY - 40) wt = Math.max(wt, pts[i] + c);
  }
  const py = Math.min(yt - 6, Math.max(yb + 6, yAtMax));
  if (!onFloor) {
    // Broad duckbill: front section must leave room for R >= Nose_Min_R_OML around the tip line
    const rI = p.Nose_Min_R_OML - p.Wall_Thickness;
    const L = Math.max(10, p.IA_Front_Z + p.Nose_Tip_Length - p.Wall_Thickness - z);
    const need = Math.max(rI, Math.sqrt(rI * L)) + 1;
    wb = Math.max(wb, p.Nose_Tip_HalfWidth + need); wt = Math.max(wt, p.Nose_Tip_HalfWidth + need);
    minY = Math.min(minY, p.Nose_Tip_Y - need + c); maxY = Math.max(maxY, p.Nose_Tip_Y + need - c);
  }
  const yb2 = onFloor ? p.Floor_Y : minY - c, yt2 = maxY + c;
  let wp = Math.max(maxX + c, wb, wt);
  // straight sides B–C and C–D must enclose every point
  for (let i = 0; i < pts.length; i += 2) {
    const x = pts[i] + c, y = pts[i + 1];
    if (y < py && y > yb) { const f = (py - y) / (py - yb); if (f < 1) wp = Math.max(wp, (x - wb * f) / (1 - f)); }
    if (y > py && y < yt) { const f = (y - py) / (yt - py); if (f < 1) wp = Math.max(wp, (x - wt * f) / (1 - f)); }
  }
  const pyF = wp - Math.max(wb, wt) < 1 ? (yb + yt) / 2 : py; // straight side: keep the knee mid-height
  const s: SectionIn = { ...readSection(p, id), yb: yb2, yt: yt2, wb, wt, wp, py: pyF };
  // inflate until rounded corners also clear
  for (let it = 0; it < 25; it++) {
    const poly = fullPolygon(buildSection(s).pts);
    let dmin = Infinity;
    for (let i = 0; i < pts.length; i += 2) dmin = Math.min(dmin, signedDist(pts[i], pts[i + 1], poly));
    const deficit = c - dmin;
    if (deficit <= 0.05) break;
    const g = Math.min(deficit + 0.1, 5);
    if (!onFloor) s.yb -= g;
    s.yt += g; s.wb += g; s.wt += g; s.wp += g;
  }
  const up = (v: number) => Math.ceil(v * 2) / 2, dn = (v: number) => Math.floor(v * 2) / 2;
  return {
    [`${id}_Y_Bottom`]: dn(s.yb), [`${id}_Y_Top`]: up(s.yt), [`${id}_HalfW_Bottom`]: up(s.wb),
    [`${id}_HalfW_Peak`]: up(s.wp), [`${id}_Peak_Y`]: Math.round(s.py * 2) / 2, [`${id}_HalfW_Top`]: up(s.wt),
  };
}

/** Fit every bulkhead, then iterate on the loft: bump the stations around the worst spot until the
 *  whole surface clears Clearance_IML (or 60 iterations). */
export function fitAll(p0: Params, sl: Slices, build: (p: Params) => Model): { p: Params; iterations: number; ok: boolean } {
  const p = { ...p0 };
  // Bottom guide: floor just below the lowest frame point between the hoop cut and the front bulkhead
  const zs = BH_IDS.map((id) => p[`${id}_Z`]).sort((a, b) => a - b);
  const zFloorEnd = zs[zs.length - 2];
  let minY = Infinity;
  for (let k = 0; k < sl.n; k++) {
    const z = sl.z0 + k * sl.dz;
    if (z < p.Cutout_Z - 15 || z > zFloorEnd + 5) continue;
    const a = sl.pts[k];
    for (let i = 1; i < a.length; i += 2) minY = Math.min(minY, a[i]);
  }
  if (Number.isFinite(minY)) p.Floor_Y = Math.floor((minY - p.Clearance_IML) * 2) / 2;
  for (const id of BH_IDS) { const f = fitSection(p, sl, id); if (f) Object.assign(p, f); }
  // Straight-sided (rectangular) sections: put their knee at the height of the nearest shaped
  // neighbour, so corresponding loft points stay at matching heights (no diagonal cut through the knee).
  const straight = (id: BhId) => p[`${id}_HalfW_Peak`] - Math.max(p[`${id}_HalfW_Bottom`], p[`${id}_HalfW_Top`]) < 1;
  const shaped = BH_IDS.filter((id) => !straight(id));
  for (const id of BH_IDS.filter(straight)) {
    if (!shaped.length) break;
    const z = p[`${id}_Z`];
    const nb = shaped.slice().sort((a, b) => Math.abs(p[`${a}_Z`] - z) - Math.abs(p[`${b}_Z`] - z))[0];
    const yb = p[`${id}_Y_Bottom`], yt = p[`${id}_Y_Top`];
    p[`${id}_Peak_Y`] = Math.min(yt - 6, Math.max(yb + 6, p[`${nb}_Peak_Y`]));
  }
  const c = p.Clearance_IML;
  if (p.Top_Dome >= 0.5) {
    // lowest fullness whose dome clears the frame top everywhere between rear and front sections
    const ids = BH_IDS.slice().sort((a, b) => p[`${a}_Z`] - p[`${b}_Z`]);
    const zr = p[`${ids[0]}_Z`], zf = p[`${ids[3]}_Z`], yr = p[`${ids[0]}_Y_Top`], yf = p[`${ids[3]}_Y_Top`];
    let best = 10;
    for (let n = 1; n <= 10; n += 0.05) {
      let ok = true;
      for (let k = 0; k < sl.n && ok; k++) {
        const z = sl.z0 + k * sl.dz;
        if (z <= zr + 5 || z >= zf) continue;
        const t = (z - zr) / (zf - zr), y = yf + (yr - yf) * (1 - Math.pow(t, n));
        const a = sl.pts[k];
        for (let i = 1; i < a.length; i += 2) if (a[i] > y - c + 0.3) { ok = false; break; }
        for (const v of iaPoints(p, z).filter((_, i) => i % 2 === 1)) if (v > y - c + 0.3) { ok = false; break; }
      }
      if (ok) { best = n; break; }
    }
    p.Top_Fullness = Math.round(best * 20) / 20;
  }
  let it = 0;
  for (; it < 120; it++) {
    const m = build(p);
    const v = validate(m, p, sl, true);
    const worst = [v.frameMin, v.iaMin].filter(Boolean).sort((a, b) => a!.d - b!.d)[0];
    if (!worst || worst.d >= c - 0.15) return { p, iterations: it, ok: true };
    const secs = m.sections; // sorted by z
    let lo = 0;
    while (lo < secs.length - 2 && secs[lo + 1].z < worst.z) lo++;
    const a = secs[lo], b = secs[lo + 1];
    const t = Math.min(1, Math.max(0, (worst.z - a.z) / (b.z - a.z)));
    // which piece of the section is nearest the spot -> which parameters to grow
    const half = m.sectionAtZ(worst.z);
    let jBest = 0, dBest = Infinity;
    if (half) half.forEach((q, j) => { const d = Math.hypot(q[0] - worst.x, q[1] - worst.y); if (d < dBest) { dBest = d; jBest = j; } });
    const cuts = SEG_COUNTS.reduce<number[]>((acc, n) => [...acc, (acc.at(-1) ?? 0) + n], []);
    const piece = cuts.findIndex((e) => jBest < e);
    const targets: [string, number][][] = [
      [['Y_Bottom', -1]], [['Y_Bottom', -1], ['HalfW_Bottom', 1]], [['HalfW_Bottom', 1], ['HalfW_Peak', 1]],
      [['HalfW_Peak', 1]], [['HalfW_Peak', 1], ['HalfW_Top', 1]], [['Y_Top', 1], ['HalfW_Top', 1]], [['Y_Top', 1]],
    ];
    const g = (c - worst.d + 0.2) * 0.7;
    for (const [s, w] of [[a, 1 - t], [b, t]] as const) {
      if (w < 0.15) continue;
      for (const [f, sign] of targets[Math.max(0, piece)] ?? targets[3]) {
        const domeDriven = f === 'Y_Top' && p.Top_Dome >= 0.5 && s.id !== m.frontId && s.id !== m.rearId;
        if (domeDriven) { p.Top_Fullness = Math.min(10, p.Top_Fullness + 0.05); continue; }
        const key = f === 'Y_Bottom' && s.id !== m.frontId ? 'Floor_Y' : `${s.id}_${f}`;
        p[key] += sign * g * Math.min(2, 1 / (w + 0.25));
      }
    }
  }
  return { p, iterations: it, ok: false };
}
