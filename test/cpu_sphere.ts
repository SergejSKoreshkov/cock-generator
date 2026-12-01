import { CpuSim } from '../src/cfd/cpu';
const D = +(process.argv[2] ?? 12), Re = +(process.argv[3] ?? 100), u0 = 0.05;
const nx = Math.round(D * 8), ny = Math.round(D * 2), nz = Math.round(D * 4);
const flags = new Uint32Array(nx * ny * nz);
const cx = D * 2.5, cy = -0.5, cz = nz / 2; let solid = 0;
for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
  if ((i + 0.5 - cx) ** 2 + (j - cy) ** 2 + (k + 0.5 - cz) ** 2 <= (D / 2) ** 2) { flags[i + nx * (j + ny * k)] = 1; solid++; }
}
const nu = u0 * D / Re;
const sim = new CpuSim({ nx, ny, nz, flags, u0, groundSpeed: u0, nuLattice: nu, smagorinsky: Re > 1000 ? 0.17 : 0 });
const ft = nx / u0, total = Math.ceil(2.5 * ft); const hist: number[] = [];
const A = Math.PI * D * D / 4;
for (let s = 0; s < total; s++) {
  if (s % 20 === 0) { const r = Math.min(1, s / (0.6 * ft)); const u = u0 * r * r * (3 - 2 * r); sim.setInflow(u, u); }
  const m = s % 20 === 19; sim.step(m);
  if (m) hist.push(2 * sim.force[0] / (0.5 * u0 * u0 * A)); // half-model doubled
}
const last = hist.slice(-Math.floor(hist.length / 2.5)); const k = Math.floor(hist.length/8); console.log('trace', [1,2,3,4,5,6,7,8].map(i=>hist[i*k-1]?.toFixed(3)).join(' '));
console.log(`sphere D=${D} Re=${Re} cells=${nx*ny*nz} Cd=${(last.reduce((a,b)=>a+b,0)/last.length).toFixed(3)} min/max ${Math.min(...last).toFixed(3)}/${Math.max(...last).toFixed(3)}`);
