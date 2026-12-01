// Bayesian optimisation: Gaussian process (Matérn 5/2, per-variable length scales, noise nugget)
// with expected improvement. Inputs live in the unit cube; outputs are standardised internally.

export type Rng = () => number;
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Latin hypercube sample of n points in [0,1]^d. */
export function lhs(n: number, d: number, rnd: Rng): number[][] {
  const pts = Array.from({ length: n }, () => new Array(d).fill(0));
  for (let k = 0; k < d; k++) {
    const perm = [...Array(n).keys()];
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
    for (let i = 0; i < n; i++) pts[i][k] = (perm[i] + rnd()) / n;
  }
  return pts;
}

function matern52(a: number[], b: number[], ls: number[]): number {
  let r2 = 0;
  for (let k = 0; k < a.length; k++) { const d = (a[k] - b[k]) / ls[k]; r2 += d * d; }
  const r = Math.sqrt(5 * r2);
  return (1 + r + (5 * r2) / 3) * Math.exp(-r);
}

function cholesky(A: number[][]): number[][] | null {
  const n = A.length, L = A.map(() => new Array(n).fill(0));
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = A[i][j];
    for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
    if (i === j) { if (s <= 1e-12) return null; L[i][i] = Math.sqrt(s); } else L[i][j] = s / L[j][j];
  }
  return L;
}
const fwd = (L: number[][], b: number[]) => { const y = b.slice(); for (let i = 0; i < y.length; i++) { for (let k = 0; k < i; k++) y[i] -= L[i][k] * y[k]; y[i] /= L[i][i]; } return y; };
const bwd = (L: number[][], y: number[]) => { const x = y.slice(); for (let i = x.length - 1; i >= 0; i--) { for (let k = i + 1; k < x.length; k++) x[i] -= L[k][i] * x[k]; x[i] /= L[i][i]; } return x; };

export class GP {
  X: number[][] = []; y: number[] = [];
  ls: number[] = []; noise = 1e-3;
  private mu = 0; private sd = 1; private L: number[][] = []; private alpha: number[] = [];

  fit(X: number[][], yRaw: number[], rnd: Rng) {
    this.X = X; const n = X.length, d = X[0].length;
    this.mu = yRaw.reduce((s, v) => s + v, 0) / n;
    this.sd = Math.sqrt(yRaw.reduce((s, v) => s + (v - this.mu) ** 2, 0) / Math.max(1, n - 1)) || 1;
    this.y = yRaw.map((v) => (v - this.mu) / this.sd);
    // hyper-parameters: random search on the log marginal likelihood
    let best = -Infinity, bestLs = new Array(d).fill(0.3), bestNoise = 1e-2;
    for (let t = 0; t < 120; t++) {
      const ls = t === 0 ? new Array(d).fill(0.3) : Array.from({ length: d }, () => Math.exp(Math.log(0.05) + rnd() * (Math.log(3) - Math.log(0.05))));
      const noise = t === 0 ? 1e-2 : Math.exp(Math.log(1e-4) + rnd() * (Math.log(0.3) - Math.log(1e-4)));
      const ll = this.logLik(ls, noise);
      if (ll > best) { best = ll; bestLs = ls; bestNoise = noise; }
    }
    this.ls = bestLs; this.noise = bestNoise;
    const K = this.kmat(bestLs, bestNoise);
    this.L = cholesky(K) ?? cholesky(this.kmat(bestLs, bestNoise + 1e-2))!;
    this.alpha = bwd(this.L, fwd(this.L, this.y));
  }

  private kmat(ls: number[], noise: number) {
    const n = this.X.length;
    return this.X.map((a, i) => this.X.map((b, j) => matern52(a, b, ls) + (i === j ? noise + 1e-8 : 0)));
  }
  private logLik(ls: number[], noise: number): number {
    const L = cholesky(this.kmat(ls, noise));
    if (!L) return -Infinity;
    const a = bwd(L, fwd(L, this.y));
    let ld = 0; for (let i = 0; i < L.length; i++) ld += Math.log(L[i][i]);
    return -0.5 * this.y.reduce((s, v, i) => s + v * a[i], 0) - ld;
  }

  /** Posterior mean and std-dev in original units. */
  predict(x: number[]): [number, number] {
    const k = this.X.map((b) => matern52(x, b, this.ls));
    const m = k.reduce((s, v, i) => s + v * this.alpha[i], 0);
    const v = fwd(this.L, k);
    const s2 = Math.max(1e-12, 1 - v.reduce((s, q) => s + q * q, 0));
    return [this.mu + m * this.sd, Math.sqrt(s2) * this.sd];
  }
}

const SQ2 = Math.SQRT2;
function erf(x: number) { const t = 1 / (1 + 0.3275911 * Math.abs(x)); const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; }
const Phi = (z: number) => 0.5 * (1 + erf(z / SQ2));
const phi = (z: number) => Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);

/** Expected improvement for minimisation. */
export function expectedImprovement(mu: number, sd: number, best: number, xi = 0.01): number {
  if (sd < 1e-12) return 0;
  const imp = best - mu - xi, z = imp / sd;
  return imp * Phi(z) + sd * phi(z);
}

/** Candidates sorted by EI (best first): random pool plus local perturbations of the best points. */
export function proposeCandidates(gp: GP, best: number, bestX: number[][], d: number, rnd: Rng, pool = 3000): { x: number[]; ei: number; mu: number; sd: number }[] {
  const cands: number[][] = [];
  for (let i = 0; i < pool; i++) cands.push(Array.from({ length: d }, () => rnd()));
  for (const b of bestX) for (let i = 0; i < 200; i++) cands.push(b.map((v) => Math.min(1, Math.max(0, v + (rnd() - 0.5) * 0.15))));
  const out = cands.map((x) => { const [mu, sd] = gp.predict(x); return { x, mu, sd, ei: expectedImprovement(mu, sd, best, 0.01 * Math.abs(best || 1)) }; });
  return out.sort((a, b) => b.ei - a.ei);
}
