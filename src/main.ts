import { buildModel, fullPolygon, Model, V2 } from './geom';
import { alignOnIA, embeddedFrame, iaPoints, Mesh, parseSTL, sliceMesh, Slices } from './frame';
import { FRAME_NAME } from './frame_data';
import { FITTED_DEFAULTS } from './defaults_fit';
import { ALL_PARAMS, BH_FIELDS, BH_IDS, BhId, clampParam, defaultParams, GLOBAL_PARAMS, Params } from './params';
import { fitAll, fitSection, signedDist, Spot, validate, Validation } from './validate';
import { paramsJson, stepFile, stlBinary } from './export';
import { makeZip } from './zip';
import { vbaMacro } from './vba';
import { initSim } from './cfd/simpage';
import { Viewer } from './viewer';
import { Axis, closest, Seg, sliceGrid, sliceMeshAxis } from './slice';
import type { V3 } from './geom';

declare global { interface Window { claude?: { use: (n: string) => Promise<any> } } }

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const fmt = (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '–');
const STORE = 'fs-nose-gen-v3'; // v2: monotone loft + refitted defaults (older saves ignored)

// ---------- state ----------
let P: Params = { ...defaultParams(), ...FITTED_DEFAULTS };
try { const s = localStorage.getItem(STORE); if (s) { const o = JSON.parse(s); for (const k of Object.keys(P)) if (typeof o[k] === 'number') P[k] = o[k]; } } catch { /* no storage */ }
let frame: Mesh = embeddedFrame(FRAME_NAME);
let slices: Slices = sliceMesh(frame);
let model: Model = buildModel(P);
let val: Validation | null = null;
let curBh: BhId = 'BH1';
let inspZ = P.BH3_Z;
let inspAxis: 'z' | Axis = 'z';
let inspX = 0, inspY = 280;

const viewer = new Viewer($('viewport'));
viewer.setFrame(frame);

