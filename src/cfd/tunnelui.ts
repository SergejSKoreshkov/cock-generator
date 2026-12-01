// Wind Tunnel tab: run cases on the GPU, baseline/deltas, half-cell noise test, Ahmed check,
// 6-variant ranking set and the SolidWorks ranking gate (Spearman rho >= 0.8, same top two).
import { BYTES_PER_CELL, getDevice } from './lbm';
import { AHMED_REF, ahmedTunnel, noseTunnel, NOSE_DOMAIN, RESOLUTIONS, ResKey, Tunnel } from './voxel';
import { CaseResult, drawSlice, runCase } from './run';
import { buildModel, Model } from '../geom';
import { Params } from '../params';

type Ctx = {
  getModel: () => Model;
  getParams: () => Params;
  checksPass: (p: Params) => boolean;
  toast: (m: string) => void;
  saveZip: (name: string, files: { name: string; data: Uint8Array }[]) => void;
  stepFile: (m: Model) => string;
  paramsJson: (p: Params) => string;
};

type Row = CaseResult & { id: number; kind: 'shape' | 'noise' | 'ahmed' | 'variant'; res: ResKey; params?: Params; ref?: number; sw?: number };

const $ = (id: string) => document.getElementById(id)!;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const f2 = (v: number, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : '–');

