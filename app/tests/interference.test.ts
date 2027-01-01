import { firmware } from "../scripts/firmware";
import assert from "node:assert/strict";
import test from "node:test";
import { hasCad, cadPath } from "./modelFixture";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defaultArduinoOptions, encodeArduinoTimeline, generateStandaloneArduino } from "../core/arduinoExport";
import { demonstration, legacyDemonstration } from "../core/demonstration";
import { defaults } from "../core/hardware";
import { outsideTable, poseInterferences, timelineInterferences } from "../core/interference";
import table from "../core/interferenceTable.json";
import { compileClip, compileTimeline } from "../core/motion";
import { dofs, newProject, preset, rest, type Clip, type Sparse } from "../core/model";
import { insertClip } from "../core/timeline";
import { validateProject } from "../core/project";
import { editCadAngle } from "../core/modelCalibration";
import { modelDegrees, modelInput, modelLimits } from "../core/modelTravel";

function arrange(...entries: [Clip, number][]) {
  let p = newProject();
  for (const [c, at] of entries) {
    if (!p.clips.includes(c)) p.clips.push(c);
    p = insertClip(p, c, at);
  }
  return p;
}
const kinds = (pose: Sparse) => poseInterferences({ ...rest, ...pose }).map(c => c.side + "." + c.kind);
const sources = (issue: ReturnType<typeof timelineInterferences>[number]) =>
  new Set(issue.sources.map(src => src.item.id));

test("the compact table matches the local assembly", { skip: !hasCad }, () => {
  const hash = createHash("sha256").update(readFileSync(cadPath)).digest("hex");
  assert.equal(hash, table.modelSha256);
});

test("the compact table covers the 20 independent Home sweeps", () => {
  assert.deepEqual(table.limits, modelLimits);
  for (const d of dofs) for (let i = 0; i <= 100; i++) {
    const value = i / 100;
    assert.ok(Math.abs(modelInput(d, modelDegrees(d, value)) - value) < 1e-10);
    assert.deepEqual(kinds({ [d]: value }), [], d + " at " + i + "%");
  }
  for (const project of [demonstration(), legacyDemonstration()])
    assert.deepEqual(timelineInterferences(compileTimeline(project)), []);
});

test("different poses of gaze, brows, cheeks and jaw produce different contacts on both sides", () => {
  const tilt = { gaze_ud: 0 };
  assert.deepEqual(kinds({ ...tilt, lid_tl: modelInput("lid_tl", 40) }), []);
  assert.deepEqual(kinds({ ...tilt, lid_tl: modelInput("lid_tl", 41) }), ["l.eye"]);
  assert.deepEqual(kinds({ ...tilt, gaze_lr: 1 }), ["l.eye", "r.eye"]);
  for (const side of ["l", "r"]) {
    const at = (kind: string, values: Sparse) => assert.ok(kinds(values).includes(side + "." + kind));
    at("brow", { ["lid_t" + side]: 0, ["brow_" + side + "_head"]: 0, ["brow_" + side + "_tail"]: 0 });
    const corners = (u: number, l: number) => ({ ["cheek_u" + side]: u, ["cheek_l" + side]: l });
    at("cheek", corners(0, 1));
    at("upperLip", corners(1, 1));
    at("lowerLip", corners(0, 0));
    assert.deepEqual(kinds({ ...corners(0, 0), jaw_open: 1 }), []);
  }
});

test("held motions and their conflicting successors are marked, independent actions and repeats are clear", () => {
  const look = preset("Down", { gaze_ud: 0 }, 200), open = preset("Wide", { lid_tl: 1 }, 200);
  const reset = preset("Close", { lid_tl: 0 }, 200);
  const p = arrange([look, 0], [preset("Tongue", { tongue_ud: 1 }, 300), 200], [open, 400], [reset, 800], [look, 1200]);
  const issues = timelineInterferences(compileTimeline(p));
  assert.equal(issues.length, 1);
  assert.deepEqual(sources(issues[0]), new Set([0, 2, 3].map(i => p.items[i].id)));
  assert.ok(issues[0].startMs > 400 && issues[0].endMs < 1000);
  assert.equal(issues[0].side, "l");
  assert.equal(issues[0].kind, "eye");
});