// ---------- parameter panel ----------
const NAMES: Record<string, string> = {
  Clearance_IML: 'Target clearance', Clearance_Min: 'Minimum allowed clearance', Wall_Thickness: 'Wall thickness',
  Top_Dome: 'Top guide', Top_Fullness: 'Dome fullness', Floor_Y: 'Floor height',
  Nose_Min_R_OML: 'Minimum nose radius', Nose_Tip_Length: 'Tip ahead of IA', Nose_Tip_Y: 'Tip height',
  Nose_Tip_HalfWidth: 'Tip half-width', Nose_Cap_Exponent: 'Tip bluntness',
  Cutout_Z: 'Cut plane position', Cutout_Tilt: 'Cut plane tilt', Cutout_Pivot_Y: 'Tilt pivot height',
  IA_Front_Z: 'Front face position', IA_Length: 'Length', IA_Width: 'Width', IA_Y_Bottom: 'Bottom height', IA_Height: 'Height',
  Z: 'Position', Y_Bottom: 'Bottom height', Y_Top: 'Top height', HalfW_Bottom: 'Half-width at bottom', HalfW_Peak: 'Half-width at knee',
  Peak_Y: 'Knee height', HalfW_Top: 'Half-width at top', R_Bottom: 'Bottom corner radius', R_Top: 'Top corner radius', R_Peak: 'Knee blend radius',
};
const nameOf = (key: string) => NAMES[key] ?? NAMES[key.replace(/^BH\d_/, '')] ?? key;
function row(key: string, _label: string, unit: string, help: string, step: number) {
  const lab = `<span class="plab"><b>${esc(nameOf(key))}</b><span class="id" translate="no">${esc(key)}</span></span>`;
  const hp = `<span class="help">${esc(help)}</span>`;
  if (key === 'Top_Dome') return `<label class="prow" for="in-Top_Dome">${lab}<span class="pin"><select data-k="Top_Dome" id="in-Top_Dome" name="Top_Dome"><option value="1">Smooth dome</option><option value="0">Through bulkheads</option></select></span>${hp}</label>`;
  return `<label class="prow" id="row-${key}" for="in-${key}">${lab}<span class="pin"><input type="number" inputmode="decimal" step="${step}" data-k="${key}" id="in-${key}" name="${key}" autocomplete="off" spellcheck="false"><span class="unit">${esc(unit)}</span></span><span class="drv" hidden></span>${hp}</label>`;
}
function renderParams() {
  const groups: Record<string, string> = {};
  for (const d of GLOBAL_PARAMS) groups[d.group] = (groups[d.group] ?? '') + row(d.key, d.key, d.unit, d.help, d.step);
  const sec = (title: string, body: string, open = true) => `<details class="pgroup" ${open ? 'open' : ''}><summary>${esc(title)}</summary><div class="pbody">${body}</div></details>`;
  const bhTabs = BH_IDS.map((id) => `<button class="tab" data-bh="${id}" aria-pressed="${id === curBh}">${id}</button>`).join('');
  const bhBodies = BH_IDS.map((id) =>
    `<div class="bhbody" data-bhb="${id}" ${id === curBh ? '' : 'hidden'}>${BH_FIELDS.map(([f, help, , , step]) => row(`${id}_${f}`, `${id}_${f}`, 'mm', help, step)).join('')}
     <button class="btn small" data-fit="${id}">Fit ${id} to Frame</button></div>`).join('');
  $('params').innerHTML =
    sec('Global', groups['Global']) +
    sec('Guide curves', groups['Guides'] + `<p class="ghelp"><i class="k-top">Top guide</i> runs along the centreline to the tip: a smooth dome, or a spline through each bulkhead top.</p><p class="ghelp"><i class="k-floor">Floor guide</i> is flat from the hoop to the front bulkhead, then curves up to the tip.</p><p class="ghelp"><i class="k-side">Side guides</i> follow the bottom and top of each side wall, mirrored left and right.</p>`) +
    sec('Nose', groups['Nose']) +
    sec('Bulkheads', `<div class="tabs" role="group" aria-label="Bulkhead">${bhTabs}</div>${bhBodies}`) +
    sec('Front Hoop cut', groups['Cutout']) +
    sec('Impact attenuator', groups['Impact attenuator'], false);
  syncInputs();
}
function syncInputs() {
  const front = BH_IDS.reduce((a, b) => (P[`${b}_Z`] > P[`${a}_Z`] ? b : a));
  for (const d of ALL_PARAMS) {
    const el = document.getElementById(`in-${d.key}`) as HTMLInputElement | null;
    if (!el) continue;
    const rear = BH_IDS.reduce((a, b) => (P[`${b}_Z`] < P[`${a}_Z`] ? b : a));
    const domeTop = P.Top_Dome >= 0.5 && /_Y_Top$/.test(d.key) && !d.key.startsWith(front) && !d.key.startsWith(rear);
    const driven = (/_Y_Bottom$/.test(d.key) && !d.key.startsWith(front)) || domeTop;
    el.disabled = driven;
    const rowEl = el.closest('label');
    rowEl?.classList.toggle('driven', driven);
    rowEl?.removeAttribute('title');
    const note = rowEl?.querySelector('.drv') as HTMLElement | null;
    if (note) { note.hidden = !driven; note.textContent = domeTop ? 'Set by the dome top guide' : driven ? 'Set by the floor height' : ''; }
    const shown = domeTop ? model.domeTop(P[d.key.replace('_Y_Top', '_Z')]) : driven ? P.Floor_Y : P[d.key];
    if (document.activeElement !== el) el.value = d.key === 'Top_Dome' ? String(P.Top_Dome >= 0.5 ? 1 : 0) : String(Math.round(shown * 10) / 10);
  }
}
$('params').addEventListener('input', (e) => {
  const t = e.target as HTMLInputElement;
  if (!t.dataset.k) return;
  const v = parseFloat(t.value);
  if (!Number.isFinite(v)) return;
  P[t.dataset.k] = clampParam(t.dataset.k, v);
  schedule();
});
$('params').addEventListener('keydown', (e) => {
  const t = e.target as HTMLInputElement;
  if (!t.dataset.k || t.type !== 'number' || !e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  e.preventDefault();
  const st = parseFloat(t.step) || 1;
  P[t.dataset.k] = clampParam(t.dataset.k, P[t.dataset.k] + (e.key === 'ArrowUp' ? 10 : -10) * st);
  t.value = String(P[t.dataset.k]); schedule();
});
$('params').addEventListener('change', (e) => { const t = e.target as HTMLInputElement; if (t.dataset.k) { t.value = String(P[t.dataset.k]); } });
$('params').addEventListener('click', (e) => {
  const t = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null;
  if (!t) return;
  if (t.dataset.bh) {
    curBh = t.dataset.bh as BhId;
    document.querySelectorAll<HTMLButtonElement>('.tab').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.bh === curBh)));
    document.querySelectorAll<HTMLElement>('.bhbody').forEach((b) => (b.hidden = b.dataset.bhb !== curBh));
    inspZ = P[`${curBh}_Z`]; updateInspector();
  }
  if (t.dataset.fit) {
    const f = fitSection(P, slices, t.dataset.fit as BhId);
    if (f) { pushUndo(); Object.assign(P, f); syncInputs(); rebuild(); toast(`${t.dataset.fit} fitted to frame`); }
    else toast(`No frame or IA at ${t.dataset.fit}_Z`);
  }
});

