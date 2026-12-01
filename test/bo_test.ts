import { GP, lhs, mulberry32, proposeCandidates } from '../src/cfd/bo';
// Hartmann-like 4D smooth bowl + noise, and Branin 2D (minimise)
const branin = (u: number[]) => { const x = u[0] * 15 - 5, y = u[1] * 15; return (y - 5.1 / (4 * Math.PI ** 2) * x * x + 5 / Math.PI * x - 6) ** 2 + 10 * (1 - 1 / (8 * Math.PI)) * Math.cos(x) + 10; };
const bowl4 = (u: number[]) => u.reduce((s, v, i) => s + (i + 1) * (v - [0.2, 0.7, 0.4, 0.9][i]) ** 2, 0) + 0.3 * Math.sin(6 * u[0]) * Math.cos(5 * u[2]);
function run(f: (u: number[]) => number, d: number, budget: number, noise: number, seed: number) {
  const rnd = mulberry32(seed), nrnd = mulberry32(seed + 99);
  const noisy = (u: number[]) => f(u) + noise * (nrnd() - 0.5) * 2;
  const X = lhs(Math.max(5, 2 * d), d, rnd), y = X.map(noisy);
  const gp = new GP();
  while (X.length < budget) {
    gp.fit(X, y, rnd);
    const best = Math.min(...y), bx = X.filter((_, i) => y[i] <= best + 1e-12);
    const c = proposeCandidates(gp, best, bx, d, rnd, 1500)[0];
    X.push(c.x); y.push(noisy(c.x));
  }
  // report true value at the GP-recommended point (best posterior mean among evaluated)
  gp.fit(X, y, rnd);
  const rec = X.map((x) => [gp.predict(x)[0], x] as const).sort((a, b) => a[0] - b[0])[0][1];
  return f(rec as number[]);
}
function randomSearch(f: (u: number[]) => number, d: number, budget: number, seed: number) { const r = mulberry32(seed); let b = Infinity; for (let i = 0; i < budget; i++) b = Math.min(b, f(Array.from({ length: d }, () => r()))); return b; }
const t0 = Date.now();
for (const [name, f, d, opt] of [['branin', branin, 2, 0.398], ['bowl4', bowl4, 4, NaN]] as const) {
  const bo: number[] = [], rs: number[] = [];
  for (let s = 1; s <= 5; s++) { bo.push(run(f as any, d, 25, 0.05 * (name === 'branin' ? 10 : 1), s)); rs.push(randomSearch(f as any, d, 25, s)); }
  const m = (a: number[]) => (a.reduce((x, y) => x + y, 0) / a.length).toFixed(3);
  console.log(`${name}: BO(25 evals, noisy) true value mean ${m(bo)} | random search ${m(rs)} | optimum ${opt}`);
}
console.log('ms', Date.now() - t0);
