# Nose Cone Generator

A parametric Formula Student nose cone generator that runs entirely in the browser (TypeScript + three.js). It builds the carbon nose from the Front Hoop to the nose tip over the team's tubular frame, checks it against the frame and the impact attenuator, and exports CAD files.

Sponsored by [Company Registry AI](https://companyregistry.ai/).

## Features

- **Geometry:** 4 bulkhead sections with fixed topology, a monotone loft (no overshoot), a superellipse nose cap and a 2 mm outward offset (IML → OML). The body is an exact mirror about X = 0.
- **Guide curves:** a top guide (smooth dome or through the bulkheads), a flat floor from the hoop to the front bulkhead that then curves up to the tip, and two side guides per side.
- **Fit to Frame:** sizes every bulkhead and the guides to wrap the frame with the target clearance, then corrects the loft between stations.
- **Checks:** clearance to the frame and to the IA, intersections, the forward-facing nose radius (default ≥ 38 mm OML), symmetry, floor flatness, tight spots and the section inspector.
- **Exports** (one .zip):
  - STEP AP214 with OML + IML B-spline surfaces
  - STL (OML and IML)
  - a SolidWorks VBA macro: Global Variables, equation-driven planes, half-sections and guides
  - parameters JSON
- **Shape presets:** *Reference* (dome top + broad duckbill) and *Tight* (hugs the frame).

Coordinates are those of the frame: +Z forward, Y up from the ground, X lateral, in millimetres. The default frame is `04.00.0.9004.5_Frame_ASS_9_11_2026`, embedded in `src/frame_data.ts` and cropped to the nose zone. Use **Import Frame STL** to load another frame version. It is aligned automatically on the 200 × 100 × 200 mm IA block.

## Simulate page: wind tunnel and optimiser (experimental)

The **Simulate** page runs a lattice-Boltzmann wind tunnel on the GPU via WebGPU: D3Q19, regularised collision with Smagorinsky LES (Cs 0.3), half-model on a symmetry plane, moving ground, an open far field, a pressure outlet with a sponge, and momentum-exchange forces on the nose. A 1 m generic body behind the hoop stands in for the rest of the car.

- **Optimiser:** pick variables and ranges, a goal (lowest drag, most downforce, or drag with a downforce credit) and a run budget.
  - **Start set:** spread-out shapes (Latin hypercube).
  - **Search:** Bayesian optimisation. A Gaussian process (Matérn 5/2, one length scale per variable, noise term) is refitted after every simulation, and the next shape is the one with the highest expected improvement.
  - **Geometry checks** (clearance, R ≥ 38) are applied before any shape is simulated.
  - **Model insight:** the page shows variable influence, the prediction for the next shape and the model's current guess for the optimum.
  - **Continue +10** extends the search; **Apply Best to Design** writes the winner back.
- **Use it for ranking against a baseline**, not for absolute drag. The walls are plain bounce-back without a wall model.
- **Noise Test:** reruns the shape shifted by half a cell; deltas below 2× that noise are meaningless.
- **Ahmed Check:** 25° vs 35° Ahmed body against Ahmed et al. (1984), Cd 0.285 / 0.257.
- **Ranking Set + gate:** runs 6 variants and exports them as STEP for SolidWorks Flow Simulation. You enter the SolidWorks drag values and the gate passes at Spearman ρ ≥ 0.8 with the same top two.
- **Validation:** `src/cfd/cpu.ts` is a CPU copy of the GPU kernel (they agree to 5·10⁻⁶). `test/cpu_*.ts` hold the sphere, cube, Ahmed and nose checks.
- **Requirements:** WebGPU (Chrome/Edge 113+, Safari 26, Firefox 141+ on Windows). Standard (16 mm) needs about 600 MB of GPU memory.

## Develop

```bash
npm install
npm run typecheck
npm run build          # -> dist/index.html (single self-contained file)
npm run fit-defaults   # re-run Fit to Frame on the embedded frame -> src/defaults_fit.ts
```

Open `dist/index.html` in a browser. No server is needed.

| File | Role |
|---|---|
| `src/params.ts` | Parameter schema (names match the SolidWorks Global Variables) |
| `src/geom.ts` | Sections, loft, nose cap, guides, OML offset |
| `src/frame.ts` | Frame mesh, STL import, IA alignment, slicing |
| `src/validate.ts` | Clearance and radius checks, Fit to Frame |
| `src/export.ts` | STL and STEP writers (B-spline interpolation) |
| `src/vba.ts` | SolidWorks macro generator |
| `src/viewer.ts` | three.js viewport |
| `src/main.ts` | UI |

## Deploy

GitHub Pages serves the site from **main → /docs** (Settings → Pages → Deploy from a branch). `.github/workflows/docs.yml` rebuilds `docs/index.html` on every push to `main` and commits it when it changes, so the page always matches the source. To rebuild by hand: `npm run build && cp dist/index.html dist/.nojekyll docs/`.

Site: https://sergejskoreshkov.github.io/cock-generator/

## Known limits

- The SolidWorks macro is v0 and untested in SolidWorks. It builds the skeleton (variables, planes, sections, guides). The Boundary Surface, Mirror, Knit and Thicken steps are listed in its header.
- The STEP holds reference surfaces, not a solid; thicken it in CAD.
- The monotone loft is G1 (tangent), not G2, between bulkheads.