// ---------- shape presets (title bar) ----------
function syncPreset() { document.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.preset === 'ref') === (P.Top_Dome >= 0.5)))); }
document.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((t) => t.addEventListener('click', () => {
  pushUndo();
  if (t.dataset.preset === 'ref') { P.Top_Dome = 1; P.Nose_Tip_HalfWidth = 95; } else { P.Top_Dome = 0; P.Nose_Tip_HalfWidth = 45; }
  syncPreset();
  setState('Fitting…', 'warn');
  setTimeout(() => { const r = fitAll(P, slices, buildModel); P = r.p; syncInputs(); rebuild(); viewer.frameModel(model); toast(t.dataset.preset === 'ref' ? 'Reference shape fitted to the frame' : 'Tight shape fitted to the frame'); }, 20);
}));
function setState(text: string, cls: 'ok' | 'warn' | 'fail') {
  $('vstate').textContent = text; $('verdict').className = 'verdict ' + cls;
  const sb = $('sb-state'); sb.textContent = text; sb.className = cls === 'fail' ? 'bad' : cls;
}

// ---------- undo ----------
const undo: Params[] = [];
function pushUndo() { undo.push({ ...P }); if (undo.length > 30) undo.shift(); $('undo').toggleAttribute('disabled', false); }
$('undo').addEventListener('click', () => { const u = undo.pop(); if (u) { P = u; syncInputs(); rebuild(); } $('undo').toggleAttribute('disabled', undo.length === 0); });

// ---------- rebuild ----------
let tm = 0, tv = 0;
function schedule() { clearTimeout(tm); tm = window.setTimeout(rebuild, 40); }
function rebuild() {
  model = buildModel(P);
  syncInputs();
  viewer.update(model, P, val?.heat?.length === model.rows * model.M ? val.heat : null, val?.spots ?? []);
  updateInspector();
  clearTimeout(tv);
  setState('Checking…', 'warn');
  tv = window.setTimeout(() => {
    val = validate(model, P, slices);
    viewer.update(model, P, val.heat, val.spots);
    renderValidation();
    updateInspector();
    try { localStorage.setItem(STORE, JSON.stringify(P)); } catch { /* ignore */ }
  }, 120);
}

