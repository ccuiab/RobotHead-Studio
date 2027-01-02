import { test } from "node:test";
import assert from "node:assert/strict";
import { defaults } from "../core/hardware";
import { parseProjectJSON, validateProject } from "../core/project";
import {
  addClipStep,
  itemStepTimings,
  newProject,
  placedSteps,
  preset,
  rest,
  type Clip,
  type GazePoint,
} from "../core/model";
import { compileClip, compileTimeline, evaluateTimelineDiagnostics, targetDraft } from "../core/motion";
import {
  editInstanceStepDuration,
  editInstanceStepGap,
  insertClip,
  moveOrResizeInstance,
  repairInstanceMinDurations,
  storeClip,
} from "../core/timeline";

const center = { x: .5, y: .5 };
const right = { x: 1, y: .5 };
const up = { x: 1, y: 1 };
const profile = defaults();

function stroke(points: GazePoint[], duration = 300) {
  const end = points.at(-1)!;
  const clip = preset("视线轨迹", { gaze_lr: end.x, gaze_ud: end.y }, duration);
  clip.steps[0].gazePath = points;
  return clip;
}

function placed(clip: Clip, start = 0) {
  return insertClip({ ...newProject(), clips: [clip] }, clip, start);
}

test("a connector and a closed stroke share a single arc-length clock with exact export turns", () => {
  const clip = stroke([right, up, right], 303);
  const p = placed(clip, 17);
  const sample = compileTimeline(p);
  assert.deepEqual(sample(17), rest);
  assert.deepEqual(sample(118), { ...rest, gaze_lr: 1 });
  assert.deepEqual(sample(219), { ...rest, gaze_lr: 1, gaze_ud: 1 });
  assert.deepEqual(sample(1000), sample(118));
  for (const axis of ["gaze_lr", "gaze_ud"] as const) {
    const lane = sample.lanes.get(axis)!;
    assert.deepEqual(lane.map(t => t.end), [118, 219, 320]);
    assert.ok(lane.every(t => t.source === clip.steps[0] && t.stepIndex === 0));
  }
  const at = compileClip(clip, { ...rest, gaze_lr: 1 });
  assert.equal(at(151.5).gaze_ud, 1);
  const diagonal = compileClip(stroke([center, { x: .8, y: .9 }, { x: .8, y: .4 }], 200));
  assert.equal(diagonal(100).gaze_ud, .9);
});

test("scaled instances retain one stroke, its pause, and the next target after a JSON round trip", () => {
  const clip = addClipStep(stroke([center, right, center], 200)).clip;
  clip.steps[1].values.gaze_lr = 0;
  const p = placed(clip, 100);
  const id = p.items[0].id;
  const longer = editInstanceStepDuration(p, id, 0, 400, 150)!;
  const paused = editInstanceStepGap(longer, id, 1, 200)!;
  const scaled = moveOrResizeInstance(paused, id, { durationMs: 400 })!;
  const reopened = parseProjectJSON(JSON.stringify(scaled));
  assert.deepEqual(reopened, scaled);
  assert.deepEqual(itemStepTimings(clip, reopened.items[0]), [
    { offsetMs: 0, durationMs: 200 }, { offsetMs: 300, durationMs: 100 },
  ]);
  const pose = compileTimeline(reopened);
  assert.deepEqual([100, 200, 300, 350, 400, 450, 500].map(t => pose(t).gaze_lr), [.5, 1, .5, .5, .5, .25, 0]);
  assert.equal(clip.steps[1].gazePath, undefined);
});

test("a path starts at the preceding target and never spills into another track", () => {
  const clip = stroke([right, up], 300);
  clip.steps[0].values.jaw_open = 1;
  const first = preset("先左看", { gaze_lr: 0 }, 100);
  const p = insertClip(storeClip(placed(first), clip), clip, 100);
  const pose = compileTimeline(p);
  assert.equal(pose(200).gaze_lr, .5);
  assert.equal(pose(300).gaze_ud, .5);
  assert.equal(pose(300).jaw_open, 2 / 3);
  const jaw = p.items.find(i => i.track === "jaw")!;
  assert.equal(placedSteps(clip, jaw)[0].step.gazePath, undefined);
  assert.equal(compileTimeline({ ...p, items: [jaw] })(400).gaze_lr, .5);
  assert.equal(compileTimeline({ ...p, follow: true })(400).lid_bl, .4);
});

