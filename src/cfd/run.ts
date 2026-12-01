// Run one wind-tunnel case and reduce the forces.
import { LbmSim } from './lbm';
import { Tunnel } from './voxel';

export const NU_AIR = 1.5e-5, RHO_AIR = 1.2;
export const U_LATTICE = 0.08;

export type CaseResult = {
  label: string; dx: number; cells: number; steps: number; seconds: number; mlups: number;
  speed: number;              // m/s
  CdA: number; ClA: number;   // m², full model (half-model doubled), lift positive up
  drag: number; lift: number; // N, full model
  Cd?: number;                // when the tunnel has a reference area
  scatter: number;            // std-dev of CdA over the averaging window (unsteadiness)
  history: number[];          // CdA samples
  diverged: boolean;
};

export type RunOpts = {
  speed: number; flowThroughs?: number; averageLast?: number; sampleEvery?: number;
  onProgress?: (frac: number, slice: Float32Array | null, cda: number | null) => void;
  shouldStop?: () => boolean;
};

export async function runCase(device: GPUDevice, t: Tunnel, o: RunOpts): Promise<CaseResult> {
  const u0 = U_LATTICE;
  const nuLat = (NU_AIR * u0) / (o.speed * t.dx);
  const sim = new LbmSim(device, { nx: t.nx, ny: t.ny, nz: t.nz, flags: t.flags, u0, groundSpeed: t.groundMoving ? u0 : 0, nuLattice: nuLat });
  const ft = Math.ceil(t.nx / u0);
  const total = Math.ceil((o.flowThroughs ?? 3) * ft);
  const avgFrom = total - Math.ceil((o.averageLast ?? 1.2) * ft);
  const every = o.sampleEvery ?? 20;
  const conv = (4 * t.dx * t.dx) / (u0 * u0);     // CdA (full model, m²) per lattice force unit
  const cdaS: number[] = [], claS: number[] = [];
  const t0 = performance.now();
  let step = 0, diverged = false, lastSlice = 0;
  try {
    while (step < total) {
      if (o.shouldStop?.()) break;
      const n = Math.min(every, total - step);
      const ramp = Math.min(1, step / (0.6 * ft)), sm = ramp * ramp * (3 - 2 * ramp);
      sim.setInflow(u0 * sm, (t.groundMoving ? u0 : 0) * sm);
      sim.run(n, true);
      step += n;
      const [fx, , fz] = await sim.force();
      if (!Number.isFinite(fx) || !Number.isFinite(fz)) { diverged = true; break; }
      const cda = fx * conv, cla = fz * conv;
      if (step >= avgFrom) { cdaS.push(cda); claS.push(cla); }
      let slice: Float32Array | null = null;
      if (performance.now() - lastSlice > 700) { slice = await sim.slice(); lastSlice = performance.now(); }
      o.onProgress?.(step / total, slice, cda);
    }
  } finally {
    sim.destroy();
  }
  const seconds = (performance.now() - t0) / 1000;
  const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN);
  const CdA = mean(cdaS), ClA = mean(claS);
  const sd = Math.sqrt(mean(cdaS.map((v) => (v - CdA) ** 2)));
  const q = 0.5 * RHO_AIR * o.speed * o.speed;
  const cells = t.nx * t.ny * t.nz;
  return {
    label: t.label, dx: t.dx, cells, steps: step, seconds, mlups: (cells * step) / seconds / 1e6, speed: o.speed,
    CdA, ClA, drag: CdA * q, lift: ClA * q, Cd: t.refArea ? CdA / t.refArea : undefined,
    scatter: sd, history: cdaS, diverged,
  };
}

/** Inferno-like colour map for |u|/u0 in [0, 1.4]. */
export function drawSlice(cv: HTMLCanvasElement, s: Float32Array, nx: number, nz: number) {
  const W = cv.clientWidth || 300, H = Math.round((W * nz) / nx);
  cv.style.height = `${H}px`;
  cv.width = nx; cv.height = nz;
  const g = cv.getContext('2d')!;
  const img = g.createImageData(nx, nz);
  const stops: [number, number, number, number][] = [[0, 20, 24, 60], [0.35, 52, 84, 170], [0.7, 90, 170, 200], [0.95, 235, 235, 225], [1.15, 245, 170, 70], [1.4, 200, 40, 40]];
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
    const v = s[x + nx * z], o = ((nz - 1 - z) * nx + x) * 4;
    if (v < 0) { img.data[o] = 74; img.data[o + 1] = 82; img.data[o + 2] = 91; img.data[o + 3] = 255; continue; }
    let k = 0;
    while (k < stops.length - 2 && v > stops[k + 1][0]) k++;
    const a = stops[k], b = stops[k + 1], t = Math.min(1, Math.max(0, (v - a[0]) / (b[0] - a[0])));
    img.data[o] = a[1] + (b[1] - a[1]) * t; img.data[o + 1] = a[2] + (b[2] - a[2]) * t; img.data[o + 2] = a[3] + (b[3] - a[3]) * t; img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
}