// ---------- validation panel ----------
function icon(state: 'ok' | 'warn' | 'fail') {
  const d = state === 'ok' ? 'M3 8.5l3 3 7-7' : state === 'warn' ? 'M8 2.5v6.5M8 12.5v.5' : 'M4 4l8 8M12 4l-8 8';
  return `<svg class="ic ${state}" viewBox="0 0 16 16" aria-hidden="true"><path d="${d}"/></svg>`;
}
function check(state: 'ok' | 'warn' | 'fail', title: string, detail: string, z?: number) {
  const tag = z !== undefined ? `button class="chk link" data-z="${z}"` : 'div class="chk"';
  return `<${tag}>${icon(state)}<span><span class="ct">${esc(title)}</span><span class="cd">${esc(detail)}</span></span></${tag.split(' ')[0]}>`;
}
function renderValidation() {
  if (!val) return;
  const v = val, c = P.Clearance_Min;
  const st = (d: number | undefined) => (d === undefined ? 'warn' : d < 0 ? 'fail' : d < c ? 'warn' : 'ok');
  const fm = v.frameMin, im = v.iaMin, rm = v.radiusMin;
  const items: string[] = [];
  items.push(check(v.intersections ? 'fail' : 'ok', 'Intersections', v.intersections ? `${v.intersections} frame or IA points poke through the inner surface. Run Fit to Frame.` : 'None. Frame and IA are fully inside.'));
  items.push(check(st(fm?.d), 'Clearance to frame', fm ? `Min ${fmt(fm.d)} mm at Z ${fmt(fm.z, 0)}, Y ${fmt(fm.y, 0)}, X ±${fmt(fm.x, 0)}.` : 'No frame inside the nose.', fm?.z));
  items.push(check(st(im?.d), 'Clearance to impact attenuator', im ? `Min ${fmt(im.d)} mm at Z ${fmt(im.z, 0)}, Y ${fmt(im.y, 0)}, X ±${fmt(im.x, 0)}.` : 'IA is outside the nose.', im?.z));
  items.push(check(!rm ? 'warn' : rm.r >= P.Nose_Min_R_OML ? 'ok' : 'fail', 'Nose radius, forward-facing',
    rm ? `Min ${fmt(rm.r)} mm, needs ${P.Nose_Min_R_OML} mm. At Z ${fmt(rm.z, 0)}, Y ${fmt(rm.y, 0)}, X ±${fmt(rm.x, 0)}.` : 'Not evaluated.', rm?.z));
  items.push(check('ok', 'Nose cap tangency', 'Tangent (G1) by construction at the front section.'));
  items.push(check(v.symmetry < 1e-9 ? 'ok' : 'fail', 'Symmetry', `Centreline offset ${v.symmetry.toExponential(1)} mm. Left half is an exact mirror.`));
  items.push(check(v.floorDev < 1e-6 ? 'ok' : 'warn', 'Flat floor', `Flat at Y ${fmt(P.Floor_Y)} from Z ${fmt(model.zcutMax, 0)} to ${fmt(model.floorEndZ, 0)}, deviation ${v.floorDev.toFixed(4)} mm.`));
  items.push(check('ok', 'Section topology', `4 sections with identical topology (${model.M} points, 7 pieces).`));
  const hard = model.notes.filter((n) => !/R_(Bottom|Top|Peak) clamped/.test(n));
  items.push(check(hard.length ? 'warn' : 'ok', 'Parameter guards', model.notes.length ? `Geometry valid. Auto-adjusted: ${model.notes.join('; ')}.` : 'no values clamped'));
  const fails = items.filter((s) => s.includes('ic fail')).length, warns = items.filter((s) => s.includes('ic warn')).length;
  setState(fails ? `${fails} check${fails > 1 ? 's' : ''} failing` : warns ? `${warns} warning${warns > 1 ? 's' : ''}` : 'All checks pass', fails ? 'fail' : warns ? 'warn' : 'ok');
  const sbv = (id: string, val: string, cls: string) => { const e = $(id); e.textContent = val; e.className = 'num ' + cls; };
  sbv('sb-clear', fm ? `${fmt(fm.d)} mm` : '–', fm ? (fm.d < 0 ? 'bad' : fm.d < c ? 'warn' : 'ok') : '');
  sbv('sb-ia', im ? `${fmt(im.d)} mm` : '–', im ? (im.d < 0 ? 'bad' : im.d < c ? 'warn' : 'ok') : '');
  sbv('sb-r', rm ? `R ${fmt(rm.r)} mm` : '–', rm ? (rm.r >= P.Nose_Min_R_OML ? 'ok' : 'bad') : '');
  sbv('sb-len', `${fmt(model.zTipOml - model.zcutMax, 0)} mm`, '');
  $('tb-wall').textContent = `${fmt(P.Wall_Thickness)} mm carbon`;
  $('checks').innerHTML = items.join('');
  $('spots').innerHTML = v.spots.length
    ? v.spots.map((s: Spot) => `<button class="spot" data-z="${s.z}"><span>Z ${fmt(s.z, 0)}</span><span>${s.src}</span><span class="${s.d < 0 ? 'neg' : ''}">${fmt(s.d)} mm</span></button>`).join('')
    : '<p class="muted">Nothing within 2 mm of the minimum clearance.</p>';
  $('spotcnt').textContent = v.spots.length ? ` ${v.spots.length}` : '';
  $('stats').textContent = `Tip at Z ${fmt(model.zTipOml, 0)}, cap ${fmt(model.L + P.Wall_Thickness, 0)} mm long.`;
}
document.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('[data-z]') as HTMLElement | null;
  if (b && b.dataset.z) {
    inspZ = +b.dataset.z;
    if (inspAxis !== 'z') { inspAxis = 'z'; document.querySelectorAll<HTMLButtonElement>('[data-axis]').forEach((o) => o.setAttribute('aria-pressed', String(o.dataset.axis === 'z'))); }
    updateInspector(); $('insp').scrollIntoView({ block: 'nearest' }); }
});

