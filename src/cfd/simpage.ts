// Simulate page: single runs (baseline, noise, Ahmed, ranking gate) and the optimisation loop
// (propose -> geometry check -> CFD -> update Gaussian process -> repeat).
import { BYTES_PER_CELL, getDevice } from './lbm';
import { AHMED_REF, ahmedTunnel, noseTunnel, NOSE_DOMAIN, RESOLUTIONS, ResKey, Tunnel } from './voxel';
import { CaseResult, drawSlice, runCase } from './run';
import { GP, lhs, mulberry32, proposeCandidates } from './bo';
import { buildModel, Model } from '../geom';
import { Params } from '../params';

type Ctx = {
  getModel: () => Model;
  getParams: () => Params;
  setParams: (p: Params) => void;
  checksPass: (p: Params) => boolean;
  toast: (m: string) => void;
  saveZip: (name: string, files: { name: string; data: Uint8Array }[]) => void;
  stepFile: (m: Model) => string;
  paramsJson: (p: Params) => string;
};
type Row = CaseResult & { id: number; kind: 'shape' | 'noise' | 'ahmed' | 'variant'; res: ResKey; params?: Params; ref?: number; sw?: number };
type Evaluation = { i: number; phase: 'start' | 'search'; u: number[]; params: Params; r: CaseResult; J: number; pred?: [number, number] };

const VARS: { key: string; name: string; lo: number; hi: number; unit: string; on: boolean; domeOnly?: boolean }[] = [
  { key: 'Top_Fullness', name: 'Dome fullness', lo: 1.5, hi: 6, unit: '', on: true, domeOnly: true },
  { key: 'Nose_Tip_Length', name: 'Tip ahead of IA', lo: 45, hi: 160, unit: 'mm', on: true },
  { key: 'Nose_Tip_Y', name: 'Tip height', lo: 240, hi: 320, unit: 'mm', on: true },
  { key: 'Nose_Tip_HalfWidth', name: 'Tip half-width', lo: 20, hi: 120, unit: 'mm', on: true },
  { key: 'Nose_Cap_Exponent', name: 'Tip bluntness', lo: 1.8, hi: 3.2, unit: '', on: false },
];

const $ = (id: string) => document.getElementById(id)!;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const f2 = (v: number, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : '–');

