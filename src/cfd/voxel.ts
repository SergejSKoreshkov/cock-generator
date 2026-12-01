// Voxelise the nose (plus a generic afterbody) or the Ahmed body into a half-model wind tunnel.
// Tunnel axes: x = streamwise (flow +x, nose points to -x), y = lateral (y >= 0, symmetry at y = -1/2),
// z = up (ground at z = -1/2). Frame mapping: Y_frame = z, X_frame = y, Z_frame decreases with x.
import { fullPolygon, Model, V2 } from '../geom';

export type Tunnel = {
  label: string;
  dx: number;                 // m
  nx: number; ny: number; nz: number;
  flags: Uint32Array;
  refArea?: number;           // m², full model, for Cd
  solidCells: number;
  groundMoving: boolean;
};

export const RESOLUTIONS: Record<string, { dx: number; label: string }> = {
  quick: { dx: 0.025, label: 'Quick (25 mm)' },
  standard: { dx: 0.016, label: 'Standard (16 mm)' },
  fine: { dx: 0.012, label: 'Fine (12 mm)' },
  test: { dx: 0.15, label: 'Test (150 mm)' },
};
export type ResKey = string;

/** Vertical solid intervals of a closed polygon at lateral position x (mm). */
function intervals(poly: V2[], x: number): number[] {
  const ys: number[] = [];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i];
    if ((a[0] - x) * (b[0] - x) < 0) ys.push(a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]));
  }
  return ys.sort((p, q) => p - q);
}

export const NOSE_DOMAIN = { upstream: 1.0, afterbody: 1.0, downstream: 3.5, halfWidth: 1.5, height: 2.0 };

export function noseTunnel(model: Model, dx: number, shiftX = 0, label = 'Nose'): Tunnel {
  const D = NOSE_DOMAIN;
  const tip = model.zTipOml / 1000, cut = model.zcutMax / 1000;
  const length = D.upstream + (tip - cut) + D.afterbody + D.downstream;
  const nx = Math.ceil(length / dx), ny = Math.ceil(D.halfWidth / dx), nz = Math.ceil(D.height / dx);
  const flags = new Uint32Array(nx * ny * nz);
  const zStart = tip + D.upstream + shiftX;     // frame Z (m) at the inlet face
  const rear = model.sectionAtZ(model.zcutMax);
  const rearPoly = rear ? fullPolygon(rear) : null;
  let solid = 0;
  for (let i = 0; i < nx; i++) {
    const Zmm = (zStart - (i + 0.5) * dx) * 1000;
    let poly: V2[] | null = null, flag = 0;
    if (Zmm >= model.zcutMax && Zmm <= model.z1 + model.L) { const h = model.sectionAtZ(Zmm); if (h) { poly = fullPolygon(h); flag = 1; } }
    else if (Zmm < model.zcutMax && Zmm >= model.zcutMax - D.afterbody * 1000 && rearPoly) { poly = rearPoly; flag = 2; }
    if (!poly) continue;
    for (let j = 0; j < ny; j++) {
      const ys = intervals(poly, (j + 0.5) * dx * 1000);
      for (let q = 0; q + 1 < ys.length; q += 2) {
        const k0 = Math.max(0, Math.ceil(ys[q] / (dx * 1000) - 0.5)), k1 = Math.min(nz - 1, Math.floor(ys[q + 1] / (dx * 1000) - 0.5));
        for (let k = k0; k <= k1; k++) { flags[i + nx * (j + ny * k)] = flag; if (flag === 1) solid++; }
      }
    }
  }
  return { label, dx, nx, ny, nz, flags, solidCells: solid, groundMoving: true };
}

/** Ahmed body (Ahmed et al. 1984): 1044 x 389 x 288 mm, front radius 100, 222 mm rear slant, 50 mm ground clearance. */
export function ahmedTunnel(slantDeg: number, dx: number): Tunnel {
  const L = 1.044, Wh = 0.389 / 2, H = 0.288, R = 0.1, gap = 0.05, sl = 0.222;
  const up = 1.0, down = 4.0, halfW = 1.0, height = 1.2;
  const nx = Math.ceil((up + L + down) / dx), ny = Math.ceil(halfW / dx), nz = Math.ceil(height / dx);
  const flags = new Uint32Array(nx * ny * nz);
  const phi = (slantDeg * Math.PI) / 180, xs = L - sl * Math.cos(phi), zt = gap + H, zb = gap;
  let solid = 0;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = (i + 0.5) * dx - up, y = (j + 0.5) * dx, z = (k + 0.5) * dx;
    if (x < 0 || x > L || y > Wh || z < zb || z > zt) continue;
    if (x < R) {
      const dxr = R - x;
      if (y > Wh - R && dxr * dxr + (y - (Wh - R)) ** 2 > R * R) continue;
      if (z > zt - R && dxr * dxr + (z - (zt - R)) ** 2 > R * R) continue;
      if (z < zb + R && dxr * dxr + (zb + R - z) ** 2 > R * R) continue;
    }
    if (x > xs && z > zt - (x - xs) * Math.tan(phi)) continue;
    flags[i + nx * (j + ny * k)] = 1; solid++;
  }
  return { label: `Ahmed ${slantDeg}°`, dx, nx, ny, nz, flags, refArea: 0.389 * 0.288, solidCells: solid, groundMoving: false };
}

export const AHMED_REF: Record<number, number> = { 25: 0.285, 35: 0.257 }; // Ahmed et al. 1984, Re_L 4.3e6