test("a later sparse change takes over only its axis and suppresses future turns there", () => {
  const clip = stroke([center, right, up, { x: .5, y: 1 }]);
  clip.steps.push({ offsetMs: 50, durationMs: 50, values: { gaze_lr: .1 }, mode: "target", easing: "linear" });
  const pose = compileClip(clip);
  assert.equal(pose(50).gaze_lr, .75);
  assert.equal(pose(250).gaze_lr, .1);
  assert.equal(pose(250).gaze_ud, 1);
  assert.deepEqual(pose.lanes.get("gaze_lr")!.map(t => t.start), [0, 50]);
});

test("closed loops and dense strokes use calibrated peak speed once per logical step", () => {
  const loop = placed(stroke([center, right, center], 100));
  const row = loop.items[0];
  const diag = evaluateTimelineDiagnostics(loop, profile);
  assert.equal(diag.speeds.get(row.id)!.peakDegPerSec, 800);
  assert.equal(diag.speedWarnings.length, 1);
  const steps = diag.stepMinDurations.get(row.id)!;
  assert.deepEqual(steps.map(s => [s.travelDeg, s.minMs]), [[80, 400]]);
  const fixed = repairInstanceMinDurations(loop, row.id, steps, 400, profile)!;
  assert.deepEqual(evaluateTimelineDiagnostics(fixed, profile).speedWarnings, []);
  const dense = placed(stroke(Array.from({ length: 64 }, (_, i) => ({ x: .5 + i / 126, y: .5 })), 100));
  const result = evaluateTimelineDiagnostics(dense, profile);
  assert.equal(result.stepMinDurations.get(dense.items[0].id)![0].minMs, 200);
  const custom = defaults();
  Object.assign(custom.servos.find(s => s.id === "gaze_lr")!, { min: 40, mid: 50, max: 90, reverse: true });
  const cross = placed(stroke([center, { x: 0, y: .5 }, right], 200));
  assert.equal(evaluateTimelineDiagnostics(cross, custom).speeds.get(cross.items[0].id)!.peakDegPerSec, 600);
});

test("a gaze path can be limited by the calibrated following lids", () => {
  const p = { ...placed(stroke([center, { x: .5, y: 0 }, center], 150)), follow: true };
  const custom = defaults();
  Object.assign(custom.servos.find(s => s.id === "lid_tl")!, { min: 0, mid: 90, max: 180 });
  const diag = evaluateTimelineDiagnostics(p, custom);
  const floor = diag.stepMinDurations.get(p.items[0].id)![0];
  assert.equal(floor.bottleneckServoId, "lid_tl");
  assert.equal(floor.minMs, 360);
  assert.equal(diag.speedWarnings.filter(w => w.servoId === "lid_tl").length, 1);
});

test("validation rejects malformed or mismatched paths and preserves existing steps through normalization", () => {
  const clip = stroke([center, right]);
  const p = placed(clip);
  for (const path of [null, {}, [], [right], [right, right], [right, center],
    [null, right], [{ x: -1, y: 0 }, right], [{ x: .5, y: NaN }, right], [{ x: "0", y: 1 }, right],
    [...Array(64).fill(center), right]]) {
    const invalid = structuredClone(p);
    Object.assign(invalid.clips[0].steps[0], { gazePath: path });
    assert.throws(() => validateProject(invalid));
    assert.throws(() => storeClip(newProject(), invalid.clips[0]));
  }
  for (const mode of ["rest", "delta"] as const) {
    const invalid = structuredClone(p);
    invalid.clips[0].steps[0].mode = mode;
    assert.throws(() => validateProject(invalid));
  }
  clip.steps[0].easing = "easeOut";
  assert.deepEqual(targetDraft(clip).steps[0].gazePath, [center, right]);
  assert.deepEqual(validateProject(p).clips[0].steps[0].gazePath, [center, right]);
  const mouth = { ...p.items[0], id: "mouth", track: "mouth" };
  assert.throws(() => validateProject({ ...p, items: [mouth], clips: [
    { ...clip, steps: [{ ...clip.steps[0], values: {} }] },
  ] }));
});
