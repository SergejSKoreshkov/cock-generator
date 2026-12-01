import { CpuSim } from '../src/cfd/cpu';
import { noseTunnel } from '../src/cfd/voxel';
import { NU_AIR, U_LATTICE, RHO_AIR } from '../src/cfd/run';
import { buildModel } from '../src/geom';
import { defaultParams } from '../src/params';
import { FITTED_DEFAULTS } from '../src/defaults_fit';
const dx = +(process.argv[2] ?? 0.05), which = process.argv[3] ?? 'base', speed = 25;
const p: any = { ...defaultParams(), ...FITTED_DEFAULTS };
if (which === 'narrow') p.Nose_Tip_HalfWidth = 45;
if (which === 'long') p.Nose_Tip_Length = 125;
const t = noseTunnel(buildModel(p), dx, 0, which);
const u0 = U_LATTICE, sim = new CpuSim({ nx: t.nx, ny: t.ny, nz: t.nz, flags: t.flags, u0, groundSpeed: u0, nuLattice: NU_AIR * u0 / (speed * dx) });
const ft = Math.ceil(t.nx / u0), total = Math.ceil(3 * ft), conv = 4 * dx * dx / (u0 * u0); const h: number[] = [], hl: number[] = [];
for (let s = 0; s < total; s++) {
  if (s % 20 === 0) { const r = Math.min(1, s / (0.6 * ft)); const u = u0 * r * r * (3 - 2 * r); sim.setInflow(u, u); }
  const m = s % 20 === 19; sim.step(m); if (m) { h.push(sim.force[0] * conv); hl.push(sim.force[2] * conv); }
}
const n = Math.floor(h.length * 1.2 / 3), mean = (a: number[]) => a.slice(-n).reduce((x, y) => x + y, 0) / n, k = Math.floor(h.length / 8);
const q = 0.5 * RHO_AIR * speed * speed;
console.log(`${which} dx=${dx} cells=${t.nx * t.ny * t.nz} CdA=${mean(h).toFixed(4)} m2 drag=${(mean(h) * q).toFixed(1)} N lift=${(mean(hl) * q).toFixed(1)} N trace ${[1,2,3,4,5,6,7,8].map(i => h[i*k-1]?.toFixed(3)).join(' ')}`);
