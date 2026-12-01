import { CpuSim } from '../src/cfd/cpu';
import { ahmedTunnel } from '../src/cfd/voxel';
import { NU_AIR, U_LATTICE } from '../src/cfd/run';
const dx = +(process.argv[2] ?? 0.04), ftN = +(process.argv[3] ?? 3), speed = 40;
for (const ang of [25, 35]) {
  const t = ahmedTunnel(ang, dx);
  const u0 = U_LATTICE, sim = new CpuSim({ nx: t.nx, ny: t.ny, nz: t.nz, flags: t.flags, u0, groundSpeed: 0, nuLattice: NU_AIR * u0 / (speed * dx) });
  const ft = Math.ceil(t.nx / u0), total = Math.ceil(ftN * ft), conv = 4 * dx * dx / (u0 * u0);
  const t0 = Date.now(); const hist: number[] = [];
  for (let s = 0; s < total; s++) {
    if (s % 20 === 0) { const r = Math.min(1, s / (0.6 * ft)); sim.setInflow(u0 * r * r * (3 - 2 * r), 0); }
    const m = s % 20 === 19; sim.step(m);
    if (m) hist.push(sim.force[0] * conv / t.refArea!);
  }
  const last = hist.slice(-Math.floor(hist.length * 1.2 / ftN));
  const mean = last.reduce((a, b) => a + b, 0) / last.length;
  const k = Math.floor(hist.length / 8);
  console.log(`Ahmed ${ang} dx=${dx} cells=${t.nx * t.ny * t.nz} steps=${total} Cd=${mean.toFixed(3)} trace=${[1,2,3,4,5,6,7,8].map(i => hist[Math.min(hist.length-1, i * k - 1)]?.toFixed(3)).join(' ')} ${((Date.now() - t0) / 1000).toFixed(0)}s ${(t.nx*t.ny*t.nz*total/((Date.now()-t0)/1000)/1e6).toFixed(1)} MLUPS`);
}
