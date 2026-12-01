// Parameter schema. Names mirror the SolidWorks Global Variables from the brief.
// All lengths in mm, frame coordinates: +Z forward, Y up from ground, X lateral.

export type ParamDef = {
  key: string;
  label?: string;
  group: string;
  def: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  help: string;
};

export const BH_IDS = ['BH1', 'BH2', 'BH3', 'BH4'] as const;
export type BhId = (typeof BH_IDS)[number];

export const BH_FIELDS = [
  ['Z', 'Station position along Z (frame coords)', 0, 2000, 1],
  ['Y_Bottom', 'IML bottom height above ground', 0, 800, 0.5],
  ['Y_Top', 'IML top height above ground', 0, 900, 0.5],
  ['HalfW_Bottom', 'IML half-width at the bottom corner', 10, 400, 0.5],
  ['HalfW_Peak', 'IML half-width at the side "knee" (widest point)', 10, 400, 0.5],
  ['Peak_Y', 'Height of the knee', 0, 900, 0.5],
  ['HalfW_Top', 'IML half-width at the top corner', 10, 400, 0.5],
  ['R_Bottom', 'Bottom corner radius (IML). Auto-clamped to fit', 1, 200, 0.5],
  ['R_Top', 'Top corner radius (IML). Auto-clamped to fit', 1, 200, 0.5],
  ['R_Peak', 'Knee blend radius (IML). Large = soft knee', 1, 2000, 1],
] as const;

const g = (key: string, group: string, def: number, min: number, max: number, step: number, unit: string, help: string): ParamDef =>
  ({ key, group, def, min, max, step, unit, help });

export const GLOBAL_PARAMS: ParamDef[] = [
  g('Clearance_IML', 'Global', 3.5, 0.5, 20, 0.1, 'mm', 'Target gap IML → frame tubes / IA. Used by Fit to frame'),
  g('Clearance_Min', 'Global', 3.0, 0, 20, 0.1, 'mm', 'Validation threshold: anything below warns, below 0 = intersection'),
  g('Wall_Thickness', 'Global', 2.0, 0.5, 10, 0.1, 'mm', 'Carbon thickness, thickened outward IML → OML'),
  g('Top_Dome', 'Guides', 1, 0, 1, 1, '', 'Top guide mode: 1 = smooth dome from rear section top to front section top (reference shape), 0 = tight, through every BHn_Y_Top'),
  g('Top_Fullness', 'Guides', 2.5, 1, 10, 0.05, '', 'Dome fullness (exponent). Higher = top stays high longer, then drops to the nose. Fit raises it until the rails clear'),
  g('Floor_Y', 'Guides', 93.5, 0, 600, 0.5, 'mm', 'Bottom guide: flat floor height (IML) from the Front Hoop to the front bulkhead. Drives Y_Bottom of every section except the front one'),
  g('Nose_Min_R_OML', 'Nose', 38, 20, 80, 0.5, 'mm', 'Minimum OML radius in the forward-facing zone (verify against current FS rules)'),
  g('Nose_Tip_Length', 'Nose', 75, 45, 160, 1, 'mm', 'OML tip distance ahead of the IA front face'),
  g('Nose_Tip_Y', 'Nose', 280, 100, 600, 0.5, 'mm', 'Height of the duckbill tip line'),
  g('Nose_Tip_HalfWidth', 'Nose', 95, 0, 200, 0.5, 'mm', 'Half-width of the duckbill tip line (0 = point nose)'),
  g('Nose_Cap_Exponent', 'Nose', 2.0, 1.6, 4, 0.05, '', 'Cap meridian superellipse exponent. 2 = elliptic; higher = blunter tip'),
  g('Cutout_Z', 'Cutout', 277, 0, 1500, 0.5, 'mm', 'Rear cut plane at Front Hoop (hoop tube centreline = 277)'),
  g('Cutout_Tilt', 'Cutout', 0, -30, 30, 0.1, '°', 'Cut plane tilt about X. Hoop measured vertical (0°); BW1.6 used ~6°'),
  g('Cutout_Pivot_Y', 'Cutout', 97, 0, 900, 0.5, 'mm', 'Height the tilted plane pivots about'),
  g('IA_Front_Z', 'Impact attenuator', 1242, 0, 3000, 0.5, 'mm', 'IA front face Z'),
  g('IA_Length', 'Impact attenuator', 200, 50, 400, 0.5, 'mm', 'IA length along Z'),
  g('IA_Width', 'Impact attenuator', 200, 50, 400, 0.5, 'mm', 'IA width (centred on X = 0)'),
  g('IA_Y_Bottom', 'Impact attenuator', 230, 0, 800, 0.5, 'mm', 'IA bottom height above ground'),
  g('IA_Height', 'Impact attenuator', 100, 20, 400, 0.5, 'mm', 'IA height'),
];

export const BH_DEFAULT_Z: Record<BhId, number> = { BH1: 1246, BH2: 1041, BH3: 660, BH4: 277 };
export const BH_DEFAULT_R: Record<BhId, [number, number, number]> = {
  BH1: [36, 36, 400],
  BH2: [20, 20, 400],
  BH3: [24, 24, 220],
  BH4: [30, 30, 220],
};

export function bhParamDefs(): ParamDef[] {
  const out: ParamDef[] = [];
  for (const id of BH_IDS) {
    for (const [f, help, min, max, step] of BH_FIELDS) {
      out.push({ key: `${id}_${f}`, label: f, group: id, def: 0, min, max, step, unit: 'mm', help });
    }
  }
  return out;
}

export const ALL_PARAMS: ParamDef[] = [...GLOBAL_PARAMS, ...bhParamDefs()];
export type Params = Record<string, number>;

export function clampParam(key: string, v: number): number {
  const d = ALL_PARAMS.find((p) => p.key === key);
  if (!d || !Number.isFinite(v)) return d ? d.def : v;
  return Math.min(d.max, Math.max(d.min, v));
}

// Starting point before Fit-to-frame (measured 9 Nov frame + 3.5 mm).
export function defaultParams(): Params {
  const p: Params = {};
  for (const d of GLOBAL_PARAMS) p[d.key] = d.def;
  const bh: Record<BhId, number[]> = {
    //        Yb    Yt   Wb    Wp    Py   Wt
    BH1: [217, 343, 113, 113, 280, 113],
    BH2: [114, 481, 186, 186, 300, 186],
    BH3: [114, 548, 182, 222, 240, 205],
    BH4: [93, 648, 177, 269, 360, 222],
  };
  for (const id of BH_IDS) {
    const [yb, yt, wb, wp, py, wt] = bh[id];
    const [rb, rt, rp] = BH_DEFAULT_R[id];
    Object.assign(p, {
      [`${id}_Z`]: BH_DEFAULT_Z[id], [`${id}_Y_Bottom`]: yb, [`${id}_Y_Top`]: yt,
      [`${id}_HalfW_Bottom`]: wb, [`${id}_HalfW_Peak`]: wp, [`${id}_Peak_Y`]: py,
      [`${id}_HalfW_Top`]: wt, [`${id}_R_Bottom`]: rb, [`${id}_R_Top`]: rt, [`${id}_R_Peak`]: rp,
    });
  }
  return p;
}