export function initTunnel(ctx: Ctx) {
  let device: GPUDevice | null = null, maxBuffer = 0, busy = false, stop = false;
  let seq = 0, baseline: Row | null = null, noise: number | null = null;
  const rows: Row[] = [];
  let variants: Row[] = [];

  const resSel = $('wt-res') as HTMLSelectElement, speedIn = $('wt-speed') as HTMLInputElement;
  if (location.hash === '#wt-test') { const o = document.createElement('option'); o.value = 'test'; o.textContent = 'Test, 90 mm'; resSel.append(o); }
  const estimate = () => {
    const m = ctx.getModel(), dx = RESOLUTIONS[resSel.value as ResKey].dx, D = NOSE_DOMAIN;
    const len = D.upstream + (m.zTipOml - m.zcutMax) / 1000 + D.afterbody + D.downstream;
    const cells = Math.ceil(len / dx) * Math.ceil(D.halfWidth / dx) * Math.ceil(D.height / dx);
    const mb = (cells * BYTES_PER_CELL) / 1048576;
    const steps = Math.ceil(3 * Math.ceil(len / dx) / 0.08);
    $('wt-est').textContent = `${(cells / 1e6).toFixed(1)} M cells, ${mb.toFixed(0)} MB GPU memory, ${(steps / 1000).toFixed(1)} k steps. ${Math.round(1 / dx)} cells per metre.`;
  };
  resSel.addEventListener('change', estimate); estimate();

  async function ensureDevice(cells: number) {
    const need = cells * 19 * 4;
    if (device && need <= maxBuffer) return device;
    const d = await getDevice(Math.max(need, 256 << 20));
    if ('error' in d) throw new Error(d.error);
    device = d.device; maxBuffer = Math.min(d.maxBuffer, Math.max(need, 256 << 20));
    device.lost.then(() => { device = null; });
    if (need > d.maxBuffer) throw new Error(`This resolution needs ${(need / 1048576).toFixed(0)} MB per buffer; your GPU allows ${(d.maxBuffer / 1048576).toFixed(0)} MB. Pick a coarser resolution.`);
    return device;
  }

  function setBusy(b: boolean) {
    busy = b;
    document.querySelectorAll<HTMLButtonElement>('[data-wt]').forEach((x) => (x.disabled = b || (x.dataset.wt === 'baseline' && !lastShape()) || (x.dataset.wt === 'noise' && !lastShape())));
    ($('wt-stop') as HTMLButtonElement).hidden = !b;
  }
  const lastShape = () => [...rows].reverse().find((r) => r.kind === 'shape' && !r.diverged) ?? null;

  async function runOne(t: Tunnel, kind: Row['kind'], speed: number, extra: Partial<Row> = {}): Promise<Row | null> {
    const dev = await ensureDevice(t.nx * t.ny * t.nz);
    const cv = $('wt-flow') as HTMLCanvasElement;
    $('wt-prog').hidden = false;
    const t0 = performance.now();
    const r = await runCase(dev, t, {
      speed,
      shouldStop: () => stop,
      onProgress: (frac, slice, cda) => {
        ($('wt-bar') as HTMLElement).style.width = `${(frac * 100).toFixed(1)}%`;
        const el = (performance.now() - t0) / 1000, eta = frac > 0.02 ? el / frac - el : NaN;
        $('wt-status').textContent = `${t.label}: ${(frac * 100).toFixed(0)} %${Number.isFinite(eta) ? `, about ${Math.ceil(eta)} s left` : ''}${cda !== null ? `. Live CdA ${f2(cda)} m²` : ''}`;
        if (slice) drawSlice(cv, slice, t.nx, t.nz);
      },
    });
    if (stop) { $('wt-status').textContent = 'Stopped.'; return null; }
    const row: Row = { ...r, id: ++seq, kind, res: resSel.value as ResKey, ...extra };
    rows.push(row);
    $('wt-status').textContent = r.diverged
      ? `${t.label} became unstable. Try a finer resolution or a lower speed.`
      : `${t.label}: ${r.steps.toLocaleString()} steps in ${r.seconds.toFixed(0)} s (${r.mlups < 10 ? r.mlups.toFixed(1) : r.mlups.toFixed(0)} MLUPS).`;
    render();
    return row;
  }

  async function guarded(fn: () => Promise<void>) {
    if (busy) return;
    stop = false; setBusy(true);
    try { await fn(); } catch (e) { $('wt-status').textContent = (e as Error).message; ctx.toast((e as Error).message); }
    finally { setBusy(false); }
  }

  const dx = () => RESOLUTIONS[resSel.value as ResKey].dx;
  const speed = () => Math.min(60, Math.max(5, parseFloat(speedIn.value) || 25));

  // ---- actions
  $('wt-run').addEventListener('click', () => guarded(async () => {
    const p = { ...ctx.getParams() };
    await runOne(noseTunnel(ctx.getModel(), dx(), 0, 'Current shape'), 'shape', speed(), { params: p });
  }));
  $('wt-baseline').addEventListener('click', () => {
    const r = lastShape(); if (!r) return;
    baseline = r; render(); ctx.toast(`Baseline set: CdA ${f2(r.CdA)} m²`);
  });
  $('wt-noise').addEventListener('click', () => guarded(async () => {
    const ref = lastShape(); if (!ref) return;
    const m = ref.params ? buildModel(ref.params) : ctx.getModel();
    const r = await runOne(noseTunnel(m, RESOLUTIONS[ref.res].dx, RESOLUTIONS[ref.res].dx / 2, 'Same shape, shifted ½ cell'), 'noise', ref.speed);
    if (r) { noise = Math.abs(r.CdA - ref.CdA); render(); }
  }));
  $('wt-ahmed').addEventListener('click', () => guarded(async () => {
    for (const a of [25, 35]) { const r = await runOne(ahmedTunnel(a, dx()), 'ahmed', 40, { ref: AHMED_REF[a] }); if (!r) return; }
  }));
  $('wt-rank').addEventListener('click', () => guarded(async () => {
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
      const label = ctx.checksPass(p) ? name : `${name} (fails a check)`;
      const r = await runOne(noseTunnel(buildModel(p), dx(), 0, label), 'variant', speed(), { params: p });
      if (!r) return;
      variants.push(r);
    }
    renderGate();
  }));
  $('wt-stop').addEventListener('click', () => { stop = true; });
  $('wt-export').addEventListener('click', () => {
    if (!variants.length) return;
    const enc = new TextEncoder();
    const files = variants.flatMap((v, i) => [
      { name: `V${i + 1}/nose_cone.step`, data: enc.encode(ctx.stepFile(buildModel(v.params!))) },
      { name: `V${i + 1}/params.json`, data: enc.encode(ctx.paramsJson(v.params!)) },
    ]);
    const csv = ['variant,label,resolution_mm,speed_mps,CdA_m2,drag_N,lift_N,scatter_CdA', ...variants.map((v, i) => `V${i + 1},"${v.label}",${(v.dx * 1000).toFixed(0)},${v.speed},${v.CdA.toFixed(5)},${v.drag.toFixed(2)},${v.lift.toFixed(2)},${v.scatter.toFixed(5)}`)].join('\n');
    files.push({ name: 'browser_results.csv', data: enc.encode(csv) });
    files.push({ name: 'README.txt', data: enc.encode('Ranking gate\n1. Run each V*/nose_cone.step in SolidWorks Flow Simulation with the same speed, moving ground and a 1 m afterbody behind the cut plane.\n2. Enter the drag of each variant in the generator (Wind Tunnel tab).\n3. Gate passes when Spearman rho >= 0.8 and the two lowest-drag variants match.\n') });
    ctx.saveZip(`ranking_set_${new Date().toISOString().slice(0, 10)}.zip`, files);
  });
  $('wt-gate').addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (!t.dataset.v) return;
    variants[+t.dataset.v].sw = parseFloat(t.value);
    renderVerdict();
  });

  // ---- rendering
  function render() {
    const sig = (d: number) => noise !== null && Math.abs(d) > 2 * noise;
    $('wt-rows').innerHTML = rows.length ? rows.slice().reverse().map((r) => {
      const d = baseline && r !== baseline && r.kind !== 'ahmed' ? r.CdA - baseline.CdA : null;
      const delta = d === null ? (r === baseline ? '<span class="tag">baseline</span>' : '') : `<span class="${noise === null ? '' : sig(d) ? (d < 0 ? 'good' : 'bad') : 'mute'}">${d > 0 ? '+' : ''}${f2(d)}</span>`;
      const main = r.kind === 'ahmed' ? `Cd ${f2(r.Cd ?? NaN)} <span class="mute">vs ${r.ref}</span>` : `${f2(r.CdA)}`;
      return `<tr${r.diverged ? ' class="div"' : ''}><td>${esc(r.label)}<small>${(r.dx * 1000).toFixed(0)} mm, ${r.speed} m/s</small></td><td class="n">${main}</td><td class="n">${r.kind === 'ahmed' ? '' : f2(r.drag, 1)}</td><td class="n">${r.kind === 'ahmed' ? '' : f2(-r.lift, 1)}</td><td class="n">${delta}</td></tr>`;
    }).join('') : '<tr><td colspan="5" class="mute">No runs yet. Start with Run Current Shape.</td></tr>';
    $('wt-noiseinfo').textContent = noise === null
      ? 'Run the noise test once per resolution: deltas smaller than twice the noise are not trustworthy.'
      : `Noise floor ±${f2(noise)} m² (half-cell shift). Deltas beyond ±${f2(2 * noise)} m² are coloured.`;
    const ah = rows.filter((r) => r.kind === 'ahmed');
    const a25 = [...ah].reverse().find((r) => r.label.includes('25')), a35 = [...ah].reverse().find((r) => r.label.includes('35'));
    $('wt-ahmedinfo').textContent = a25 && a35
      ? `Ahmed check: 25° Cd ${f2(a25.Cd!)} (ref 0.285), 35° Cd ${f2(a35.Cd!)} (ref 0.257). Ranking ${a25.Cd! > a35.Cd! ? 'correct' : 'wrong'}: 25° should have more drag.`
      : '';
    setBusy(busy);
  }

  function renderGate() {
    $('wt-gatebox').hidden = !variants.length;
    $('wt-gate').innerHTML = variants.map((v, i) => `<label class="grow2"><span>${esc(v.label)}<small>browser CdA ${f2(v.CdA)} m², drag ${f2(v.drag, 1)} N</small></span><span class="pin"><input type="number" inputmode="decimal" step="0.1" data-v="${i}" name="sw${i}" autocomplete="off" placeholder="SW drag"><span class="unit">N</span></span></label>`).join('');
    renderVerdict();
  }

  function renderVerdict() {
    const ok = variants.length >= 3 && variants.every((v) => Number.isFinite(v.sw));
    const el = $('wt-verdict');
    if (!ok) { el.className = 'verdict warn'; el.textContent = 'Enter the SolidWorks drag for every variant.'; return; }
    const rank = (a: number[]) => { const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const r = new Array(a.length); idx.forEach(([, i], k) => (r[i] = k + 1)); return r; };
    const rb = rank(variants.map((v) => v.CdA)), rs = rank(variants.map((v) => v.sw!));
    const n = variants.length, d2 = rb.reduce((s, r, i) => s + (r - rs[i]) ** 2, 0);
    const rho = 1 - (6 * d2) / (n * (n * n - 1));
    const top = (r: number[]) => r.map((v, i) => [v, i]).filter(([v]) => v <= 2).map(([, i]) => i).sort().join(',');
    const topOk = top(rb) === top(rs);
    const pass = rho >= 0.8 && topOk;
    el.className = 'verdict ' + (pass ? 'ok' : 'fail');
    el.textContent = `${pass ? 'Gate passed' : 'Gate failed'}: Spearman ρ = ${rho.toFixed(2)} (needs ≥ 0.80), top two ${topOk ? 'match' : 'differ'}. ${pass ? 'The browser tunnel ranks these shapes like SolidWorks.' : 'Don’t trust browser rankings at this resolution; try Fine or rely on SolidWorks.'}`;
  }

  render();
}
