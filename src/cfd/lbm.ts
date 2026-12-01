// D3Q19 lattice-Boltzmann wind tunnel on WebGPU.
// Regularised BGK + Smagorinsky LES, half-model: symmetry plane at y = -1/2, open free-stream far field on the side
// (y max) and roof (z max), moving-ground bounce-back at z = -1/2, equilibrium inlet, pressure outlet with sponge,
// half-way bounce-back on solid cells, momentum-exchange force on cells flagged 1.

const C: [number, number, number][] = [
  [0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
  [1, 1, 0], [-1, -1, 0], [1, 0, 1], [-1, 0, -1], [0, 1, 1], [0, -1, -1],
  [1, -1, 0], [-1, 1, 0], [1, 0, -1], [-1, 0, 1], [0, 1, -1], [0, -1, 1],
];
const W = C.map((c) => { const s = Math.abs(c[0]) + Math.abs(c[1]) + Math.abs(c[2]); return s === 0 ? 1 / 3 : s === 1 ? 1 / 18 : 1 / 36; });
const find = (v: [number, number, number]) => C.findIndex((c) => c[0] === v[0] && c[1] === v[1] && c[2] === v[2]);
const OPP = C.map((c) => find([-c[0], -c[1], -c[2]]));
const MY = C.map((c) => find([c[0], -c[1], c[2]]));
const MZ = C.map((c) => find([c[0], c[1], -c[2]]));
const arr = (t: string, a: number[]) => `array<${t},19>(${a.map((v) => (t === 'f32' ? v.toPrecision(9) : String(v))).join(',')})`;

const WG = 256;
const SHADER = /* wgsl */ `
struct P { nx: u32, ny: u32, nz: u32, n: u32, tau0: f32, cs2: f32, u0: f32, ug: f32, measure: u32, wgx: u32, sponge: u32, uref: f32 };
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;
@group(0) @binding(3) var<storage, read> flags: array<u32>;
@group(0) @binding(4) var<storage, read_write> partial: array<f32>;
const CX = ${arr('i32', C.map((c) => c[0]))};
const CY = ${arr('i32', C.map((c) => c[1]))};
const CZ = ${arr('i32', C.map((c) => c[2]))};
const WT = ${arr('f32', W)};
const OPP = ${arr('u32', OPP)};
const MY = ${arr('u32', MY)};
const MZ = ${arr('u32', MZ)};
var<workgroup> red: array<vec3<f32>, ${WG}>;

fn feq(i: u32, rho: f32, u: vec3<f32>) -> f32 {
  let cu = f32(CX[i]) * u.x + f32(CY[i]) * u.y + f32(CZ[i]) * u.z;
  let uu = dot(u, u);
  return WT[i] * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * uu);
}

@compute @workgroup_size(${WG})
fn step(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(local_invocation_index) li: u32, @builtin(workgroup_id) wid: vec3<u32>) {
  let cell = gid.x + gid.y * p.wgx * ${WG}u;
  var force = vec3<f32>(0.0);
  let n = p.n;
  if (cell < n) {
    let fl = flags[cell];
    if (fl != 0u) {
      for (var i = 0u; i < 19u; i++) { dst[i * n + cell] = WT[i]; }
    } else {
      let x = i32(cell % p.nx);
      let y = i32((cell / p.nx) % p.ny);
      let z = i32(cell / (p.nx * p.ny));
      let nx = i32(p.nx); let ny = i32(p.ny); let nz = i32(p.nz);
      var f: array<f32, 19>;
      // outlet: pressure (rho = 1) with velocity from this cell's previous state
      var uout = vec3<f32>(0.0);
      if (x == nx - 1) {
        var r = 0.0; var mm = vec3<f32>(0.0);
        for (var i = 0u; i < 19u; i++) { let g = src[i * n + cell]; r += g; mm += g * vec3<f32>(f32(CX[i]), f32(CY[i]), f32(CZ[i])); }
        uout = mm / r;
      }
      for (var i = 0u; i < 19u; i++) {
        var sx = x - CX[i]; var sy = y - CY[i]; var sz = z - CZ[i]; var di = i;
        if (sy < 0) { sy = -sy - 1; di = MY[di]; }
        if (sy >= ny || sz >= nz) { f[i] = feq(i, 1.0, vec3<f32>(p.u0, 0.0, 0.0)); continue; }  // open far field
        if (sz < 0) {
          f[i] = src[OPP[i] * n + cell] + 6.0 * WT[i] * f32(CX[i]) * p.ug;
          continue;
        }
        if (sx < 0) { f[i] = feq(i, 1.0, vec3<f32>(p.u0, 0.0, 0.0)); continue; }
        if (sx >= nx) { f[i] = feq(i, 1.0, uout); continue; }
        let sc = u32(sx + nx * (sy + ny * sz));
        let sf = flags[sc];
        if (sf != 0u) {
          let fo = src[OPP[i] * n + cell];
          f[i] = fo;
          if (sf == 1u) { force -= 2.0 * (fo - WT[i]) * vec3<f32>(f32(CX[i]), f32(CY[i]), f32(CZ[i])); } // gauge: minus rest state rho0 = 1
          continue;
        }
        f[i] = src[di * n + sc];
      }
      var rho = 0.0; var m = vec3<f32>(0.0);
      for (var i = 0u; i < 19u; i++) { rho += f[i]; m += f[i] * vec3<f32>(f32(CX[i]), f32(CY[i]), f32(CZ[i])); }
      let u = m / rho;
      // Smagorinsky: non-equilibrium momentum flux
      var pxx = 0.0; var pyy = 0.0; var pzz = 0.0; var pxy = 0.0; var pxz = 0.0; var pyz = 0.0;
      var fe: array<f32, 19>;
      for (var i = 0u; i < 19u; i++) {
        fe[i] = feq(i, rho, u);
        let d = f[i] - fe[i];
        let cx = f32(CX[i]); let cy = f32(CY[i]); let cz = f32(CZ[i]);
        pxx += cx * cx * d; pyy += cy * cy * d; pzz += cz * cz * d;
        pxy += cx * cy * d; pxz += cx * cz * d; pyz += cy * cz * d;
      }
      let q = sqrt(2.0 * (pxx * pxx + pyy * pyy + pzz * pzz + 2.0 * (pxy * pxy + pxz * pxz + pyz * pyz)));
      var tau = 0.5 * (p.tau0 + sqrt(p.tau0 * p.tau0 + 18.0 * p.cs2 * q / rho));
      if (u32(x) >= p.sponge) { let r = f32(u32(x) - p.sponge) / f32(p.nx - p.sponge); tau += 0.4 * r * r; }
      let om = 1.0 / tau;
      // regularised collision: keep only the 2nd-order (Hermite) part of the non-equilibrium
      for (var i = 0u; i < 19u; i++) {
        let cx = f32(CX[i]); let cy = f32(CY[i]); let cz = f32(CZ[i]);
        let qp = (cx * cx - 1.0 / 3.0) * pxx + (cy * cy - 1.0 / 3.0) * pyy + (cz * cz - 1.0 / 3.0) * pzz
               + 2.0 * (cx * cy * pxy + cx * cz * pxz + cy * cz * pyz);
        dst[i * n + cell] = fe[i] + (1.0 - om) * WT[i] * 4.5 * qp;
      }
    }
  }
  if (p.measure != 0u) {
    red[li] = force;
    workgroupBarrier();
    var s = ${WG / 2}u;
    loop {
      if (s == 0u) { break; }
      if (li < s) { red[li] += red[li + s]; }
      workgroupBarrier();
      s = s / 2u;
    }
    if (li == 0u) {
      let w = wid.x + wid.y * p.wgx;
      partial[w * 3u] = red[0].x; partial[w * 3u + 1u] = red[0].y; partial[w * 3u + 2u] = red[0].z;
    }
  }
}

@group(0) @binding(5) var<storage, read_write> slice: array<f32>;
@compute @workgroup_size(${WG})
fn sliceY0(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  if (k >= p.nx * p.nz) { return; }
  let x = k % p.nx; let z = k / p.nx;
  let cell = x + p.nx * p.ny * z;
  if (flags[cell] != 0u) { slice[k] = -1.0; return; }
  var rho = 0.0; var m = vec3<f32>(0.0);
  for (var i = 0u; i < 19u; i++) { let f = dst[i * p.n + cell]; rho += f; m += f * vec3<f32>(f32(CX[i]), f32(CY[i]), f32(CZ[i])); }
  slice[k] = length(m / rho) / p.uref;
}
`;

export type SimSetup = {
  nx: number; ny: number; nz: number;
  flags: Uint32Array;        // 0 fluid, 1 measured solid, 2 other solid
  u0: number;                // lattice inlet speed (Mach ~ u0 * sqrt(3))
  groundSpeed: number;       // lattice ground speed (u0 = moving ground, 0 = fixed)
  nuLattice: number;         // molecular viscosity in lattice units
  smagorinsky?: number;      // Cs
};

export class LbmSim {
  private f: GPUBuffer[] = [];
  private bufs: GPUBuffer[] = [];
  private uni: GPUBuffer;
  private partial: GPUBuffer; private partialRead: GPUBuffer;
  private sliceBuf: GPUBuffer; private sliceRead: GPUBuffer;
  private pipeStep: GPUComputePipeline; private pipeSlice: GPUComputePipeline;
  private groups: [GPUBindGroup, GPUBindGroup]; private sliceGroups: [GPUBindGroup, GPUBindGroup];
  private parity = 0;
  private wg: [number, number];
  readonly n: number;
  private params: ArrayBuffer;

  constructor(private device: GPUDevice, readonly s: SimSetup) {
    const n = s.nx * s.ny * s.nz;
    this.n = n;
    const groupsTotal = Math.ceil(n / WG);
    const wgx = Math.min(groupsTotal, 65535), wgy = Math.ceil(groupsTotal / wgx);
    this.wg = [wgx, wgy];
    const mk = (size: number, usage: number) => { const b = device.createBuffer({ size: Math.max(16, Math.ceil(size / 4) * 4), usage }); this.bufs.push(b); return b; };
    const BU = (globalThis as any).GPUBufferUsage; const S = BU.STORAGE, CS = BU.COPY_SRC, CD = BU.COPY_DST, MR = BU.MAP_READ;
    // initial equilibrium at inlet velocity
    const init = new Float32Array(19 * n);
    for (let i = 0; i < 19; i++) {
      const cu = C[i][0] * s.u0, val = W[i] * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * s.u0 * s.u0);
      init.fill(val, i * n, (i + 1) * n);
    }
    for (let k = 0; k < 2; k++) {
      const b = mk(init.byteLength, S | CD | CS);
      device.queue.writeBuffer(b, 0, init);
      this.f.push(b);
    }
    const fl = mk(s.flags.byteLength, S | CD); device.queue.writeBuffer(fl, 0, s.flags as Uint32Array<ArrayBuffer>);
    this.partial = mk(wgx * wgy * 12, S | CS); this.partialRead = mk(wgx * wgy * 12, MR | CD);
    this.sliceBuf = mk(s.nx * s.nz * 4, S | CS); this.sliceRead = mk(s.nx * s.nz * 4, MR | CD);
    this.uni = mk(48, BU.UNIFORM | CD);
    this.params = new ArrayBuffer(48);
    const tau0 = 0.5 + 3 * s.nuLattice;
    const u32 = new Uint32Array(this.params), f32 = new Float32Array(this.params);
    u32[0] = s.nx; u32[1] = s.ny; u32[2] = s.nz; u32[3] = n;
    f32[4] = tau0; f32[5] = (s.smagorinsky ?? 0.3) ** 2; f32[6] = s.u0; f32[7] = s.groundSpeed;
    u32[8] = 0; u32[9] = wgx; u32[10] = Math.floor(s.nx * 0.85); f32[11] = s.u0;
    device.queue.writeBuffer(this.uni, 0, this.params);
    const mod = device.createShaderModule({ code: SHADER });
    this.pipeStep = device.createComputePipeline({ layout: 'auto', compute: { module: mod, entryPoint: 'step' } });
    this.pipeSlice = device.createComputePipeline({ layout: 'auto', compute: { module: mod, entryPoint: 'sliceY0' } });
    const bg = (a: GPUBuffer, b: GPUBuffer) => device.createBindGroup({ layout: this.pipeStep.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.uni } }, { binding: 1, resource: { buffer: a } }, { binding: 2, resource: { buffer: b } },
      { binding: 3, resource: { buffer: fl } }, { binding: 4, resource: { buffer: this.partial } }] });
    this.groups = [bg(this.f[0], this.f[1]), bg(this.f[1], this.f[0])];
    const sg = (d: GPUBuffer) => device.createBindGroup({ layout: this.pipeSlice.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.uni } }, { binding: 2, resource: { buffer: d } },
      { binding: 3, resource: { buffer: fl } }, { binding: 5, resource: { buffer: this.sliceBuf } }] });
    this.sliceGroups = [sg(this.f[0]), sg(this.f[1])]; // index = buffer holding the latest state
  }

  /** Set the current inlet / ground speed (ramped start). */
  setInflow(u: number, ug: number) {
    const f32 = new Float32Array(this.params);
    f32[6] = u; f32[7] = ug;
    this.device.queue.writeBuffer(this.uni, 0, this.params);
  }

  /** Advance `steps` time steps; the last one measures the force when `measureLast`. */
  run(steps: number, measureLast: boolean) {
    const enc = this.device.createCommandEncoder();
    for (let k = 0; k < steps; k++) {
      const measure = measureLast && k === steps - 1;
      if (measure) {
        // uniform update must land before this dispatch: split the encoder
        this.device.queue.submit([enc.finish()]);
        new Uint32Array(this.params)[8] = 1; this.device.queue.writeBuffer(this.uni, 0, this.params);
        const e2 = this.device.createCommandEncoder();
        this.dispatch(e2);
        this.device.queue.submit([e2.finish()]);
        new Uint32Array(this.params)[8] = 0; this.device.queue.writeBuffer(this.uni, 0, this.params);
        return;
      }
      this.dispatch(enc);
    }
    this.device.queue.submit([enc.finish()]);
  }

  private dispatch(enc: GPUCommandEncoder) {
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pipeStep);
    pass.setBindGroup(0, this.groups[this.parity]);
    pass.dispatchWorkgroups(this.wg[0], this.wg[1]);
    pass.end();
    this.parity ^= 1;
  }

  /** Force on measured solids from the last measured step (lattice units). */
  async force(): Promise<[number, number, number]> {
    const size = this.wg[0] * this.wg[1] * 12;
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.partial, 0, this.partialRead, 0, size);
    this.device.queue.submit([enc.finish()]);
    await this.partialRead.mapAsync((globalThis as any).GPUMapMode.READ, 0, size);
    const a = new Float32Array(this.partialRead.getMappedRange(0, size));
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < a.length; i += 3) { x += a[i]; y += a[i + 1]; z += a[i + 2]; }
    this.partialRead.unmap();
    return [x, y, z];
  }

  /** |u|/u0 on the symmetry plane (y = 0), -1 inside solids. Row-major x + nx*z. */
  async slice(): Promise<Float32Array> {
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pipeSlice);
    pass.setBindGroup(0, this.sliceGroups[this.parity]);
    pass.dispatchWorkgroups(Math.ceil((this.s.nx * this.s.nz) / WG));
    pass.end();
    const size = this.s.nx * this.s.nz * 4;
    enc.copyBufferToBuffer(this.sliceBuf, 0, this.sliceRead, 0, size);
    this.device.queue.submit([enc.finish()]);
    await this.sliceRead.mapAsync((globalThis as any).GPUMapMode.READ, 0, size);
    const out = new Float32Array(this.sliceRead.getMappedRange(0, size)).slice();
    this.sliceRead.unmap();
    return out;
  }

  destroy() { for (const b of this.bufs) b.destroy(); }
}

export const BYTES_PER_CELL = 19 * 4 * 2 + 4;

export async function getDevice(bytesPerBuffer: number): Promise<{ device: GPUDevice; maxBuffer: number } | { error: string }> {
  if (!('gpu' in navigator) || !navigator.gpu) return { error: 'WebGPU isn’t available in this browser. Use Chrome or Edge 113+, Safari 26+ or Firefox 141+ (Windows).' };
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return { error: 'No WebGPU adapter found. Your GPU or driver may be blocked.' };
  const maxBuffer = Math.min(adapter.limits.maxStorageBufferBindingSize, adapter.limits.maxBufferSize);
  const want = Math.min(maxBuffer, Math.max(bytesPerBuffer, 134217728));
  const device = await adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize: want, maxBufferSize: want } });
  return { device, maxBuffer };
}