// ---------- results tabs ----------
function showTab(id: 'checks' | 'spots' | 'export') {
  for (const k of ['checks', 'spots', 'export']) {
    $(`t-${k}`).setAttribute('aria-selected', String(k === id));
    $(`p-${k}`).hidden = k !== id;
  }
}
for (const k of ['checks', 'spots', 'export'] as const) $(`t-${k}`).addEventListener('click', () => showTab(k));
$('t-checks').parentElement!.addEventListener('keydown', (e) => {
  const order = ['checks', 'spots', 'export'] as const;
  const cur = order.findIndex((k) => $(`t-${k}`).getAttribute('aria-selected') === 'true');
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const nx = order[(cur + (e.key === 'ArrowRight' ? 1 : order.length - 1)) % order.length];
  showTab(nx); $(`t-${nx}`).focus();
});

// ---------- section inspector (2D) ----------
const cv = $('inspc') as HTMLCanvasElement;
function canvasCtx() {
  const W = cv.clientWidth || 300, H = cv.clientHeight || 260, dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  return { g, W, H };
}
function updateInspector() { if (inspAxis === 'z') drawZ(); else drawXY(inspAxis); }

function drawZ() {
  const zMin = Math.ceil(model.zcutMax), zMax = Math.floor(model.z1 + model.L);
  const sl = $('zs') as HTMLInputElement;
  sl.min = String(zMin); sl.max = String(zMax);
  inspZ = Math.min(zMax, Math.max(zMin, inspZ));
  sl.value = String(inspZ);
  $('zv').textContent = `Z ${fmt(inspZ, 0)}`;
  $('zslabel').textContent = 'Position along the car';
  $('bhjump').innerHTML = model.sections.map((s) => `<button class="chip" data-z="${s.z}">${s.id} <span class="num">${fmt(s.z, 0)}</span></button>`).join('') + `<button class="chip" data-z="${zMax - 2}">Tip</button>`;
  const half = model.sectionAtZ(inspZ);
  const poly = half ? fullPolygon(half) : null;
  viewer.showZ(poly as [number, number][] | null, inspZ);
  const { g, W, H } = canvasCtx();
  const k = Math.round((inspZ - slices.z0) / slices.dz);
  const fpts = k >= 0 && k < slices.n ? slices.pts[k] : new Float32Array();
  const ia = iaPoints(P, inspZ);
  let x0 = -350, x1 = 350, y0 = 50, y1 = 720;
  if (poly) { const xs = poly.map((q) => q[0]), ys = poly.map((q) => q[1]); x1 = Math.max(...xs) + 30; x0 = -x1; y0 = Math.min(...ys) - 30; y1 = Math.max(...ys) + 30; }
  const s = Math.min((W - 20) / (x1 - x0), (H - 20) / (y1 - y0));
  const ox = W / 2, oy = H / 2 + ((y0 + y1) / 2) * s;
  const X = (x: number) => ox + x * s, Y = (y: number) => oy - y * s;
  g.strokeStyle = '#CFC9BE'; g.lineWidth = 1; g.setLineDash([3, 4]);
  g.beginPath(); g.moveTo(X(0), 0); g.lineTo(X(0), H); g.stroke(); g.setLineDash([]);
  if (poly) {
    g.beginPath(); poly.forEach((q, i) => (i ? g.lineTo(X(q[0]), Y(q[1])) : g.moveTo(X(q[0]), Y(q[1])))); g.closePath();
    g.fillStyle = 'rgba(74,82,91,0.10)'; g.fill(); g.strokeStyle = '#2C3345'; g.lineWidth = 2; g.stroke();
  }
  let dmin = Infinity, at: V2 | null = null;
  const dot = (x: number, y: number, col: string) => { g.fillStyle = col; g.fillRect(X(x) - 1.5, Y(y) - 1.5, 3, 3); g.fillRect(X(-x) - 1.5, Y(y) - 1.5, 3, 3); };
  for (let i = 0; i < fpts.length; i += 2) {
    dot(fpts[i], fpts[i + 1], '#2C6AA6');
    if (poly) { const d = signedDist(fpts[i], fpts[i + 1], poly); if (d < dmin) { dmin = d; at = [fpts[i], fpts[i + 1]]; } }
  }
  for (let i = 0; i < ia.length; i += 2) {
    dot(ia[i], ia[i + 1], '#B7791F');
    if (poly) { const d = signedDist(ia[i], ia[i + 1], poly); if (d < dmin) { dmin = d; at = [ia[i], ia[i + 1]]; } }
  }
  if (at) { g.strokeStyle = dmin < P.Clearance_Min ? '#C21A32' : '#1E7F4F'; g.lineWidth = 2; g.beginPath(); g.arc(X(at[0]), Y(at[1]), 9, 0, Math.PI * 2); g.stroke(); }
  $('zinfo').textContent = poly
    ? `${Number.isFinite(dmin) ? `Clearance ${fmt(dmin)} mm` : 'No frame here'}. Inner width ${fmt(2 * Math.max(...poly.map((q) => q[0])), 0)} mm, height ${fmt(Math.max(...poly.map((q) => q[1])) - Math.min(...poly.map((q) => q[1])), 0)} mm.`
    : 'Outside the nose.';
}

