import { CpuSim } from '../src/cfd/cpu';
const a = 8, u0 = 0.08, Re = +(process.argv[3] ?? 1e5), bgk = process.argv[4] === 'bgk';
const nx = 128, ny = 20, nz = 40; const flags = new Uint32Array(nx * ny * nz);
const gap = +(process.argv[2] ?? 25);
for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++)
  if (i >= 24 && i < 24 + a && j < a / 2 && k >= gap && k < gap + a) flags[i + nx * (j + ny * k)] = 1;
const sim = new CpuSim({ nx, ny, nz, flags, u0, groundSpeed: u0, nuLattice: u0 * a / Re, smagorinsky: Re > 1000 ? +(process.argv[5] ?? 0.17) : 0, bgk } as any);
const ft = nx / u0, total = Math.ceil(3 * ft); const hist: number[] = [];
for (let s = 0; s < total; s++) {
  if (s % 20 === 0) { const r = Math.min(1, s / (0.6 * ft)); const u = u0 * r * r * (3 - 2 * r); sim.setInflow(u, u); }
  const m = s % 20 === 19; sim.step(m);
  if (m) hist.push(2 * sim.force[0] / (0.5 * u0 * u0 * a * a));
}
const last = hist.slice(-Math.floor(hist.length * 1.2 / 3)); const k = Math.floor(hist.length / 8);
console.log(`cube a=${a} gap=${gap} Re=${Re} ${bgk ? 'BGK' : 'reg'} Cs=${process.argv[5] ?? 0.17} Cd=${(last.reduce((x, y) => x + y, 0) / last.length).toFixed(3)} trace ${[1,2,3,4,5,6,7,8].map(i => hist[i*k-1]?.toFixed(2)).join(' ')}`);
