// SolidWorks VBA macro (v0): Global Variables, equation-driven planes, half-section sketches,
// 3D guide curves and a tip line — the skeleton for Boundary Surface → Mirror → Knit → Thicken.
import { COL_SIDE_LOWER, COL_SIDE_UPPER, Model, V2, V3 } from './geom';
import { ALL_PARAMS, Params } from './params';

const n = (v: number) => (Math.round(v * 1000) / 1000).toString();
const pts3 = (a: V3[]) => a.map((q) => `${n(q[0])},${n(q[1])},${n(q[2])}`).join(',');
const pts2 = (a: V2[]) => a.map((q) => `${n(q[0])},${n(q[1])},0`).join(',');

/** VBA string literal split into <= 200-char chunks joined with & _ (VBA line limits). */
function lit(s: string): string {
  // VBA lines must stay under 1023 chars: 4 x 200-char literals per line
  const parts: string[] = [];
  for (let i = 0; i < s.length; i += 200) parts.push(`"${s.slice(i, i + 200)}"`);
  const lines: string[] = [];
  for (let i = 0; i < parts.length; i += 4) lines.push(parts.slice(i, i + 4).join(' & '));
  return lines.map((l, i) => (i ? `    s = s & ${l}` : `    s = ${l}`)).join('\r\n');
}

function guideColumn(model: Model, j: number): V3[] {
  // section points exactly at each bulkhead (so guides pierce the profiles), loft samples between, then the cap
  const secZ = model.sections.map((s) => s.z);
  const out: V3[] = [];
  for (let r = 0; r < model.loftRows; r++) {
    const q = model.iml[r][j];
    if (secZ.some((z) => Math.abs(q[2] - z) < 25)) continue;
    if (r % 3 !== 0) continue;
    out.push(q);
  }
  for (const s of model.sections) out.push([s.pts[j][0], s.pts[j][1], s.z]);
  for (let r = model.loftRows; r < model.rows; r += 2) out.push(model.iml[r][j]);
  out.push(model.iml[model.rows - 1][j]);
  out.sort((a, b) => a[2] - b[2]);
  return out.filter((q, i) => i === 0 || Math.hypot(q[0] - out[i - 1][0], q[1] - out[i - 1][1], q[2] - out[i - 1][2]) > 0.5);
}