function drawXY(axis: Axis) {
  // extents of the IML in X and Y
  let wMax = 0, yLo = Infinity, yHi = -Infinity;
  for (const r of model.iml) for (const q of r) { wMax = Math.max(wMax, q[0]); yLo = Math.min(yLo, q[1]); yHi = Math.max(yHi, q[1]); }
  const sl = $('zs') as HTMLInputElement;
  const lo = axis === 'x' ? 0 : Math.ceil(yLo + 1), hi = axis === 'x' ? Math.floor(wMax - 1) : Math.floor(yHi - 1);
  sl.min = String(lo); sl.max = String(hi);
  let k = axis === 'x' ? inspX : inspY;
  k = Math.min(hi, Math.max(lo, k));
  if (axis === 'x') inspX = k; else inspY = k;
  sl.value = String(k);
  $('zv').textContent = axis === 'x' ? `X ±${fmt(k, 0)}` : `Y ${fmt(k, 0)}`;
  $('zslabel').textContent = axis === 'x' ? 'Offset from the centreline (side profile)' : 'Height above ground (plan view)';
  const chip = (v: number, label: string) => `<button class="chip" data-k="${v}">${label}</button>`;
  $('bhjump').innerHTML = axis === 'x'
    ? chip(0, 'Centreline') + chip(Math.round(model.tipHW), 'Tip edge') + chip(Math.round(P.IA_Width / 2), 'IA side') + chip(Math.round(wMax * 0.85), 'Side wall')
    : chip(Math.round(P.Floor_Y + 10), 'Floor') + chip(Math.round(P.IA_Y_Bottom + P.IA_Height / 2), 'IA centre') + chip(Math.round(model.tipY), 'Tip line') + chip(Math.round(yHi - 15), 'Top');
  // slices
  const seg3: V3[] = [];
  const iml = sliceGrid(model.iml, axis, k, seg3);
  const oml = sliceGrid(model.oml, axis, k);
  const fr = sliceMeshAxis(frame, axis, k).filter((s) => Math.max(s[0], s[2]) > model.zcutMax - 60);
  viewer.showSegs(seg3);
  // IA rectangle in this plane
  const iaIn = axis === 'x' ? Math.abs(k) <= P.IA_Width / 2 : k >= P.IA_Y_Bottom && k <= P.IA_Y_Bottom + P.IA_Height;
  const iaSeg: Seg[] = [];
  if (iaIn) {
    const z0 = P.IA_Front_Z - P.IA_Length, z1 = P.IA_Front_Z;
    const [v0, v1] = axis === 'x' ? [P.IA_Y_Bottom, P.IA_Y_Bottom + P.IA_Height] : [-P.IA_Width / 2, P.IA_Width / 2];
    iaSeg.push([z0, v0, z1, v0], [z1, v0, z1, v1], [z1, v1, z0, v1], [z0, v1, z0, v0]);
  }
  // view box: Z horizontal (nose to the right), v vertical
  const { g, W, H } = canvasCtx();
  const u0 = model.zcutMax - 40, u1 = model.zTipOml + 40;
  const [v0, v1] = axis === 'x' ? [Math.min(0, yLo - 30), yHi + 40] : [-wMax - 30, wMax + 30];
  const s = Math.min((W - 20) / (u1 - u0), (H - 20) / (v1 - v0));
  const ox = (W - (u1 - u0) * s) / 2, oy = (H + (v1 - v0) * s) / 2;
  const U = (u: number) => ox + (u - u0) * s, V = (v: number) => oy - (v - v0) * s;
  // ground / centreline, bulkhead stations
  g.lineWidth = 1; g.strokeStyle = '#CFC9BE'; g.setLineDash([3, 4]);
  g.beginPath();
  if (axis === 'x') { g.moveTo(0, V(0)); g.lineTo(W, V(0)); } else { g.moveTo(0, V(0)); g.lineTo(W, V(0)); }
  g.stroke();
  g.fillStyle = '#636B7B'; g.font = '11px Barlow, sans-serif';
  for (const sc of model.sections) {
    g.beginPath(); g.moveTo(U(sc.z), 0); g.lineTo(U(sc.z), H); g.stroke();
    g.fillText(sc.id, U(sc.z) + 3, 12);
  }
  g.setLineDash([]);
  const draw = (segs: Seg[], col: string, w: number) => {
    g.strokeStyle = col; g.lineWidth = w; g.beginPath();
    for (const q of segs) { g.moveTo(U(q[0]), V(q[1])); g.lineTo(U(q[2]), V(q[3])); }
    g.stroke();
  };
  draw(oml, '#9AA1AD', 1.2);
  draw(iml, '#2C3345', 2);
  draw(fr, '#2C6AA6', 1.4);
  draw(iaSeg, '#B7791F', 1.6);
  const c = closest([...fr, ...iaSeg], iml);
  if (c) { g.strokeStyle = c.d < P.Clearance_Min ? '#C21A32' : '#1E7F4F'; g.lineWidth = 2; g.beginPath(); g.arc(U(c.u), V(c.v), 9, 0, Math.PI * 2); g.stroke(); }
  g.fillStyle = '#636B7B'; g.fillText(axis === 'x' ? 'Side profile, nose to the right' : 'Plan view, nose to the right', 6, H - 6);
  $('zinfo').textContent = !iml.length
    ? 'This plane misses the nose.'
    : c ? `Closest approach in this plane ${fmt(c.d)} mm at Z ${fmt(c.u, 0)}. Grey line is the outer skin.` : 'No frame or IA in this plane. Grey line is the outer skin.';
}