test("a transient contact between two clear targets is found even at high speed", () => {
  const a = preset("A", { gaze_lr: 0, gaze_ud: .4 }, 100);
  const b = preset("B", { gaze_lr: .1, gaze_ud: .3 }, 20);
  const p = arrange([a, 0], [b, 100]);
  const at = compileTimeline(p);
  assert.deepEqual(kinds(at(100)), []);
  assert.deepEqual(kinds(at(120)), []);
  const [issue] = timelineInterferences(at);
  assert.ok(issue.startMs > 100 && issue.endMs < 120);
  assert.deepEqual(kinds(at((issue.startMs + issue.endMs) / 2)), ["l.eye", "r.eye"]);
  assert.deepEqual(sources(issue), new Set(p.items.map(i => i.id)));
});

test("gaze path turns, lid follow and custom shaft curves agree with dense sampling", () => {
  const path = preset("Eye path", { gaze_lr: .5, gaze_ud: .5, lid_tl: .95 }, 1000);
  path.steps[0].gazePath = [{ x: 1, y: 0 }, { x: 0, y: .9 }, { x: .5, y: .5 }];
  let p = editCadAngle(defaults(), "lid_tl", "home", 355);
  p = editCadAngle(p, "gaze_lr", "max", 38);
  p = editCadAngle(p, "lid_tr", "min", 6);
  for (const profile of [defaults(), p]) {
    const at = compileClip(path, rest, true, profile);
    const issues = timelineInterferences(at);
    assert.ok(issues.length);
    for (let t = .31; t < 1000; t++) {
      const expected = poseInterferences(at(t), profile).map(c => c.label).sort();
      const actual = issues.filter(e => e.startMs < t && t < e.endMs).map(c => c.label).sort();
      assert.deepEqual(actual, expected, "at " + t);
    }
  }
});

test("red steps remain exportable and 3D-only edits update the warning without changing a single command", () => {
  const clip = preset("Down", { gaze_ud: 0 }, 200);
  clip.steps.push({ ...clip.steps[0], offsetMs: 300, values: { lid_tl: 1 } });
  clip.durationMs = 500;
  const p = arrange([clip, 0]);
  const profile = defaults();
  const at = compileTimeline(p, profile);
  const [issue] = timelineInterferences(at);
  assert.deepEqual(new Set(issue.sources.map(s => s.stepIndex)), new Set([0, 1]));
  assert.equal(at(500).lid_tl, 1);
  const narrow = editCadAngle(profile, "lid_tl", "max", 354);
  assert.deepEqual(timelineInterferences(compileTimeline(p, narrow)), []);
  const code = (s: typeof profile) => generateStandaloneArduino(firmware, s, "2026-12-12", defaultArduinoOptions,
    encodeArduinoTimeline(p, s, defaultArduinoOptions.sampleMs));
  const encoded = encodeArduinoTimeline(p, profile, 40);
  assert.deepEqual(encoded.estimate.warnings, []);
  assert.deepEqual(encodeArduinoTimeline(p, narrow, 40).estimate.warnings, []);
  assert.deepEqual(encodeArduinoTimeline(p, narrow, 40).events, encoded.events);
  assert.match(code(profile), /EVENTS\[\] PROGMEM/);
  assert.equal(code(profile), code(narrow));
  const large = editCadAngle(profile, "lid_tl", "max", 298);
  assert.equal(outsideTable(at(500), large), true);
  assert.equal(outsideTable(rest, large), false);
});

test("old target and delta eyelid values migrate once without altering the saved project", () => {
  const old = preset("Home", { lid_tl: 1, lid_bl: .8, gaze_lr: .8 }, 200);
  const next = preset("Delta", { lid_tl: .4, lid_bl: -.2 }, 200);
  next.steps[0].mode = "delta";
  const p = arrange([old, 0], [next, 200]);
  delete p.lidHome;
  const migrated = validateProject(p);
  assert.equal(p.clips[0].steps[0].values.lid_tl, 1);
  assert.deepEqual(migrated.clips[0].steps[0].values, { lid_tl: .5, lid_bl: .4, gaze_lr: .8 });
  assert.equal(compileTimeline(migrated)(400).lid_tl, .5);
  assert.ok(Math.abs(compileTimeline(migrated)(400).lid_bl - .3) < 1e-8);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(migrated))), migrated);
});
