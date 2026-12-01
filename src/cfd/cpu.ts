// CPU reference of the exact WebGPU kernel (same stencil, BCs, collision, force). Used for tests in Node.
import type { SimSetup } from './lbm';

const C = [[0,0,0],[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1],[1,1,0],[-1,-1,0],[1,0,1],[-1,0,-1],[0,1,1],[0,-1,-1],[1,-1,0],[-1,1,0],[1,0,-1],[-1,0,1],[0,1,-1],[0,-1,1]];
const W = C.map((c) => { const s = Math.abs(c[0]) + Math.abs(c[1]) + Math.abs(c[2]); return s === 0 ? 1 / 3 : s === 1 ? 1 / 18 : 1 / 36; });
const find = (v: number[]) => C.findIndex((c) => c[0] === v[0] && c[1] === v[1] && c[2] === v[2]);
const OPP = C.map((c) => find([-c[0], -c[1], -c[2]])), MY = C.map((c) => find([c[0], -c[1], c[2]])), MZ = C.map((c) => find([c[0], c[1], -c[2]]));
const CX = C.map((c) => c[0]), CY = C.map((c) => c[1]), CZ = C.map((c) => c[2]);

export class CpuSim {
  a: Float32Array; b: Float32Array; n: number; tau0: number; cs2: number; force = [0, 0, 0];
  constructor(readonly s: SimSetup) {
    this.n = s.nx * s.ny * s.nz;
    this.a = new Float32Array(19 * this.n); this.b = new Float32Array(19 * this.n);
    for (let i = 0; i < 19; i++) { const cu = CX[i] * s.u0; this.a.fill(W[i] * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * s.u0 * s.u0), i * this.n, (i + 1) * this.n); }
    this.uin = s.u0; this.ug = s.groundSpeed;
    this.tau0 = 0.5 + 3 * s.nuLattice; this.cs2 = (s.smagorinsky ?? 0.3) ** 2;
  }
  uin: number; ug: number;
  setInflow(u: number, g: number) { this.uin = u; this.ug = g; }
  step(measure: boolean) {
    const { nx, ny, nz, flags } = this.s, u0 = this.uin, ug = this.ug, n = this.n, src = this.a, dst = this.b;
    const sponge = Math.floor(nx * 0.85);
    const f = new Float64Array(19), fe = new Float64Array(19);
    let fxs = 0, fys = 0, fzs = 0;
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const cell = x + nx * (y + ny * z);
      if (flags[cell] !== 0) { for (let i = 0; i < 19; i++) dst[i * n + cell] = W[i]; continue; }
      let uox = 0, uoy = 0, uoz = 0;
      if (x === nx - 1) { let r = 0; for (let i = 0; i < 19; i++) { const g = src[i * n + cell]; r += g; uox += g * CX[i]; uoy += g * CY[i]; uoz += g * CZ[i]; } uox /= r; uoy /= r; uoz /= r; }
      for (let i = 0; i < 19; i++) {
        let sx = x - CX[i], sy = y - CY[i], sz = z - CZ[i], di = i;
        if (sy < 0) { sy = -sy - 1; di = MY[di]; }
        if (sy >= ny || sz >= nz) { const cu = CX[i] * u0; f[i] = W[i] * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * u0 * u0); continue; }
        if (sz < 0) { f[i] = src[OPP[i] * n + cell] + 6 * W[i] * CX[i] * ug; continue; }
        if (sx < 0) { const cu = CX[i] * u0; f[i] = W[i] * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * u0 * u0); continue; }
        if (sx >= nx) { const cu = CX[i] * uox + CY[i] * uoy + CZ[i] * uoz; f[i] = W[i] * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * (uox * uox + uoy * uoy + uoz * uoz)); continue; }
        const sc = sx + nx * (sy + ny * sz), sf = flags[sc];
        if (sf !== 0) {
          const fo = src[OPP[i] * n + cell]; f[i] = fo;
          if (sf === 1 && measure) { const d = 2 * (fo - W[i]); fxs -= d * CX[i]; fys -= d * CY[i]; fzs -= d * CZ[i]; }
          continue;
        }
        f[i] = src[di * n + sc];
      }
      let rho = 0, mx = 0, my = 0, mz = 0;
      for (let i = 0; i < 19; i++) { rho += f[i]; mx += f[i] * CX[i]; my += f[i] * CY[i]; mz += f[i] * CZ[i]; }
      const ux = mx / rho, uy = my / rho, uz = mz / rho, uu = ux * ux + uy * uy + uz * uz;
      let pxx = 0, pyy = 0, pzz = 0, pxy = 0, pxz = 0, pyz = 0;
      for (let i = 0; i < 19; i++) {
        const cu = CX[i] * ux + CY[i] * uy + CZ[i] * uz;
        fe[i] = W[i] * rho * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * uu);
        const d = f[i] - fe[i];
        pxx += CX[i] * CX[i] * d; pyy += CY[i] * CY[i] * d; pzz += CZ[i] * CZ[i] * d; pxy += CX[i] * CY[i] * d; pxz += CX[i] * CZ[i] * d; pyz += CY[i] * CZ[i] * d;
      }
      const q = Math.sqrt(2 * (pxx * pxx + pyy * pyy + pzz * pzz + 2 * (pxy * pxy + pxz * pxz + pyz * pyz)));
      let tau = 0.5 * (this.tau0 + Math.sqrt(this.tau0 * this.tau0 + 18 * this.cs2 * q / rho));
      if (x >= sponge) { const r = (x - sponge) / (nx - sponge); tau += ((this.s as any).spongeStrength ?? 0.4) * r * r; }
      const om = 1 / tau;
      for (let i = 0; i < 19; i++) {
        const qp = (CX[i] * CX[i] - 1 / 3) * pxx + (CY[i] * CY[i] - 1 / 3) * pyy + (CZ[i] * CZ[i] - 1 / 3) * pzz + 2 * (CX[i] * CY[i] * pxy + CX[i] * CZ[i] * pxz + CY[i] * CZ[i] * pyz);
        dst[i * n + cell] = (this.s as any).bgk ? f[i] - om * (f[i] - fe[i]) : fe[i] + (1 - om) * W[i] * 4.5 * qp;
      }
    }
    this.a = dst; this.b = src;
    if (measure) this.force = [fxs, fys, fzs];
  }
}