export function vbaMacro(model: Model, p: Params, frameName: string): string {
  const L: string[] = [];
  const add = (s = '') => L.push(s);
  const date = new Date().toISOString().slice(0, 10);
  add(`' ============================================================================`);
  add(`' FS Nose Cone - SolidWorks skeleton macro (v0, generated ${date})`);
  add(`' Generator: Nose Cone Generator · frame ${frameName} · MMGS, frame coordinates (+Z forward)`);
  add(`'`);
  add(`' WHAT IT BUILDS`);
  add(`'   Global Variables (all generator parameters), equation-driven planes for BH1-BH4 and the tip,`);
  add(`'   right-half section sketches, 3D guide curves (top, floor, side lower, side upper) and the tip line.`);
  add(`'   Section and guide SHAPES are splines from this generator snapshot; plane POSITIONS follow the`);
  add(`'   equations. After changing shape parameters, regenerate the macro in the generator.`);
  add(`'`);
  add(`' HOW TO RUN (SolidWorks 2022-2026)`);
  add(`'   1. Tools > Macro > New, save as nose_cone.swp, paste this whole file, Run (F5).`);
  add(`'      Keep the default references (SldWorks + swconst type libraries).`);
  add(`'   2. Insert > Surface > Boundary Surface: Direction 1 = 06_Sketch_BH4 ... 09_Sketch_BH1, 10_Sketch_TipLine;`);
  add(`'      Direction 2 = 11_Guide_Floor, 12_Guide_SideLower, 13_Guide_SideUpper, 14_Guide_Top. Rename 15_Surf_MainLoft.`);
  add(`'   3. Mirror the surface about the Right Plane (16_Mirror_Full), Knit both (17_Knit).`);
  add(`'   4. Thicken 2 mm outward (18_Thicken_2mm_Out). Change values only in Tools > Equations.`);
  add(`'`);
  add(`' NOTE: v0 is untested in SolidWorks. If a step fails, the message box names it.`);
  add(`' ============================================================================`);
  add(`Option Explicit`);
  add(`Dim swApp As SldWorks.SldWorks`);
  add(`Dim Part As SldWorks.ModelDoc2`);
  add(`Dim eq As SldWorks.EquationMgr`);
  add(`Dim stepName As String`);
  add();
  add(`Function Arr(s As String) As Variant`);
  add(`    Dim t() As String, d() As Double, i As Long`);
  add(`    t = Split(s, ",")`);
  add(`    ReDim d(UBound(t))`);
  add(`    For i = 0 To UBound(t): d(i) = Val(t(i)) / 1000#: Next i`);
  add(`    Arr = d`);
  add(`End Function`);
  add();
  add(`Function RefPlaneN(k As Integer) As SldWorks.Feature`);
  add(`    Dim f As SldWorks.Feature, c As Integer`);
  add(`    Set f = Part.FirstFeature`);
  add(`    Do While Not f Is Nothing`);
  add(`        If f.GetTypeName2 = "RefPlane" Then`);
  add(`            c = c + 1`);
  add(`            If c = k Then Set RefPlaneN = f: Exit Function`);
  add(`        End If`);
  add(`        Set f = f.GetNextFeature`);
  add(`    Loop`);
  add(`End Function`);
  add();
  add(`Function MakePlane(nm As String, zmm As Double, expr As String) As SldWorks.Feature`);
  add(`    stepName = nm`);
  add(`    Part.ClearSelection2 True`);
  add(`    RefPlaneN(1).Select2 False, 0   ' Front Plane (works in any UI language)`);
  add(`    Dim f As SldWorks.Feature`);
  add(`    Set f = Part.FeatureManager.InsertRefPlane(swRefPlaneReferenceConstraint_Distance, zmm / 1000#, 0, 0, 0, 0)`);
  add(`    If f Is Nothing Then Err.Raise vbObjectError + 1, , "InsertRefPlane failed"`);
  add(`    f.Name = nm`);
  add(`    eq.Add2 -1, """D1@" & nm & """ = " & expr, True`);
  add(`    Set MakePlane = f`);
  add(`End Function`);
  add();
  add(`Sub HalfSection(pl As SldWorks.Feature, nm As String, s As String)`);
  add(`    stepName = nm`);
  add(`    Part.ClearSelection2 True`);
  add(`    pl.Select2 False, 0`);
  add(`    Part.SketchManager.InsertSketch True`);
  add(`    Part.SketchManager.AddToDB = True`);
  add(`    Part.SketchManager.CreateSpline2 Arr(s), True`);
  add(`    Part.SketchManager.AddToDB = False`);
  add(`    Part.SketchManager.InsertSketch True`);
  add(`    Part.FeatureByPositionReverse(0).Name = nm`);
  add(`End Sub`);
  add();
  add(`Sub Guide3D(nm As String, s As String)`);
  add(`    stepName = nm`);
  add(`    Part.ClearSelection2 True`);
  add(`    Part.SketchManager.Insert3DSketch True`);
  add(`    Part.SketchManager.AddToDB = True`);
  add(`    Part.SketchManager.CreateSpline2 Arr(s), True`);
  add(`    Part.SketchManager.AddToDB = False`);
  add(`    Part.SketchManager.Insert3DSketch True`);
  add(`    Part.FeatureByPositionReverse(0).Name = nm`);
  add(`End Sub`);
  add();
  add(`Sub main()`);
  add(`    Dim s As String`);
  add(`    On Error GoTo Failed`);
  add(`    Set swApp = Application.SldWorks`);
  add(`    stepName = "New part (MMGS)"`);
  add(`    Set Part = swApp.NewDocument(swApp.GetUserPreferenceStringValue(swUserPreferenceStringValue_e.swDefaultTemplatePart), 0, 0, 0)`);
  add(`    If Part Is Nothing Then Err.Raise vbObjectError + 2, , "No default part template set (Tools > Options > Default Templates)"`);
  add(`    Part.Extension.SetUserPreferenceInteger swUserPreferenceIntegerValue_e.swUnitSystem, 0, swUnitSystem_e.swUnitSystem_MMGS`);
  add(`    Set eq = Part.GetEquationMgr`);
  add();
  add(`    ' ---- Global Variables (edit these in Tools > Equations) ----`);
  add(`    stepName = "Global Variables"`);
  const helpOf = (k: string) => ALL_PARAMS.find((d) => d.key === k)?.help ?? '';
  for (const k of Object.keys(p)) {
    add(`    eq.Add2 -1, """${k}"" = ${n(p[k])}", True   ' ${helpOf(k).replace(/[\r\n]/g, ' ').slice(0, 110)}`);
  }
  add();
  add(`    ' ---- Planes (positions driven by equations) ----`);
  add(`    Dim pl(1 To 5) As SldWorks.Feature`);
  const secs = model.sections; // sorted by Z (rear -> front)
  secs.forEach((sc, i) => {
    add(`    Set pl(${i + 1}) = MakePlane("0${i + 1}_Plane_${sc.id}", ${n(sc.z)}, """${sc.id}_Z""")`);
  });
  add(`    Set pl(5) = MakePlane("05_Plane_Tip", ${n(model.z1 + model.L)}, """IA_Front_Z"" + ""Nose_Tip_Length"" - ""Wall_Thickness""")`);
  add();
  add(`    ' ---- Right-half section sketches (IML), bottom centre -> top centre ----`);
  secs.forEach((sc, i) => {
    add(lit(pts2(sc.pts)));
    add(`    HalfSection pl(${i + 1}), "0${i + 6}_Sketch_${sc.id}", s`);
  });
  add();
  add(`    ' ---- Tip line (duckbill) ----`);
  add(`    stepName = "10_Sketch_TipLine"`);
  add(`    Part.ClearSelection2 True`);
  add(`    pl(5).Select2 False, 0`);
  add(`    Part.SketchManager.InsertSketch True`);
  if (model.tipHW > 0.5) add(`    Part.SketchManager.CreateLine 0, ${n(model.tipY / 1000)}, 0, ${n(model.tipHW / 1000)}, ${n(model.tipY / 1000)}, 0`);
  else add(`    Part.SketchManager.CreatePoint 0, ${n(model.tipY / 1000)}, 0`);
  add(`    Part.SketchManager.InsertSketch True`);
  add(`    Part.FeatureByPositionReverse(0).Name = "10_Sketch_TipLine"`);
  add();
  add(`    ' ---- 3D guide curves (pass exactly through the section points) ----`);
  const guides: [string, number][] = [['11_Guide_Floor', 0], ['12_Guide_SideLower', COL_SIDE_LOWER], ['13_Guide_SideUpper', COL_SIDE_UPPER], ['14_Guide_Top', model.M - 1]];
  for (const [nm, j] of guides) {
    add(lit(pts3(guideColumn(model, j))));
    add(`    Guide3D "${nm}", s`);
  }
  add();
  add(`    Part.ClearSelection2 True`);
  add(`    Part.ViewZoomtofit2`);
  add(`    MsgBox "Skeleton built: Global Variables, 5 planes, 4 half-sections, tip line, 4 guides." & vbCrLf & _`);
  add(`           "Next: Boundary Surface > Mirror (Right Plane) > Knit > Thicken 2 mm outward (see header).", vbInformation, "FS Nose Cone"`);
  add(`    Exit Sub`);
  add(`Failed:`);
  add(`    MsgBox "Step failed: " & stepName & vbCrLf & Err.Description, vbExclamation, "FS Nose Cone"`);
  add(`End Sub`);
  const ascii = (t: string) => t.replace(/°/g, ' deg').replace(/[·•]/g, '-').replace(/→/g, '->').replace(/[–—]/g, '-').replace(/≥/g, '>=').replace(/[^\x00-\x7f]/g, '?');
  return ascii(L.join('\r\n') + '\r\n');
}