document.querySelectorAll<HTMLButtonElement>('[data-axis]').forEach((b) => b.addEventListener('click', () => {
  inspAxis = b.dataset.axis as 'z' | Axis;
  document.querySelectorAll<HTMLButtonElement>('[data-axis]').forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
  updateInspector();
}));
$('bhjump').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('[data-k]') as HTMLElement | null;
  if (!b) return;
  if (inspAxis === 'x') inspX = +b.dataset.k!; else if (inspAxis === 'y') inspY = +b.dataset.k!;
  updateInspector();
});
$('zs').addEventListener('input', (e) => {
  const v = +(e.target as HTMLInputElement).value;
  if (inspAxis === 'z') inspZ = v; else if (inspAxis === 'x') inspX = v; else inspY = v;
  updateInspector();
});
new ResizeObserver(() => updateInspector()).observe(cv);

// ---------- view controls ----------
document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => b.addEventListener('click', () => {
  viewer.frameModel(model, b.dataset.view as any);
  document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
}));
for (const k of ['frame', 'heat', 'iml', 'xray', 'guides'] as const) {
  const el = $(`opt-${k}`) as HTMLInputElement;
  el.checked = viewer.opts[k];
  el.addEventListener('change', () => { viewer.opts[k] = el.checked; if (k === 'heat' || k === 'xray' || k === 'guides') viewer.update(model, P, val?.heat ?? null, val?.spots ?? []); else viewer.applyOpts(); });
}

// ---------- header actions ----------
$('fitall').addEventListener('click', () => {
  pushUndo();
  setState('Fitting…', 'warn');
  setTimeout(() => {
    const r = fitAll(P, slices, buildModel);
    P = r.p; syncInputs(); rebuild();
    toast(r.ok ? `Fitted all bulkheads (${r.iterations} loft passes)` : 'Fit stopped after 120 passes — check tight spots');
  }, 20);
});
$('reset').addEventListener('click', () => { pushUndo(); P = { ...defaultParams(), ...FITTED_DEFAULTS }; syncInputs(); rebuild(); viewer.frameModel(model); toast('Defaults restored'); });

$('frameFile').addEventListener('change', async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  try {
    let m = parseSTL(await f.arrayBuffer(), f.name.replace(/\.stl$/i, ''));
    const a = alignOnIA(m, P);
    m = a.mesh;
    frame = m; slices = sliceMesh(frame); viewer.setFrame(frame);
    $('framename').textContent = frame.name;
    $('framealign').textContent = a.found ? 'Aligned on the IA block' : 'IA not found, used as-is';
    rebuild();
    toast(a.found ? 'Frame loaded and aligned on the IA block' : 'Frame loaded — no IA block found, coordinates used as-is');
  } catch (err) { toast('Could not read STL: ' + (err as Error).message); }
  (e.target as HTMLInputElement).value = '';
});
$('jsonFile').addEventListener('change', async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  try {
    const o = JSON.parse(await f.text());
    const src = o.params ?? o;
    pushUndo();
    for (const k of Object.keys(P)) if (typeof src[k] === 'number') P[k] = clampParam(k, src[k]);
    syncInputs(); rebuild(); toast('Parameters imported');
  } catch { toast('Not a valid parameters file'); }
  (e.target as HTMLInputElement).value = '';
});