export function initSim(ctx: Ctx) {
  let device: GPUDevice | null = null, maxBuffer = 0, busy = false, stop = false;
  let seq = 0, baseline: Row | null = null, noise: number | null = null;
  const rows: Row[] = [];
  let variants: Row[] = [];
  // optimisation state
  let evals: Evaluation[] = [], budget = 20, base: Params | null = null, active: typeof VARS = [], seed = 1;
  let insight: { ls: number[]; next?: { mu: number; sd: number; ei: number }; predBest?: { mu: number; sd: number; u: number[] } } | null = null;
  const feasCache = new Map<string, boolean>();

  const resSel = $('sim-res') as HTMLSelectElement, speedIn = $('sim-speed') as HTMLInputElement;
  const objSel = $('sim-obj') as HTMLSelectElement, wIn = $('sim-w') as HTMLInputElement, budIn = $('sim-budget') as HTMLInputElement;
  if (location.hash.includes('-test')) { const o = document.createElement('option'); o.value = 'test'; o.textContent = 'Test, 150 mm'; resSel.append(o); }

  // ---- variables table
  function renderVars() {
    const dome = ctx.getParams().Top_Dome >= 0.5;
    $('sim-vars').innerHTML = VARS.map((v, i) => {
      const dis = v.domeOnly && !dome;
      return `<div class="sv${dis ? ' off' : ''}"><label class="sv-n"><input type="checkbox" data-vi="${i}" ${v.on && !dis ? 'checked' : ''} ${dis ? 'disabled' : ''}><span>${esc(v.name)}<small translate="no">${v.key}</small></span></label>
        <span class="sv-r"><input type="number" inputmode="decimal" data-lo="${i}" value="${v.lo}" aria-label="${esc(v.name)} minimum" autocomplete="off"><span>–</span><input type="number" inputmode="decimal" data-hi="${i}" value="${v.hi}" aria-label="${esc(v.name)} maximum" autocomplete="off"><em>${v.unit}</em></span></div>`;
    }).join('');
  }
  $('sim-vars').addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.vi) VARS[+t.dataset.vi].on = t.checked;
    if (t.dataset.lo) VARS[+t.dataset.lo].lo = parseFloat(t.value);
    if (t.dataset.hi) VARS[+t.dataset.hi].hi = parseFloat(t.value);
  });
  renderVars();

  const estimate = () => {
    const m = ctx.getModel(), dx = RESOLUTIONS[resSel.value].dx, D = NOSE_DOMAIN;
    const len = D.upstream + (m.zTipOml - m.zcutMax) / 1000 + D.afterbody + D.downstream;
    const nx = Math.ceil(len / dx), cells = nx * Math.ceil(D.halfWidth / dx) * Math.ceil(D.height / dx);
    $('sim-est').textContent = `${(cells / 1e6).toFixed(1)} M cells, ${((cells * BYTES_PER_CELL) / 1048576).toFixed(0)} MB GPU memory, ${(Math.ceil((3 * nx) / 0.08) / 1000).toFixed(1)} k steps per run.`;
  };
  resSel.addEventListener('change', estimate);
  objSel.addEventListener('change', () => { ($('sim-wrow') as HTMLElement).hidden = objSel.value !== 'balanced'; });

  async function ensureDevice(cells: number) {
    const need = cells * 19 * 4;
    if (device && need <= maxBuffer) return device;
    const d = await getDevice(Math.max(need, 256 << 20));
    if ('error' in d) throw new Error(d.error);
    if (need > d.maxBuffer) throw new Error(`This resolution needs ${(need / 1048576).toFixed(0)} MB per buffer; your GPU allows ${(d.maxBuffer / 1048576).toFixed(0)} MB. Pick a coarser resolution.`);
    device = d.device; maxBuffer = Math.min(d.maxBuffer, Math.max(need, 256 << 20));
    device.lost.then(() => { device = null; });
    return device;
  }

  const dx = () => RESOLUTIONS[resSel.value].dx;
  const speed = () => Math.min(60, Math.max(5, parseFloat(speedIn.value) || 25));
  const lastShape = () => [...rows].reverse().find((r) => r.kind === 'shape' && !r.diverged) ?? null;

  function setBusy(b: boolean) {
    busy = b;
    document.querySelectorAll<HTMLButtonElement>('[data-sim]').forEach((x) => {
      const k = x.dataset.sim;
      x.disabled = b || ((k === 'baseline' || k === 'noise') && !lastShape()) || (k === 'continue' && !evals.length) || (k === 'apply' && !bestEval());
    });
    ($('sim-stop') as HTMLButtonElement).hidden = !b;
  }

  async function cfd(t: Tunnel, sp: number, label: string): Promise<CaseResult | null> {
    const dev = await ensureDevice(t.nx * t.ny * t.nz);
    const cv = $('sim-flow') as HTMLCanvasElement;
    const t0 = performance.now();
    const r = await runCase(dev, t, {
      speed: sp, shouldStop: () => stop,
      onProgress: (frac, slice, cda) => {
        ($('sim-bar') as HTMLElement).style.width = `${(frac * 100).toFixed(1)}%`;
        const el = (performance.now() - t0) / 1000, eta = frac > 0.02 ? el / frac - el : NaN;
        $('sim-status').textContent = `${label}: ${(frac * 100).toFixed(0)} %${Number.isFinite(eta) ? `, about ${Math.ceil(eta)} s left` : ''}${cda !== null ? `. Live CdA ${f2(cda)} m²` : ''}`;
        if (slice) drawSlice(cv, slice, t.nx, t.nz);
      },
    });
    if (stop) { $('sim-status').textContent = 'Stopped.'; return null; }
    $('sim-status').textContent = r.diverged ? `${label} became unstable.` : `${label}: ${r.steps.toLocaleString()} steps in ${r.seconds.toFixed(0)} s (${r.mlups < 10 ? r.mlups.toFixed(1) : r.mlups.toFixed(0)} MLUPS).`;
    return r;
  }

  async function single(t: Tunnel, kind: Row['kind'], sp: number, extra: Partial<Row> = {}) {
    const r = await cfd(t, sp, t.label);
    if (!r) return null;
    const row: Row = { ...r, id: ++seq, kind, res: resSel.value, ...extra };
    rows.push(row); renderRuns();
    return row;
  }

  async function guarded(fn: () => Promise<void>) {
    if (busy) return;
    stop = false; setBusy(true);
    try { await fn(); } catch (e) { $('sim-status').textContent = (e as Error).message; ctx.toast((e as Error).message); }
    finally { setBusy(false); }
  }

  // ---------- optimisation ----------
  const objective = (r: CaseResult) => {
    const w = Math.max(0, parseFloat(wIn.value) || 0);
    return objSel.value === 'drag' ? r.CdA : objSel.value === 'downforce' ? r.ClA : r.CdA + w * r.ClA;
  };
  const objLabel = () => (objSel.value === 'drag' ? 'CdA, m²' : objSel.value === 'downforce' ? 'ClA, m² (more negative = more downforce)' : `CdA + ${wIn.value}·ClA, m²`);
  const toParams = (u: number[]): Params => {
    const p = { ...base! };
    active.forEach((v, k) => { p[v.key] = v.lo + u[k] * (v.hi - v.lo); });
    return p;
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const feasible = async (u: number[]) => {
    const key = u.map((v) => v.toFixed(3)).join(',');
    if (!feasCache.has(key)) { await tick(); feasCache.set(key, ctx.checksPass(toParams(u))); }
    return feasCache.get(key)!;
  };
  const bestEval = () => evals.filter((e) => !e.r.diverged).sort((a, b) => a.J - b.J)[0] ?? null;

  async function evaluate(u: number[], phase: Evaluation['phase'], pred?: [number, number]) {
    const i = evals.length + 1;
    $('sim-cand').textContent = `Run ${i} of ${budget}: ` + active.map((v, k) => `${v.name} ${f2(v.lo + u[k] * (v.hi - v.lo), v.unit ? 0 : 2)}${v.unit ? ' ' + v.unit : ''}`).join(', ');
    const p = toParams(u);
    const r = await cfd(noseTunnel(buildModel(p), dx(), 0, `Run ${i}`), speed(), `Run ${i} of ${budget}`);
    if (!r) return false;
    evals.push({ i, phase, u, params: p, r, J: r.diverged ? NaN : objective(r), pred });
    renderOpt();
    return true;
  }

  async function loop() {
    const rnd = mulberry32(seed++);
    const d = active.length;
    const n0 = Math.min(budget, Math.max(4, 2 * d));
    if (!evals.length) {
      $('sim-phase').textContent = `Start set: ${n0} spread-out shapes (Latin hypercube), all passing the geometry checks.`;
      $('sim-status').textContent = 'Checking start shapes against the geometry rules…';
      const start: number[][] = [];
      for (const u of lhs(n0, d, rnd)) {
        if (stop) return;
        if (await feasible(u)) { start.push(u); continue; }
        for (let k = 0; k < 40; k++) { const v = Array.from({ length: d }, () => rnd()); if (await feasible(v)) { start.push(v); break; } }
      }
      if (!start.length) throw new Error('No shape in these ranges passes the geometry checks. Widen or move the ranges.');
      for (const u of start) { if (stop || evals.length >= budget) return; if (!(await evaluate(u, 'start'))) return; }
    }
    const gp = new GP();
    while (evals.length < budget && !stop) {
      const ok = evals.filter((e) => Number.isFinite(e.J));
      if (ok.length < 2) break;
      gp.fit(ok.map((e) => e.u), ok.map((e) => e.J), rnd);
      const best = Math.min(...ok.map((e) => e.J));
      const bestX = ok.filter((e) => e.J <= best + 1e-12).map((e) => e.u);
      $('sim-phase').textContent = 'Search: the model proposes the shape with the highest expected improvement that passes the geometry checks.';
      const cands = proposeCandidates(gp, best, bestX, d, rnd, 2500);
      let pick: (typeof cands)[number] | null = null, tries = 0;
      $('sim-status').textContent = 'Choosing the next shape…';
      for (const c of cands) { if (++tries > 60 || stop) break; if (await feasible(c.x)) { pick = c; break; } }
      if (!pick) { $('sim-phase').textContent = 'No feasible candidate found near the best shapes; try wider ranges.'; break; }
      // where the model currently believes the optimum is (lowest predicted mean)
      const pb = cands.reduce((a, c) => (c.mu < a.mu ? c : a), cands[0]);
      insight = { ls: gp.ls.slice(), next: { mu: pick.mu, sd: pick.sd, ei: pick.ei }, predBest: { mu: pb.mu, sd: pb.sd, u: pb.x } };
      renderInsight();
      if (!(await evaluate(pick.x, 'search', [pick.mu, pick.sd]))) return;
      renderInsight();
    }
    if (!stop) {
      const b = bestEval();
      $('sim-phase').textContent = b ? `Done. Best is run ${b.i}. Check it with Noise Test before trusting small gains.` : 'Done.';
    }
  }

  $('sim-start').addEventListener('click', () => guarded(async () => {
    const dome = ctx.getParams().Top_Dome >= 0.5;
    active = VARS.filter((v) => v.on && !(v.domeOnly && !dome) && v.hi > v.lo);
    if (!active.length) throw new Error('Pick at least one variable to optimise.');
    base = { ...ctx.getParams() };
    evals = []; feasCache.clear(); insight = null; renderInsight();
    budget = Math.max(active.length * 2 + 2, Math.min(200, parseInt(budIn.value, 10) || 20));
    $('sim-objlabel').textContent = objLabel();
    renderOpt();
    await loop();
  }));
  $('sim-continue').addEventListener('click', () => guarded(async () => { budget += 10; await loop(); }));
  $('sim-apply').addEventListener('click', () => {
    const b = bestEval(); if (!b) return;
    ctx.setParams({ ...ctx.getParams(), ...Object.fromEntries(active.map((v) => [v.key, b.params[v.key]])) });
    ctx.toast(`Run ${b.i} applied to the design`);
  });
  $('sim-stop').addEventListener('click', () => { stop = true; });

  // ---------- single runs ----------
  $('sim-run').addEventListener('click', () => guarded(async () => { await single(noseTunnel(ctx.getModel(), dx(), 0, 'Current shape'), 'shape', speed(), { params: { ...ctx.getParams() } }); }));
  $('sim-baseline').addEventListener('click', () => { const r = lastShape(); if (!r) return; baseline = r; renderRuns(); ctx.toast(`Baseline set: CdA ${f2(r.CdA)} m²`); });
  $('sim-noise').addEventListener('click', () => guarded(async () => {
    const ref = lastShape(); if (!ref) return;
    const h = RESOLUTIONS[ref.res].dx;
    const r = await single(noseTunnel(ref.params ? buildModel(ref.params) : ctx.getModel(), h, h / 2, 'Same shape, shifted ½ cell'), 'noise', ref.speed);
    if (r) { noise = Math.abs(r.CdA - ref.CdA); renderRuns(); renderOpt(); }
  }));
  $('sim-ahmed').addEventListener('click', () => guarded(async () => { for (const a of [25, 35]) { if (!(await single(ahmedTunnel(a, dx()), 'ahmed', 40, { ref: AHMED_REF[a] }))) return; } }));
  $('sim-rank').addEventListener('click', () => guarded(async () => {
    const p0 = ctx.getParams();
    const defs: [string, Partial<Params>][] = [
      ['V1 current', {}],
      [p0.Top_Dome >= 0.5 ? 'V2 fuller dome' : 'V2 higher tip', p0.Top_Dome >= 0.5 ? { Top_Fullness: Math.min(10, p0.Top_Fullness * 1.4) } : { Nose_Tip_Y: p0.Nose_Tip_Y + 25 }],
      ['V3 longer tip', { Nose_Tip_Length: Math.min(160, p0.Nose_Tip_Length + 50) }],
      ['V4 narrow tip', { Nose_Tip_HalfWidth: Math.max(0, p0.Nose_Tip_HalfWidth - 50) }],
      ['V5 lower tip', { Nose_Tip_Y: p0.Nose_Tip_Y - 30 }],
      ['V6 blunt cap', { Nose_Cap_Exponent: Math.min(4, p0.Nose_Cap_Exponent + 0.8) }],
    ];
    variants = [];
    for (const [name, delta] of defs) {
      const p = { ...p0, ...delta } as Params;
      const r = await single(noseTunnel(buildModel(p), dx(), 0, ctx.checksPass(p) ? name : `${name} (fails a check)`), 'variant', speed(), { params: p });
      if (!r) return;
      variants.push(r);
    }
    renderGate();
  }));
  $('sim-export').addEventListener('click', () => {
    if (!variants.length) return;
    const enc = new TextEncoder();
    const files = variants.flatMap((v, i) => [
      { name: `V${i + 1}/nose_cone.step`, data: enc.encode(ctx.stepFile(buildModel(v.params!))) },
      { name: `V${i + 1}/params.json`, data: enc.encode(ctx.paramsJson(v.params!)) },
    ]);
    files.push({ name: 'browser_results.csv', data: enc.encode(['variant,label,resolution_mm,speed_mps,CdA_m2,drag_N,downforce_N', ...variants.map((v, i) => `V${i + 1},"${v.label}",${(v.dx * 1000).toFixed(0)},${v.speed},${v.CdA.toFixed(5)},${v.drag.toFixed(2)},${(-v.lift).toFixed(2)}`)].join('\n')) });
    ctx.saveZip(`ranking_set_${new Date().toISOString().slice(0, 10)}.zip`, files);
  });
  $('sim-gate').addEventListener('input', (e) => { const t = e.target as HTMLInputElement; if (t.dataset.v) { variants[+t.dataset.v].sw = parseFloat(t.value); renderVerdict(); } });
  $('sim-evals').addEventListener('click', (e) => {
    const tr = (e.target as HTMLElement).closest('[data-ev]') as HTMLElement | null;
    if (!tr) return;
    const ev = evals[+tr.dataset.ev!];
    ctx.setParams({ ...ctx.getParams(), ...Object.fromEntries(active.map((v) => [v.key, ev.params[v.key]])) });
    ctx.toast(`Run ${ev.i} loaded into the design`);
  });

  // ---------- rendering ----------
  function renderOpt() {
    const b = bestEval();
    const sig = noise !== null ? 2 * noise : null;
    $('sim-best').innerHTML = b
      ? `<div class="sb-h"><b>Best: run ${b.i}</b><span class="num">${f2(b.J, 4)}</span></div>
         <dl>${active.map((v) => `<dt>${esc(v.name)}</dt><dd class="num">${f2(b.params[v.key], v.unit ? 0 : 2)} ${v.unit}</dd>`).join('')}
         <dt>CdA</dt><dd class="num">${f2(b.r.CdA)} m²</dd><dt>Drag</dt><dd class="num">${f2(b.r.drag, 1)} N</dd><dt>Downforce</dt><dd class="num">${f2(-b.r.lift, 1)} N</dd></dl>
         ${evals[0] ? `<p class="muted">vs run 1: ${b.J - evals[0].J >= 0 ? '+' : ''}${f2(b.J - evals[0].J, 4)}${sig !== null ? (Math.abs(b.J - evals[0].J) > sig ? ', beyond the noise floor' : ', within the noise floor') : '. Run the Noise Test to judge it'}.</p>` : ''}`
      : '<p class="muted">No runs yet. Pick variables and ranges, then start.</p>';
    $('sim-evals').innerHTML = evals.length ? evals.slice().reverse().map((e) => `<tr data-ev="${e.i - 1}" class="${b && e.i === b.i ? 'best' : ''}${e.r.diverged ? ' div' : ''}" title="Load into the design"><td class="n">${e.i}</td><td>${active.map((v) => f2(e.params[v.key], v.unit ? 0 : 1)).join(' · ')}<small>${e.phase === 'start' ? 'start set' : 'search'}</small></td><td class="n">${f2(e.r.CdA)}</td><td class="n">${f2(-e.r.lift, 0)}</td><td class="n">${f2(e.J, 4)}</td></tr>`).join('')
      : '<tr><td colspan="5" class="mute">Runs appear here.</td></tr>';
    $('sim-evhead').textContent = active.length ? active.map((v) => v.name).join(' · ') : 'Variables';
    drawChart();
    setBusy(busy);
  }

  function renderInsight() {
    const el = $('sim-insight');
    if (!insight) { el.innerHTML = '<p class="muted">After the start set, the model learns how each variable affects the goal and explains its next choice here.</p>'; return; }
    const inf = insight.ls.map((l) => 1 / l), mx = Math.max(...inf);
    const last = evals[evals.length - 1];
    const lastLine = last && last.pred ? `<p class="muted num">Run ${last.i}: model predicted ${f2(last.pred[0], 4)} ± ${f2(last.pred[1], 4)}, simulation gave ${f2(last.J, 4)}${Math.abs(last.J - last.pred[0]) <= 2 * last.pred[1] ? ' (inside the predicted range)' : ' (surprise: the model updates more here)'}.</p>` : '';
    el.innerHTML = `<h3 class="wt-h">What the model has learned</h3>
      <div class="inf">${active.map((v, k) => `<div class="inf-r"><span>${esc(v.name)}</span><span class="inf-bar"><i style="width:${((inf[k] / mx) * 100).toFixed(0)}%"></i></span></div>`).join('')}</div>
      <p class="muted">Longer bar: the goal reacts more strongly to that variable.</p>
      ${insight.next ? `<p class="muted num">Next shape: predicted ${f2(insight.next.mu, 4)} ± ${f2(insight.next.sd, 4)}. Chosen for its expected improvement, balancing a promising value against uncertainty.</p>` : ''}
      ${insight.predBest ? `<p class="muted num">Model’s current guess for the optimum: ${active.map((v, k) => `${v.name} ${f2(v.lo + insight!.predBest!.u[k] * (v.hi - v.lo), v.unit ? 0 : 2)}${v.unit ? ' ' + v.unit : ''}`).join(', ')} (predicted ${f2(insight.predBest.mu, 4)}).</p>` : ''}
      ${lastLine}`;
  }

  function drawChart() {
    const cv = $('sim-chart') as HTMLCanvasElement;
    const W = cv.clientWidth || 400, H = cv.clientHeight || 180, dpr = Math.min(2, devicePixelRatio || 1);
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const ok = evals.filter((e) => Number.isFinite(e.J));
    g.fillStyle = '#636B7B'; g.font = '12px Barlow, sans-serif';
    if (!ok.length) { g.fillText('Objective per run and best so far appear here.', 10, H / 2); return; }
    const ys = ok.map((e) => e.J), lo = Math.min(...ys), hi = Math.max(...ys), pad = (hi - lo) * 0.1 || Math.abs(hi) * 0.05 || 1e-3;
    const L = 52, R = 10, T = 10, B = 26, n = Math.max(budget, evals.length);
    const X = (i: number) => L + ((i - 1) / Math.max(1, n - 1)) * (W - L - R), Y = (v: number) => T + (1 - (v - (lo - pad)) / (hi - lo + 2 * pad)) * (H - T - B);
    g.strokeStyle = '#E3DED5'; g.lineWidth = 1;
    for (let k = 0; k <= 3; k++) { const v = lo - pad + ((hi - lo + 2 * pad) * k) / 3; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(W - R, Y(v)); g.stroke(); g.fillText(v.toFixed(3), 4, Y(v) + 4); }
    const n0 = evals.filter((e) => e.phase === 'start').length;
    if (n0) { g.fillStyle = 'rgba(236,232,224,.6)'; g.fillRect(L, T, X(n0 + 0.5) - L, H - T - B); g.fillStyle = '#636B7B'; g.fillText('start set', L + 4, H - 8); }
    if (noise !== null) { const b = Math.min(...ys); g.fillStyle = 'rgba(50,60,95,.08)'; g.fillRect(L, Y(b + 2 * noise), W - L - R, Y(b - 2 * noise) - Y(b + 2 * noise)); }
    let best = Infinity; g.strokeStyle = '#323C5F'; g.lineWidth = 2; g.beginPath();
    ok.forEach((e, k) => { best = Math.min(best, e.J); k ? g.lineTo(X(e.i), Y(best)) : g.moveTo(X(e.i), Y(best)); });
    g.stroke();
    for (const e of ok) { g.fillStyle = e.phase === 'start' ? '#9AA1AD' : '#3F51A3'; g.beginPath(); g.arc(X(e.i), Y(e.J), 3.5, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = '#636B7B'; g.fillText(`run ${n}`, W - R - 34, H - 8);
  }

  function renderRuns() {
    const sig = (d: number) => noise !== null && Math.abs(d) > 2 * noise;
    $('sim-rows').innerHTML = rows.length ? rows.slice().reverse().map((r) => {
      const d = baseline && r !== baseline && r.kind !== 'ahmed' ? r.CdA - baseline.CdA : null;
      const delta = d === null ? (r === baseline ? '<span class="tag">baseline</span>' : '') : `<span class="${noise === null ? '' : sig(d) ? (d < 0 ? 'good' : 'bad') : 'mute'}">${d > 0 ? '+' : ''}${f2(d)}</span>`;
      const main = r.kind === 'ahmed' ? `Cd ${f2(r.Cd ?? NaN)} <span class="mute">vs ${r.ref}</span>` : f2(r.CdA);
      return `<tr${r.diverged ? ' class="div"' : ''}><td>${esc(r.label)}<small>${(r.dx * 1000).toFixed(0)} mm, ${r.speed} m/s</small></td><td class="n">${main}</td><td class="n">${r.kind === 'ahmed' ? '' : f2(-r.lift, 0)}</td><td class="n">${delta}</td></tr>`;
    }).join('') : '<tr><td colspan="4" class="mute">Single runs appear here.</td></tr>';
    $('sim-noiseinfo').textContent = noise === null ? 'Noise Test: reruns the last shape shifted half a cell. Deltas under twice that are not meaningful.' : `Noise floor ±${f2(noise)} m². Deltas beyond ±${f2(2 * noise)} m² are coloured.`;
    const ah = rows.filter((r) => r.kind === 'ahmed');
    const a25 = [...ah].reverse().find((r) => r.label.includes('25')), a35 = [...ah].reverse().find((r) => r.label.includes('35'));
    $('sim-ahmedinfo').textContent = a25 && a35 ? `Ahmed: 25° Cd ${f2(a25.Cd!)} (ref 0.285), 35° Cd ${f2(a35.Cd!)} (ref 0.257). Ranking ${a25.Cd! > a35.Cd! ? 'correct' : 'wrong'}.` : '';
    setBusy(busy);
  }

  function renderGate() {
    $('sim-gatebox').hidden = !variants.length;
    $('sim-gate').innerHTML = variants.map((v, i) => `<label class="grow2"><span>${esc(v.label)}<small>browser CdA ${f2(v.CdA)} m²</small></span><span class="pin"><input type="number" inputmode="decimal" step="0.1" data-v="${i}" name="sw${i}" autocomplete="off" placeholder="SW drag"><span class="unit">N</span></span></label>`).join('');
    renderVerdict();
  }
  function renderVerdict() {
    const el = $('sim-verdict');
    if (!(variants.length >= 3 && variants.every((v) => Number.isFinite(v.sw)))) { el.className = 'verdict warn'; el.textContent = 'Enter the SolidWorks drag for every variant.'; return; }
    const rank = (a: number[]) => { const r = new Array(a.length); a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]).forEach(([, i], k) => (r[i] = k + 1)); return r as number[]; };
    const rb = rank(variants.map((v) => v.CdA)), rs = rank(variants.map((v) => v.sw!)), n = variants.length;
    const rho = 1 - (6 * rb.reduce((s, r, i) => s + (r - rs[i]) ** 2, 0)) / (n * (n * n - 1));
    const top = (r: number[]) => r.map((v, i) => [v, i]).filter(([v]) => v <= 2).map(([, i]) => i).sort().join(',');
    const pass = rho >= 0.8 && top(rb) === top(rs);
    el.className = 'verdict ' + (pass ? 'ok' : 'fail');
    el.textContent = `${pass ? 'Gate passed' : 'Gate failed'}: Spearman ρ = ${rho.toFixed(2)} (needs ≥ 0.80), top two ${top(rb) === top(rs) ? 'match' : 'differ'}.`;
  }

  return {
    onShow() { renderVars(); estimate(); renderOpt(); renderRuns(); renderInsight(); },
  };
}