// ---------- exports ----------
let downloads: any = null;
const stamp = () => new Date().toISOString().slice(0, 10);
async function save(filename: string, data: Uint8Array | string) {
  if (!downloads) { toast('Downloads are not available in this view'); return; }
  try { await downloads.save({ filename, data }); toast(`Saved ${filename}`); }
  catch (err: any) { toast(err?.code === 'declined' ? 'Download cancelled' : `Download failed (${err?.code ?? 'error'})`); }
}
$('dlzip').addEventListener('click', () => {
  const enc = new TextEncoder();
  const zip = makeZip([
    { name: 'nose_cone.step', data: enc.encode(stepFile(model)) },
    { name: 'nose_cone_OML.stl', data: new Uint8Array(stlBinary(model, 'oml')) },
    { name: 'nose_cone_IML.stl', data: new Uint8Array(stlBinary(model, 'iml')) },
    { name: 'nose_cone_params.json', data: enc.encode(paramsJson(P, frame.name)) },
    { name: 'nose_cone_macro.bas', data: enc.encode(vbaMacro(model, P, frame.name)) },
  ]);
  save(`nose_cone_${stamp()}.zip`, zip);
});
$('dljson').addEventListener('click', () => save(`nose_cone_params_${stamp()}.json`, paramsJson(P, frame.name)));
$('copymacro').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(vbaMacro(model, P, frame.name)); toast('Macro copied: paste into Tools > Macro > New in SolidWorks'); } catch { toast('Clipboard not available'); }
});
$('dlmacro').addEventListener('click', () => save(`nose_cone_macro_${stamp()}.txt`, vbaMacro(model, P, frame.name)));
$('copyjson').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(paramsJson(P, frame.name)); toast('Parameters copied'); } catch { toast('Clipboard not available'); }
});

// ---------- simulate page ----------
const sim = initSim({
  getModel: () => model,
  getParams: () => P,
  setParams: (p) => { pushUndo(); P = { ...p }; syncInputs(); rebuild(); },
  checksPass: (p) => {
    const m = buildModel(p), v = validate(m, p, slices, false, false);
    return v.intersections === 0 && (!v.radiusMin || v.radiusMin.r >= p.Nose_Min_R_OML);
  },
  toast: (m) => toast(m),
  saveZip: (name, files) => save(name, makeZip(files)),
  stepFile: (m) => stepFile(m),
  paramsJson: (p) => paramsJson(p, frame.name),
});
function showPage(pg: 'design' | 'simulate') {
  $('page-design').hidden = pg !== 'design';
  $('page-sim').hidden = pg !== 'simulate';
  document.querySelectorAll<HTMLButtonElement>('[data-page]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.page === pg)));
  viewer.active = pg === 'design';
  if (pg === 'simulate') sim.onShow(); else viewer.resize();
  try { history.replaceState(null, '', pg === 'simulate' ? '#simulate' : '#design'); } catch { /* sandboxed */ }
}
document.querySelectorAll<HTMLButtonElement>('[data-page]').forEach((b) => b.addEventListener('click', () => showPage(b.dataset.page as 'design' | 'simulate')));
window.addEventListener('hashchange', () => showPage(location.hash.startsWith('#simulate') ? 'simulate' : 'design'));
if (location.hash.startsWith('#simulate')) showPage('simulate');

// ---------- toast ----------
let tt = 0;
function toast(msg: string) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(tt); tt = window.setTimeout(() => t.classList.remove('on'), 2600); }

// ---------- boot ----------
$('framename').textContent = frame.name;
renderParams();
syncPreset();
rebuild();
viewer.frameModel(model);
const noDl = () => { document.querySelectorAll<HTMLElement>('.needs-dl').forEach((el) => (el.hidden = true)); $('dlnote').hidden = false; };
if (!window.claude) noDl();
window.claude?.use('downloads').then((d) => {
  downloads = d;
  document.querySelectorAll<HTMLElement>('.needs-dl').forEach((el) => (el.hidden = !d));
  $('dlnote').hidden = !!d;
}).catch(noDl);
