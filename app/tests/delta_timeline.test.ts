import { test } from "node:test";
import assert from "node:assert/strict";
import { angle, defaults } from "../core/hardware";
import { legacyDemonstration, projectWithPresets } from "../core/demonstration";
import {
  MAX_CLIP_STEPS,
  addClipStep,
  removeClipStep,
  setClipStepDuration,
  setClipStepGap,
  setClipTotalDuration,
  clipStepTiming,
  blinkClip,
  placedSteps,
  itemStepTimings,
  instanceKey,
  projectLimitMs,
  jawBeat,
  newProject,
  preset,
  rest,
  type ActionMode,
  type Clip,
  type Easing,
  type Item,
  type Project,
  type StepTiming,
} from "../core/model";
import {
  editInstanceStepDuration,
  editInstanceStepGap,
  dragInstanceDivider,
  repairInstanceMinDurations,
  checkDurationRepair,
  bundleItemsAsClip,
  resizeInstanceEdge,
  moveOrResizeInstance,
  snapInsertStart,
  snapMoveInstance,
  snapResizeInstanceEdge,
  snapThresholdMs,
  deleteInstance,
  explodeItem,
  insertClip,
  storeClip,
} from "../core/timeline";
import {
  compileTimeline,
  clipMinDuration,
  computeItemMinDuration,
  ease,
  evaluateTimeline,
  evaluateTimelineDiagnostics,
  itemSpeedInfo,
} from "../core/motion";
import { validateProject } from "../core/project";

// Fixed calibration for hand-computed timing examples. Keep the 36° jaw,
// 60° pan, and 40° inner brow cases independent of new factory endpoints.
const profile = defaults();
for (const [id, min, mid, max] of [
  ["JL", 54, 72, 90], ["JR", 90, 108, 126],
  ["gaze_lr", 60, 90, 120], ["brow_l_head", 70, 90, 110],
] as const) Object.assign(profile.servos.find(s => s.id === id)!, { min, mid, max });
function near(actual: number, expected: number, epsilon = 1e-10) {
  assert.ok(Math.abs(actual - expected) <= epsilon, actual + " != " + expected);
}
function jaw(value: number, duration = 100, mode: ActionMode = "delta"): Clip {
  const clip = preset("下颌", { jaw_open: value }, duration);
  clip.steps[0].mode = mode;
  return clip;
}
// Old projects retain the original 80/60/80 ms blink after reopening.
function legacyBlink() {
  return setClipStepDuration(setClipStepDuration(blinkClip(), 0, 80), 1, 80);
}
function arrange(...placements: [Clip, number][]) {
  let p = newProject();
  for (const [c, start] of placements) {
    if (!p.clips.some((clip) => c.id === clip.id)) p.clips.push(c);
    p = insertClip(p, c, start);
  }
  return p;
}
function equivalent(a: Project, b: Project, end: number) {
  const x = compileTimeline(a),
    y = compileTimeline(b);
  for (let t = 0; t <= end; t += 0.5) assert.deepEqual(x(t), y(t), "t=" + t);
}

test("author up to four targets, with return-to-rest, independent durations and pauses", () => {
  assert.equal(MAX_CLIP_STEPS, 4);
  const first = preset("眨眼挑眉", { lid_tl: 0, brow_l_head: .7 }, 81);
  const added = addClipStep(first);
  assert.equal(added.selectedStep, 1);
  assert.deepEqual(added.clip.steps[1], { offsetMs: 122, durationMs: 81, easing: "linear",
    mode: "target", values: { lid_tl: rest.lid_tl, brow_l_head: .5 } });
  const third = addClipStep(added.clip);
  assert.deepEqual(third.clip.steps[2].values, added.clip.steps[1].values);
  assert.notEqual(third.clip.steps[2].values, added.clip.steps[1].values);
  const fourth = addClipStep(third.clip);
  assert.deepEqual(addClipStep(fourth.clip), fourth);
  assert.equal(fourth.clip.steps.length, 4);

  const timed = setClipStepDuration(setClipStepGap(fourth.clip, 2, 13.8), 1, 104.6);
  assert.deepEqual(clipStepTiming(timed), { sequential: true, totalMs: 444,
    stepDurations: [81, 105, 81, 81], gaps: [0, 41, 14, 41] });
  const removed = removeClipStep(timed, 1);
  assert.equal(removed.selectedStep, 1);
  assert.deepEqual(clipStepTiming(removed.clip), { sequential: true, totalMs: 298,
    stepDurations: [81, 81, 81], gaps: [0, 14, 41] });
  assert.deepEqual(clipStepTiming(removeClipStep(timed, 0).clip).gaps, [0, 14, 41]);
  assert.equal(removeClipStep(timed, 3).selectedStep, 2);
  assert.deepEqual(removeClipStep(first, 0), { clip: first, selectedStep: 0 });
  assert.equal(setClipStepDuration(first, 0, -200).durationMs, 20);
  assert.equal(setClipStepDuration(first, 0, 900_000).durationMs, 600_000);
  assert.equal(clipStepTiming(setClipStepGap(timed, 2, 650_000)).gaps[2], 600_000);
  assert.equal(clipStepTiming(setClipStepGap(timed, 2, -25)).gaps[2], 0);
  assert.equal(setClipStepGap(timed, 0, 10), timed);
  assert.equal(first.steps.length, 1);
  for (const clip of [first, added.clip, third.clip, fourth.clip, timed, removed.clip])
    validateProject(arrange([clip, 0]));
});

test("total duration packs integral endpoints exactly, including lopsided steps at the authoring floor", () => {
  const blink = legacyBlink();
  assert.deepEqual(clipStepTiming(setClipTotalDuration(blink, 440)), {
    sequential: true, totalMs: 440, stepDurations: [160, 160], gaps: [0, 120],
  });
  const skew = setClipStepDuration(setClipStepGap(addClipStep(blink).clip, 2, 5123), 1, 600_000);
  for (const [request, total] of [[0, 60], [60, 60], [61, 61], [103.6, 104], [999_999, 600_000]]) {
    const clip = setClipTotalDuration(skew, request);
    const last = clip.steps.at(-1)!;
    assert.equal(clip.durationMs, total);
    assert.equal(clip.steps[0].offsetMs, 0);
    assert.equal(last.offsetMs + last.durationMs, total);
    assert.ok(clipStepTiming(clip).sequential);
    assert.ok(clip.steps.every(s => s.durationMs >= 20 && Number.isInteger(s.durationMs) && Number.isInteger(s.offsetMs)));
    validateProject(arrange([clip, 0]));
  }
  const parallel = { ...blink, steps: blink.steps.map(s => ({ ...s, offsetMs: 20 })) };
  assert.equal(setClipStepGap(parallel, 1, 30), parallel);
  const scaled = setClipTotalDuration(parallel, 40);
  assert.deepEqual(scaled.steps.map(s => [s.offsetMs, s.durationMs]), [[0, 40], [0, 40]]);
  validateProject(arrange([scaled, 0]));
});

test("placed steps preserve source indices and exact instance timing through playback, resizing, saves and clip updates", () => {
  const clip = legacyBlink();
  clip.steps[1].values = { ...clip.steps[1].values, gaze_lr: 0 };
  const p = arrange([clip, 123], [clip, 710]);
  const [eye, lid] = p.items;
  assert.deepEqual([eye.track, lid.track], ["gaze", "lids"]);
  const timings = [{ offsetMs: 0, durationMs: 91.5 }, { offsetMs: 142, durationMs: 78 }];
  const custom = moveOrResizeInstance(p, eye.id, { stepTimings: timings })!;
  assert.deepEqual(custom.items.slice(0, 2).map(i => i.stepTimings), [timings, timings]);
  assert.equal(custom.items[2].stepTimings, undefined);
  const [gaze] = placedSteps(clip, custom.items[0]);
  assert.equal(gaze.stepIndex, 1);
  assert.deepEqual([gaze.step.offsetMs, gaze.step.durationMs, gaze.end], [265, 78, 343]);
  assert.deepEqual(placedSteps(clip, custom.items[1]).map(s => s.stepIndex), [0, 1]);
  near(evaluateTimeline(custom, 123 + 91.5 / 2).lid_tl, .25);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(custom))), custom);
  const moved = moveOrResizeInstance(custom, lid.id, { startMs: 101 })!;
  assert.deepEqual(moved.items[0].stepTimings, timings);
  const scaled = moveOrResizeInstance(custom, lid.id, { durationMs: 330 })!;
  const expected = [{ offsetMs: 0, durationMs: 137.25 }, { offsetMs: 213, durationMs: 117 }];
  assert.deepEqual(scaled.items.slice(0, 2).map(i => itemStepTimings(clip, i)), [expected, expected]);
  assert.deepEqual(itemStepTimings(clip, { ...lid, durationMs: 330, stepTimings: [] }),
    [{ offsetMs: 0, durationMs: 120 }, { offsetMs: 210, durationMs: 120 }]);

  const sameCount = storeClip(scaled, setClipStepDuration(clip, 1, 90));
  assert.deepEqual(sameCount.items[0].stepTimings, expected);
  const added = addClipStep(clip).clip;
  added.steps[2].values.jaw_open = 1;
  const changedCount = storeClip(scaled, added);
  assert.ok(changedCount.items.every(i => !Object.hasOwn(i, "stepTimings")));
  assert.equal(changedCount.items.filter(i => i.track === "jaw").length, 2);
  validateProject(changedCount);
});

test("project validation rejects malformed per-instance timings and allows fractional boundaries", () => {
  const clip = legacyBlink(), p = arrange([clip, 30]);
  const a = { offsetMs: 0, durationMs: 80 }, b = { offsetMs: 140, durationMs: 80 };
  const withTimings = (stepTimings: unknown) => ({ ...p, items: [{ ...p.items[0], stepTimings }] });
  for (const invalid of [null, {}, [], [a], [a, b, b], [a, null], Array(2),
    [a, { ...b, offsetMs: -1 }], [a, { ...b, offsetMs: NaN }], [a, { ...b, durationMs: 0 }],
    [a, { ...b, durationMs: Infinity }], [a, { ...b, durationMs: 80.00001 }]])
    assert.throws(() => validateProject(withTimings(invalid)), /Invalid project/);
  for (const valid of [undefined, [a, b], [a, { ...b, durationMs: 80 + 1e-8 }]])
    assert.doesNotThrow(() => validateProject(withTimings(valid)));
  const rounded = validateProject(withTimings([a, { ...b, durationMs: 80 + 1e-8 }]));
  const stretched = moveOrResizeInstance(rounded, rounded.items[0].id, { durationMs: 10_000 })!;
  const last = stretched.items[0].stepTimings![1];
  assert.equal(last.offsetMs + last.durationMs, 10_000);
  validateProject(stretched);
});

test("segment diagnostics pick the limiting servo on any linked track using actual timing and the preceding pose", () => {
  const clip = legacyBlink();
  clip.steps[0].values.jaw_open = 1;
  const third = addClipStep(clip).clip;
  const p = arrange([third, 0]);
  const id = p.items[0].id;
  const timings = [{ offsetMs: 0, durationMs: 150 }, { offsetMs: 190, durationMs: 50 }, { offsetMs: 270, durationMs: 40 }];
  const custom = moveOrResizeInstance(p, id, { durationMs: 310, stepTimings: timings })!;
  const diag = evaluateTimelineDiagnostics(custom, profile);
  const [close, open, hold] = diag.stepMinDurations.get(id)!;
  assert.deepEqual(close, { minMs: 288, bottleneckServoId: "JL", bottleneckDof: "jaw_open", travelDeg: 36, maxDegPerSec: 125, tooFast: true });
  assert.deepEqual(open, { minMs: 150, bottleneckServoId: "lid_tl", bottleneckDof: "lid_tl", travelDeg: 30, maxDegPerSec: 200, tooFast: true });
  assert.deepEqual(hold, { minMs: 1, bottleneckServoId: null, bottleneckDof: null, travelDeg: 0, maxDegPerSec: 0, tooFast: false });
  for (const row of custom.items) assert.equal(diag.resizeMinDurations.get(row.id)!.minMs, 930);
  const atFloor = moveOrResizeInstance(custom, id, { durationMs: 930 })!;
  assert.ok(evaluateTimelineDiagnostics(atFloor, profile).stepMinDurations.get(id)!.every(s => !s.tooFast));
  const closed = preset("闭眼张嘴", { ...clip.steps[0].values }, 150);
  const preceded = arrange([closed, 0], [third, 150]);
  const after = evaluateTimelineDiagnostics(preceded, profile).stepMinDurations.get(preceded.items.at(-1)!.id)!;
  assert.equal(after[0].minMs, 1);
  assert.equal(after[1].minMs, 150);
  const nudge = preset("轻移", { gaze_lr: .51 }, 200);
  nudge.steps[0].durationMs = 10;
  const short = arrange([nudge, 0]);
  const small = evaluateTimelineDiagnostics(short, profile);
  assert.equal(small.stepMinDurations.get(short.items[0].id)![0].minMs, 20);
  assert.equal(small.resizeMinDurations.get(short.items[0].id)!.minMs, 400);
});
test("editing a duration or pause shifts later segments on every linked row and rejects blocked expansion atomically", () => {
  const clip = addClipStep(legacyBlink()).clip;
  clip.steps[0].values.gaze_lr = 1;
  const blocker = preset("占用眼皮", { lid_tl: 0 }, 500);
  const p = arrange([clip, 50], [blocker, 410]);
  const before = structuredClone(p), id = p.items[0].id;
  const clamped = editInstanceStepDuration(p, id, 1, -5, 75)!;
  const paused = editInstanceStepGap(clamped, id, 2, 45)!;
  const joined = editInstanceStepGap(paused, id, 1, -10)!;
  for (const [project, expected, total] of [
    [clamped, [[0, 80], [140, 75], [255, 80]], 335],
    [paused, [[0, 80], [140, 75], [260, 80]], 340],
    [joined, [[0, 80], [80, 75], [200, 80]], 280],
  ] as const) {
    for (const row of project.items.slice(0, 2)) {
      assert.equal(row.startMs, 50);
      assert.equal(row.durationMs, total);
      assert.deepEqual(row.stepTimings!.map(s => [s.offsetMs, s.durationMs]), expected);
    }
    assert.equal(project.items[2], p.items[2]);
    validateProject(project);
  }
  assert.equal(editInstanceStepDuration(p, id, 1, 105, 75), null);
  assert.equal(editInstanceStepGap(p, id, 2, 61), null);
  assert.equal(editInstanceStepGap(p, id, 0, 1), null);
  assert.equal(editInstanceStepDuration(p, id, 3, 50, 1), null);
  assert.equal(editInstanceStepDuration(p, id, 2, 1, 1)!.items[0].stepTimings![2].durationMs, 20);
  assert.deepEqual(p, before);
});

test("segment floors stay feasible after fractional resizing and on legacy siblings stretched by different amounts", () => {
  const clip = legacyBlink();
  clip.steps[0].values.jaw_open = 1;
  clip.steps[1].values.jaw_open = 0;
  const linked = arrange([clip, 0]);
  const [lids, jaw] = linked.items;
  jaw.durationMs /= 2;
  const diag = evaluateTimelineDiagnostics(linked, profile);
  assert.deepEqual(diag.stepMinDurations.get(lids.id)!.map(s => s.minMs), [576, 576]);
  assert.deepEqual(diag.stepMinDurations.get(jaw.id)!.map(s => s.minMs), [288, 288]);
  for (const anchor of linked.items) {
    const fixed = repairInstanceMinDurations(linked, anchor.id, diag.stepMinDurations.get(anchor.id)!,
      diag.resizeMinDurations.get(anchor.id)!.minMs)!;
    assert.deepEqual(fixed.items.map(i => i.durationMs), [1212, 606]);
    assert.ok([...evaluateTimelineDiagnostics(fixed, profile).stepMinDurations.values()].flat().every(s => !s.tooFast));
    validateProject(fixed);
  }
  const sample = arrange([legacyBlink(), 500]);
  const id = sample.items[0].id;
  const original = moveOrResizeInstance(sample, id, { durationMs: 106,
    stepTimings: [{ offsetMs: 0, durationMs: 25 }, { offsetMs: 25, durationMs: 81 }] })!;
  const scaled = moveOrResizeInstance(original, id, { durationMs: 106 * .622 })!;
  const floor = evaluateTimelineDiagnostics(scaled, profile).resizeMinDurations.get(id)!.minMs;
  const atFloor = moveOrResizeInstance(scaled, id, { durationMs: floor })!;
  assert.equal(atFloor.items[0].stepTimings![0].durationMs, 150);
  assert.ok(evaluateTimelineDiagnostics(atFloor, profile).stepMinDurations.get(id)!.every(s => !s.tooFast));
});

test("divider drags keep the outer edges fixed, enforce both joint floors, and reclaim pauses from either side", () => {
  const clip = blinkClip();
  clip.steps[0].values = { lid_tl: .1 };
  clip.steps[1].values.jaw_open = .5;
  const p = arrange([clip, 407]);
  const id = p.items[1].id;
  const mins = evaluateTimelineDiagnostics(p, profile).stepMinDurations.get(id)!.map(s => s.minMs);
  assert.deepEqual(mins, [120, 144]); // 24° lid closure, then 18° jaw opening.
  const joint = editInstanceStepGap(p, id, 1, 0)!;
  function check(base: Project, kind: "joint" | "end" | "start", target: number,
    expected: StepTiming[], hit: number | null) {
    const k = kind === "end" ? 0 : 1;
    const result = dragInstanceDivider(base, id, { kind, stepIndex: k }, target, mins);
    assert.equal(result.clampedStepIndex, hit);
    assert.equal(result.clampedMs, hit === null ? null : mins[hit]);
    assert.ok(result.project);
    for (const row of result.project.items) {
      assert.equal(row.startMs, 407);
      assert.equal(row.durationMs, base.items[0].durationMs);
      assert.deepEqual(itemStepTimings(clip, row), expected);
    }
    validateProject(result.project);
  }
  const pair = (left: number, offset: number, right: number) =>
    [{ offsetMs: 0, durationMs: left }, { offsetMs: offset, durationMs: right }];
  check(joint, "joint", 15, pair(120, 120, 200), 0);
  check(joint, "joint", 172, pair(172, 172, 148), null);
  check(joint, "joint", 240, pair(176, 176, 144), 1);
  check(p, "end", 10, pair(120, 220, 160), 0);
  check(p, "end", 190, pair(190, 220, 160), null);
  check(p, "end", 260, pair(220, 220, 160), null);
  check(p, "start", 270, pair(160, 236, 144), 1);
  check(p, "start", 188, pair(160, 188, 192), null);
  check(p, "start", 25, pair(160, 160, 220), null);
  assert.equal(dragInstanceDivider(p, id, { kind: "joint", stepIndex: 1 }, 90, mins).project, null);
  assert.equal(dragInstanceDivider(joint, id, { kind: "joint", stepIndex: 1 }, 75, [180, 180]).project, null);
  assert.equal(p.items[1].stepTimings, undefined);
});

test("repair grows only the short segments, preserves gaps and siblings, and fits where a proportional stretch would collide", () => {
  const clip = addClipStep(legacyBlink()).clip;
  clip.steps[0].values.jaw_open = 1;
  clip.steps[2].values.jaw_open = 0;
  const blocker = preset("占用下颌", { jaw_open: .5 }, 300);
  const p = arrange([clip, 100], [blocker, 1050]);
  const id = p.items[0].id;
  const timings = [{ offsetMs: 0, durationMs: 40 }, { offsetMs: 60, durationMs: 160 }, { offsetMs: 260, durationMs: 50 }];
  const custom = moveOrResizeInstance(p, id, { durationMs: 310, stepTimings: timings })!;
  const diag = evaluateTimelineDiagnostics(custom, profile);
  const steps = diag.stepMinDurations.get(id)!;
  assert.deepEqual(steps.map(s => s.tooFast), [true, false, true]);
  const total = diag.resizeMinDurations.get(id)!.minMs;
  assert.equal(total, 2232);
  assert.equal(moveOrResizeInstance(custom, id, { durationMs: total }), null);
  const repaired = repairInstanceMinDurations(custom, id, steps, total)!;
  for (const row of repaired.items.slice(0, 2)) {
    assert.equal(row.durationMs, 796);
    assert.deepEqual(row.stepTimings, [
      { offsetMs: 0, durationMs: 288 }, { offsetMs: 308, durationMs: 160 }, { offsetMs: 508, durationMs: 288 },
    ]);
  }
  assert.ok(evaluateTimelineDiagnostics(repaired, profile).stepMinDurations.get(id)!.every(s => !s.tooFast));
  const blocked = { ...custom, items: custom.items.map(i => i.clipId === blocker.id ? { ...i, startMs: 500 } : i) };
  assert.equal(repairInstanceMinDurations(blocked, id, steps, total), null);
  const single = arrange([jaw(1, 30, "target"), 0]);
  const fixed = repairInstanceMinDurations(single, single.items[0].id, [], 288)!;
  assert.equal(fixed.items[0].durationMs, 288);
  assert.equal(fixed.items[0].stepTimings, undefined);
  validateProject(repaired);
});

function repairOnScore(p: Project, id: string) {
  const diag = evaluateTimelineDiagnostics(p, profile);
  return checkDurationRepair(p, id, diag.stepMinDurations.get(id)!, diag.resizeMinDurations.get(id)!.minMs, profile);
}

test("a music cue starts earlier on all linked tracks without shifting any landing or the trailing hold", () => {
  const blink = setClipStepGap(legacyBlink(), 1, 100);
  blink.durationMs += 40;
  blink.steps[0].values.brow_l_head = 1;
  blink.steps[1].values.brow_l_head = .5;
  const p = { ...arrange([blink, 1000], [blink, 2000]), audioPath: "score.ogg" };
  const before = structuredClone(p);
  const fixed = repairOnScore(p, p.items[1].id).project!;
  assert.deepEqual(p, before);
  assert.deepEqual(fixed.clips, p.clips);
  assert.equal(fixed.audioPath, p.audioPath);
  assert.deepEqual(fixed.items.slice(2), p.items.slice(2));
  for (const row of fixed.items.slice(0, 2)) {
    assert.deepEqual([row.startMs, row.durationMs], [930, 370]);
    assert.deepEqual(row.stepTimings, [
      { offsetMs: 0, durationMs: 150 }, { offsetMs: 180, durationMs: 150 },
    ]);
    assert.equal(evaluateTimelineDiagnostics(fixed, profile).minDurations.get(row.id)!.tooFast, false);
  }
  const at = compileTimeline(fixed, profile), original = compileTimeline(p, profile);
  for (const t of [1080, 1260, 1300]) assert.deepEqual(at(t), original(t));
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(fixed))), fixed);
});

test("music timing repairs keep a single landing and refuse a blocked lead-in or a short internal gap", () => {
  const hit = jaw(1, 80, "target");
  const p = { ...arrange([hit, 500]), audioPath: "music.ogg" };
  const fixed = repairOnScore(p, p.items[0].id).project!;
  assert.equal(fixed.items[0].startMs, 292);
  assert.equal(fixed.items[0].durationMs, 288);
  assert.equal(compileTimeline(fixed, profile)(580).jaw_open, 1);
  assert.deepEqual(evaluateTimelineDiagnostics(fixed, profile).speedWarnings, []);
  for (const sequence of [
    arrange([hit, 0]),
    arrange([jaw(0, 390), 0], [hit, 500]),
    arrange([legacyBlink(), 500]),
  ]) {
    const project = { ...sequence, audioPath: "music.ogg" };
    const original = structuredClone(project);
    assert.deepEqual(repairOnScore(project, project.items.at(-1)!.id), { project: null, reason: "beat" });
    assert.deepEqual(project, original);
  }
});

test("editing a reopened action preserves the hold after its last segment", () => {
  const clip = { ...legacyBlink(), durationMs: 300 };
  const p = validateProject(JSON.parse(JSON.stringify(arrange([clip, 100]))));
  const reopened = p.clips.find(c => c.id === clip.id)!;
  assert.equal(setClipStepDuration(reopened, 0, 100).durationMs, 320);
  assert.equal(setClipStepGap(reopened, 1, 70).durationMs, 310);
  assert.equal(removeClipStep(reopened, 1).clip.durationMs, 160);
  const added = addClipStep(reopened).clip;
  assert.equal(added.steps[2].offsetMs, 340);

  const id = p.items[0].id;
  assert.equal(editInstanceStepDuration(p, id, 0, 100, 75)!.items[0].durationMs, 320);
  assert.equal(editInstanceStepGap(p, id, 1, 70)!.items[0].durationMs, 310);
  const short = moveOrResizeInstance(p, id, {
    durationMs: 260,
    stepTimings: [{ offsetMs: 0, durationMs: 40 }, { offsetMs: 100, durationMs: 80 }],
  })!;
  const diag = evaluateTimelineDiagnostics(short, profile);
  const repaired = repairInstanceMinDurations(short, id, diag.stepMinDurations.get(id)!,
    diag.resizeMinDurations.get(id)!.minMs)!;
  assert.deepEqual(repaired.items[0].stepTimings, [
    { offsetMs: 0, durationMs: 150 }, { offsetMs: 210, durationMs: 150 },
  ]);
  assert.equal(repaired.items[0].durationMs, 440);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(repaired))), repaired);
});

test("random access holds sparse state across gaps, stacks deltas and explicitly returns to rest", () => {
  const p = arrange(
    [jaw(0.4), 50],
    [jaw(0.3), 350],
    [jaw(-0.5), 500],
    [jaw(1, 200, "rest"), 800],
  );
  const at = compileTimeline({ ...p, items: [...p.items].reverse() });
  assert.deepEqual(at(0), rest);
  for (const [t, v] of [
    [1200, 0],
    [250, 0.4],
    [350, 0.4],
    [450, 0.7],
    [540, 0.5],
    [700, 0.2],
    [900, 0.1],
  ])
    near(at(t).jaw_open, v);
  assert.deepEqual(at(1000), rest);
});

test("a legacy step reaches its target at the placed end under either calibration", () => {
  const custom = defaults();
  custom.servos.find(s => s.id === "gaze_lr")!.max = 150; // 90° at rest to 150°
  const clip = preset("扫视", { gaze_lr: 1 }, 400);
  clip.steps[0].easing = "step";
  const p = arrange([clip, 37]);
  const at = compileTimeline(p, custom);
  for (const [ms, value] of [[36, .5], [37, .5], [137, .625], [187, .6875], [237, .75], [337, .875], [437, 1], [537, 1]]) {
    assert.equal(at(ms).gaze_lr, value);
    assert.equal(evaluateTimeline(p, ms).gaze_lr, value);
  }
});

test("v2 legacy easing and placement overrides load, play and save as uniform linear motion", () => {
  const clip = jaw(1, 400, "target");
  const clean = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  const curves: Easing[] = ["linear", "easeInOut", "easeIn", "easeOut", "step"];
  for (const curve of curves) {
    const legacy = structuredClone(clean);
    legacy.clips[0].steps[0].easing = curve;
    for (const override of [undefined, ...curves]) {
      legacy.items[0].easingOverride = override;
      const json = JSON.stringify(legacy);
      const loaded = validateProject(JSON.parse(json));
      assert.deepEqual(loaded, clean);
      assert.deepEqual(validateProject(legacy), clean);
      assert.equal(JSON.stringify(legacy), json);
      assert.deepEqual(validateProject(JSON.parse(JSON.stringify(loaded))), clean);
      for (const project of [legacy, loaded]) {
        const at = compileTimeline(project);
        for (const phase of [-.25, 0, .25, .5, .75, 1, 1.25]) {
          const expected = Math.max(0, Math.min(phase, 1));
          assert.equal(ease(curve, phase), expected);
          assert.equal(at(phase * 400).jaw_open, expected);
        }
        const diag = evaluateTimelineDiagnostics(project, profile);
        const id = project.items[0].id;
        assert.equal(diag.speeds.get(id)!.peakDegPerSec, 90); // 36° / 0.4 s
        assert.equal(diag.stepMinDurations.get(id)![0].minMs, 288);
      }
    }
  }
  assert.throws(() => validateProject({ ...clean, items: [{ ...clean.items[0], easingOverride: "unknown" }] }));
  assert.throws(() => validateProject({ ...clean, clips: [{ ...clip, steps: [{ ...clip.steps[0], easing: "unknown" }] }] }));
});

test("resize scales offsets, duration and physical speed", () => {
  const clip = jaw(0.5, 400);
  clip.steps[0].offsetMs = 100;
  clip.steps[0].durationMs = 200;
  const p = arrange([clip, 100]);
  for (const scale of [1, 0.5, 5]) {
    const i = { ...p.items[0], durationMs: clip.durationMs * scale };
    const next = { ...p, items: [i] };
    near(evaluateTimeline(next, 100 + 200 * scale).jaw_open, 0.25);
    near(itemSpeedInfo(next, i, profile).peakDegPerSec, 90 / scale);
  }
});

test("clamps both endpoints, reports opposed calibrated limits and accumulates from the clamped state", () => {
  const c = jaw(0.7),
    p = arrange([c, 0], [c, 200], [jaw(-0.5), 400], [jaw(-0.8), 600]);
  const custom = defaults();
  custom.servos.find((s) => s.id === "JL")!.min = 47;
  custom.servos.find((s) => s.id === "JR")!.max = 138;
  const { violations } = evaluateTimelineDiagnostics(p, custom);
  assert.equal(violations.length, 2);
  assert.deepEqual(violations[0], {
    itemId: p.items[1].id,
    clipId: c.id,
    track: "jaw",
    dof: "jaw_open",
    servoIds: ["JL", "JR"],
    timeMs: 300,
    rawValue: 1.4,
    clampedValue: 1,
    side: "max",
    limitDeg: { JL: 47, JR: 138 },
  });
  assert.deepEqual(violations[1].limitDeg, { JL: 90, JR: 90 });
  assert.equal(violations[1].side, "min");
  assert.equal(evaluateTimeline(p, 300).jaw_open, 1);
  assert.equal(evaluateTimeline(p, 500).jaw_open, 0.5);
  assert.equal(evaluateTimeline(p, 750).jaw_open, 0);
  for (let t = 0; t <= 700; t += 7)
    assert.ok(
      Object.values(evaluateTimeline(p, t)).every((v) => v >= 0 && v <= 1),
    );
});

test("a 60° SG90 move uses the full duration and reaches its 200°/s limit at 300 ms", () => {
  const left = preset("左", { gaze_lr: 0 }, 200);
  const right = preset("右", { gaze_lr: 1 }, 400);
  const p = arrange([left, 0], [right, 200]);
  const item = p.items[1];
  for (const [duration, peak, tooFast] of [[400, 150, false], [300, 200, false], [100, 600, true]] as const) {
    item.durationMs = duration;
    const diag = evaluateTimelineDiagnostics(p, profile);
    const floor = diag.minDurations.get(item.id)!;
    assert.deepEqual([floor.travelDeg, floor.minMs, floor.tooFast], [60, 300, tooFast]);
    assert.deepEqual(diag.speeds.get(item.id), { peakDegPerSec: peak, maxLimitDegPerSec: 200, overSpeed: tooFast });
    assert.deepEqual(diag.speedWarnings.map(w => w.degPerSec), tooFast ? [600] : []);
    assert.equal(evaluateTimeline(p, 200 + duration / 2).gaze_lr, .5);
    assert.equal(evaluateTimeline(p, 200 + duration).gaze_lr, 1);
  }
});

test("both MG996R jaw servos take at least 288 ms for 36° and use all 400 ms when available", () => {
  const c = jaw(1, 400, "target");
  const p = arrange([c, 0]);
  assert.equal(clipMinDuration(c, profile).minMs, 288);
  assert.deepEqual(itemSpeedInfo(p, p.items[0], profile), {
    peakDegPerSec: 90, maxLimitDegPerSec: 125, overSpeed: false,
  });
  const at = compileTimeline(p);
  for (const [ms, value] of [[0, 0], [100, .25], [200, .5], [300, .75], [400, 1]])
    assert.equal(at(ms).jaw_open, value);
});

test("a 20° MG90S brow step rounds its 225°/s travel time up to an 89 ms resize floor", () => {
  const clip = preset("挑眉", { brow_l_head: 1 }, 100);
  const p = arrange([clip, 0]);
  const item = p.items[0];
  for (const [ms, tooFast, overSpeed] of [[89, false, false], [88.9, true, false], [88, true, true]] as const) {
    item.durationMs = ms;
    const diag = evaluateTimelineDiagnostics(p, profile);
    const floor = diag.minDurations.get(item.id)!;
    assert.deepEqual([floor.minMs, floor.maxDegPerSec, floor.tooFast], [89, 225, tooFast]);
    assert.equal(diag.speeds.get(item.id)!.overSpeed, overSpeed);
  }
});

test("a small moving step gets a full PWM cycle before scaling its minimum to the whole clip", () => {
  const c = preset("轻移", { gaze_lr: .51 }, 200);
  c.steps[0].durationMs = 10;
  const p = arrange([c, 0]);
  assert.equal(clipMinDuration(c, profile).minMs, 400);
  assert.equal(clipMinDuration(c, profile).tooFast, true);
  assert.equal(itemSpeedInfo(p, p.items[0], profile).overSpeed, false);
  p.items[0].durationMs = 800;
  near(evaluateTimeline(p, 20).gaze_lr, .505);
  assert.equal(evaluateTimeline(p, 40).gaze_lr, .51);
  c.steps[0].values.gaze_lr = .501; // Both calibrated endpoints round to 90°.
  assert.equal(evaluateTimeline(p, 0).gaze_lr, .5);
  assert.equal(evaluateTimeline(p, 40).gaze_lr, .501);
  assert.equal(itemSpeedInfo(p, p.items[0], profile).peakDegPerSec, 0);
});

test("speed warnings use the individual servo caps, actual start state and calibrated step travel", () => {
  const c = jaw(0.8, 80);
  const gaze = preset("扫视", { gaze_lr: 1 }, 50);
  const p = arrange([c, 0], [gaze, 0]);
  const diag = evaluateTimelineDiagnostics(p, profile);
  assert.deepEqual(
    diag.speedWarnings.map((w) => [w.servoId, w.degPerSec, w.limitDegPerSec]),
    [
      ["JL", 362.5, 125],
      ["JR", 362.5, 125],
      ["gaze_lr", 600, 200],
    ],
  );
  assert.deepEqual(itemSpeedInfo(p, p.items[0], profile), {
    peakDegPerSec: 362.5,
    maxLimitDegPerSec: 125,
    overSpeed: true,
  });
  const same = arrange([jaw(0), 0]);
  assert.deepEqual(
    evaluateTimelineDiagnostics(same, profile).speedWarnings,
    [],
  );
  assert.equal(itemSpeedInfo(same, same.items[0], profile).peakDegPerSec, 0);
});

test("exploding and rebundling a legacy blink preserves timing and holds with linear steps", () => {
  const blink = legacyBlink();
  const p = { ...newProject(), clips: [blink] };
  const show = insertClip(p, blink, 113);
  show.items[0].durationMs = 330;
  show.items[0].easingOverride = "easeOut";
  const split = explodeItem(show, show.items[0].id);
  assert.ok(split.clips.every(c => c.steps.every(s => s.easing === "linear")));
  assert.equal(validateProject(split), split);
  assert.deepEqual(
    split.items.map((i) => [i.startMs, i.durationMs]),
    [
      [113, 120],
      [323, 120],
    ],
  );
  equivalent(show, split, 700);
  const saved = bundleItemsAsClip(
    split,
    split.items.map((i) => i.id),
    "慢眨",
  );
  const bundle = saved.clips.at(-1)!;
  assert.equal(bundle.name, "慢眨");
  assert.equal(bundle.steps.length, 2);
  assert.ok(bundle.steps.every(s => s.easing === "linear"));
  equivalent(show, insertClip({ ...saved, items: [] }, bundle, 113), 700);
});

test("bundling selected lanes projects sparse channels and preserves each independent stretch", () => {
  const p = projectWithPresets(),
    laugh = p.clips.find((c) => c.name === "Laugh")!;
  const show = insertClip(p, laugh, 12);
  show.items[1].startMs = 112;
  show.items[1].durationMs = 600;
  const bundled = bundleItemsAsClip(
    show,
    show.items.map((i) => i.id),
    "合奏",
  );
  const clip = bundled.clips.at(-1)!;
  const replay = insertClip({ ...bundled, items: [] }, clip, 12);
  equivalent(show, validateProject(replay), 1400);
  const split = explodeItem(show, show.items[0].id);
  equivalent(show, validateProject(split), 1400);
});

test("v1 sparse keyframes and independent item fades migrate to clean, round-trippable v2", () => {
  const legacy = {
    version: 1,
    name: "旧工程",
    audioPath: "theme.wav",
    follow: false,
    clips: [
      {
        id: "c",
        name: "旧动作",
        durationMs: 1000,
        keys: [
          { at: 0, values: { jaw_open: 0.2 } },
          { at: 0.5, values: { gaze_lr: 0.8 } },
          { at: 1, values: { jaw_open: 0.8 } },
        ],
      },
    ],
    items: [
      {
        id: "j",
        clipId: "c",
        track: "jaw",
        startMs: 50,
        durationMs: 500,
        fadeMs: 100,
        easingOverride: "easeInOut",
      },
      {
        id: "g",
        clipId: "c",
        track: "gaze",
        startMs: 50,
        durationMs: 1000,
        fadeMs: 0,
        easingOverride: "step",
      },
    ],
  };
  const next = validateProject(legacy);
  assert.equal(next.version, 2);
  assert.equal(next.name, legacy.name);
  assert.equal(next.clips.find(c => c.id === "c")?.name, legacy.clips[0].name);
  assert.ok(next.clips.every(c => c.steps.every(s => s.easing === "linear")));
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(next))), next);
  assert.doesNotMatch(JSON.stringify(next), /"keys"|"fadeMs"|"easingOverride"/);
  assert.deepEqual(
    next.items.map((i) => [i.id, i.track, i.startMs, i.durationMs]),
    [
      ["j", "jaw", 50, 500],
      ["g", "gaze", 50, 1000],
    ],
  );
  const pose = compileTimeline(next);
  for (let t = 0; t <= 500; t += 1)
    near(
      pose(50 + t).jaw_open,
      (0.2 + (0.6 * t) / 500) * Math.min(1, t / 100, (500 - t) / 100),
      1e-5,
    );
  near(pose(1000).gaze_lr, 0.8);
  assert.deepEqual(pose(1050), rest);
  assert.throws(() =>
    validateProject({
      ...legacy,
      items: [{ ...legacy.items[0], fadeMs: 300 }],
    }),
  );
});

test("factories, fresh drafts and additional steps all use linear timing", () => {
  const clips = [...projectWithPresets().clips, jawBeat(), preset("", { gaze_lr: .5 }, 500), preset("往返", { gaze_lr: 1 }, 600, true)];
  for (const clip of clips) {
    assert.ok(clip.steps.every(s => s.easing === "linear"), clip.name);
    const legacy = structuredClone(clip);
    legacy.steps.at(-1)!.easing = "easeOut";
    assert.equal(addClipStep(legacy).clip.steps.at(-1)!.easing, "linear");
  }
});

test("all factory clips and jawBeat fit at their authored durations after any other built-in clip", () => {
  const profile = defaults();
  const project = projectWithPresets();
  project.clips.push(jawBeat());
  for (const previous of project.clips) {
    const first = insertClip(project, previous, 0);
    for (const next of project.clips) {
      const pair = insertClip(first, next, previous.durationMs);
      const diag = evaluateTimelineDiagnostics(pair, profile);
      const sequence = previous.name + " → " + next.name;
      assert.deepEqual(diag.speedWarnings, [], sequence);
      for (const item of pair.items) {
        const floor = diag.instanceMinDurations.get(instanceKey(item))!;
        assert.ok(!floor.tooFast && item.durationMs > floor.minMs, sequence);
      }
    }
  }
});

test("demonstration keeps the authored durations, has no limit violations and ends at the natural pose", () => {
  const p = validateProject(legacyDemonstration());
  for (const [name, tracks] of [
    ["Laugh", ["jaw", "lips", "cheeks"]],
    ["Go Home", ["gaze", "lids", "brows", "jaw", "lips", "cheeks", "tongue"]],
  ] as const) {
    const clip = p.clips.find(c => c.name === name)!;
    const rows = p.items.filter(i => i.clipId === clip.id);
    assert.deepEqual(rows.map(i => i.track), tracks);
    assert.ok(rows[0].instanceId && rows.every(i => i.instanceId === rows[0].instanceId));
  }
  const diagnostics = evaluateTimelineDiagnostics(p, profile);
  assert.deepEqual(diagnostics.violations, []);
  assert.deepEqual(diagnostics.speedWarnings, []);
  for (const i of p.items) {
    const floor = diagnostics.minDurations.get(i.id)!;
    assert.equal(i.durationMs, p.clips.find(c => c.id === i.clipId)!.durationMs);
    assert.ok(i.durationMs > floor.minMs);
    assert.equal(floor.tooFast, false);
    assert.equal(
      diagnostics.instanceMinDurations.get(instanceKey(i))!.tooFast,
      false,
    );
  }
  const blink = p.items.find(
    (i) => p.clips.find((c) => c.id === i.clipId)?.name === "Blink",
  )!;
  assert.equal(blink.durationMs, 380);
  assert.deepEqual(
    [...new Set(p.items.map((i) => i.instanceId))].map((id) => {
      const item = p.items.find((i) => i.instanceId === id)!;
      return p.clips.find((c) => c.id === item.clipId)!.name;
    }),
    ["Look Left", "Blink", "Look Right", "Startled", "Laugh", "Go Home"],
  );
  assert.deepEqual(evaluateTimeline(p, 8000), rest);
});

test("v2 combined rows split by all clip steps and retain IDs, timing and linked editing", () => {
  const clip = preset("表情", { jaw_open: .6, cheek_ul: 1 }, 500);
  clip.steps[0].durationMs = 250;
  clip.steps.push({ ...clip.steps[0], offsetMs: 250, values: {lip_lr: .05} });
  const expected = arrange([clip, 100], [clip, 1800]);
  const rows = expected.items.map(i => ({ ...i, durationMs: 700, easingOverride: "easeIn" as const }));
  const saved = { ...expected, items: rows.filter(i => i.track !== "cheeks")
    .map(i => i.track === "lips" ? { ...i, track: "mouth" } : i) };
  const original = structuredClone(saved);
  const migrated = validateProject(saved);
  assert.deepEqual(saved, original);
  assert.equal(new Set(migrated.items.map(i => i.id)).size, 6);
  for (const item of saved.items.filter(i => i.track === "mouth")) {
    const siblings = migrated.items.filter(i => i.instanceId === item.instanceId);
    assert.deepEqual(siblings.map(i => i.track), ["jaw", "lips", "cheeks"]);
    assert.equal(siblings[1].id, item.id);
    for (const row of siblings) {
      assert.equal(row.startMs, item.startMs);
      assert.equal(row.durationMs, item.durationMs);
      assert.ok(!Object.hasOwn(row, "easingOverride"));
      assert.equal(row.clipId, item.clipId);
    }
    assert.equal(deleteInstance(migrated, siblings[2].id).items.length, 3);
  }
  equivalent(migrated, { ...expected, items: rows }, 2550);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(migrated))), migrated);
});

test("v2 single-sided and silent legacy combined rows keep just the applicable lane", () => {
  for (const [values, track] of [
    [{lip_ur: .25}, "lips"], [{cheek_ll: .78}, "cheeks"], [{jaw_open: .9}, "lips"],
  ] as const) {
    const clip = preset("旧片段", values, 500);
    const old = { id: "original", clipId: clip.id, startMs: 71, durationMs: 625, track: "mouth" };
    const migrated = validateProject({ ...newProject(), clips: [clip], items: [old] });
    assert.equal(migrated.items.length, 1);
    const item = migrated.items[0];
    assert.equal(item.id, old.id);
    assert.equal(item.track, track);
    assert.equal(item.startMs, old.startMs);
    assert.equal(item.durationMs, old.durationMs);
    if ("jaw_open" in values) {
      assert.deepEqual(evaluateTimeline(migrated, 696), rest);
      const renamed = storeClip(migrated, { ...clip, name: "改名" });
      assert.deepEqual(renamed.items, migrated.items);
      const updated = storeClip(renamed, { ...clip, steps: [{ ...clip.steps[0], values: { lip_ul: .2 } }] });
      assert.deepEqual(updated.items.map(i => i.track), ["lips"]);
      assert.equal(updated.items[0].id, item.id);
      assert.equal(updated.items[0].legacyPlaceholder, undefined);
      assert.equal(validateProject(updated), updated);
      assert.throws(() => validateProject({ ...migrated, items: [{ ...item, legacyPlaceholder: undefined }] }));
    }
    assert.deepEqual(validateProject(JSON.parse(JSON.stringify(migrated))), migrated);
  }
});

test("empty combined v1 and v2 clips fall back to one lips block and hold the previous pose", () => {
  const durationMs = 400;
  const c = preset("空动作", {}, durationMs);
  const row = { id: "hold", clipId: c.id, instanceId: "kept", track: "mouth", startMs: 200, durationMs };
  const base = newProject();
  for (const project of [
    { ...base, clips: [c], items: [row] },
    { ...base, clips: [{ ...c, steps: [] }], items: [row] },
    { ...base, version: 1, clips: [{ ...c, keys: [{ at: 0, values: {} }] }], items: [{ ...row, fadeMs: 50 }] },
  ]) {
    const p = validateProject(project);
    assert.deepEqual(p.items.map(i => [i.id, i.track, i.instanceId]), [["hold", "lips", "kept"]]);
    const before = preset("唇位", { lip_ul: .83 }, 100);
    const withLead = insertClip({ ...p, clips: [...p.clips, before] }, before, 0);
    assert.equal(evaluateTimeline(withLead, 600).lip_ul, .83);
    assert.deepEqual(validateProject(JSON.parse(JSON.stringify(p))), p);
  }
});

test("v1 faded keyframes migrate before their combined row splits into two linked tracks", () => {
  const item = {id: "expression", clipId: "c", track: "mouth", startMs: 100,
    durationMs: 500, fadeMs: 100, easingOverride: "linear"};
  const raw = { ...newProject(), version: 1,
    clips: [{ id: "c", name: "表情", durationMs: 1000, keys: [
      { at: 0, values: {lip_ul: 1} }, { at: 1, values: {cheek_lr: 0} },
    ] }], items: [item] };
  const p = validateProject(raw);
  assert.deepEqual(p.items.map(i => i.track), ["lips", "cheeks"]);
  const [lips, cheeks] = p.items;
  assert.equal(lips.id, item.id);
  assert.notEqual(lips.id, cheeks.id);
  assert.ok(lips.instanceId && lips.instanceId === cheeks.instanceId);
  assert.ok(lips.clipId !== "c" && lips.clipId === cheeks.clipId);
  for (const row of p.items) {
    assert.equal(row.startMs, 100);
    assert.equal(row.durationMs, 500);
    assert.ok(!Object.hasOwn(row, "easingOverride"));
  }
  const at = compileTimeline(p);
  assert.deepEqual(at(100), rest);
  near(at(350).lip_ul, 1);
  near(at(350).cheek_lr, 0);
  assert.deepEqual(at(600), rest);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(p))), p);
});

test("editing either lane moves, scales and deletes one whole instance, ignoring legacy overrides", () => {
  const clip = preset("并联", { gaze_ud: 1, brow_l_head: 1 }, 500);
  const blocker = preset("眉毛", { brow_l_head: 0 }, 200);
  const project = arrange([clip, 100], [blocker, 1000], [clip, 2000]);
  const original = structuredClone(project);
  for (const anchor of project.items.slice(0, 2)) {
    const moved = moveOrResizeInstance(project, anchor.id, {
      startMs: 250,
      durationMs: 750,
      easingOverride: "easeIn",
    })!;
    assert.equal(validateProject(moved), moved);
    for (const lane of moved.items.slice(0, 2)) {
      assert.equal(lane.startMs, 250);
      assert.equal(lane.durationMs, 750);
      assert.ok(!Object.hasOwn(lane, "easingOverride"));
    }
    assert.deepEqual(
      deleteInstance(moved, anchor.id).items,
      project.items.slice(2),
    );
    assert.deepEqual(moved.items.slice(2), project.items.slice(2));
    for (const patch of [
      { startMs: 800 },
      { durationMs: 901 },
      { startMs: -1 },
      { durationMs: 0 },
      { startMs: projectLimitMs - 499 },
      { durationMs: NaN },
    ])
      assert.equal(moveOrResizeInstance(project, anchor.id, patch), null);
  }
  assert.deepEqual(project, original);
  assert.equal(moveOrResizeInstance(project, "missing", {}), null);
  assert.equal(deleteInstance(project, "missing"), project);
});

test("legacy parallel rows preserve independent timing and unrelated placements", () => {
  const clip = preset("旧动作", { gaze_lr: 1, jaw_open: 1 }, 500);
  const p = arrange([clip, 100], [clip, 2000]);
  p.items = p.items.map(({ instanceId, ...row }) => row);
  p.items[1].durationMs = 250;
  const next = moveOrResizeInstance(p, p.items[0].id, {
    startMs: 300,
    durationMs: 1000,
  })!;
  assert.deepEqual(
    next.items.map((i) => [i.startMs, i.durationMs]),
    [
      [300, 1000],
      [300, 500],
      [2000, 500],
      [2000, 500],
    ],
  );
  assert.deepEqual(
    deleteInstance(next, next.items[1].id).items,
    p.items.slice(2),
  );
});

test("magnetic distance follows eight screen pixels within the zoom limits", () => {
  for (const [zoom, ms] of [[0, 120], [28, 120], [100, 80], [110, 73], [200, 40], [500, 20]])
    assert.equal(snapThresholdMs(zoom), ms);
});

function checkSnapMove(p: Project, item: Item, request: number, start: number, guide: number | null) {
  const result = snapMoveInstance(p, item.id, request, 20);
  assert.deepEqual([result.startMs, result.snapTimeMs], [start, guide], `move to ${request}`);
  assert.ok(result.project);
  assert.equal(result.project.items.find(row => row.id === item.id)!.startMs, start);
  assert.equal(validateProject(result.project), result.project);
  return result.project;
}

test("a drag moves freely, snaps on approach, crosses the neighbor at its midpoint and releases", () => {
  const p = arrange([jaw(.5), 50], [jaw(.2, 300), 500], [preset("眼球", { gaze_lr: 1 }, 200), 350]);
  const [moving, neighbor] = p.items;
  const original = structuredClone(p);
  const before = neighbor.startMs - moving.durationMs;
  const after = neighbor.startMs + neighbor.durationMs;
  checkSnapMove(p, moving, 379.4, 379, null); // 21 ms away, also overlaps the unrelated gaze row.
  for (const target of [380, 399, 400, 401, 599, 600])
    checkSnapMove(p, moving, target, before, neighbor.startMs);
  const reversed = { ...p, items: [...p.items].reverse() };
  checkSnapMove(reversed, moving, 600, before, neighbor.startMs);
  for (const target of [601, 799, 800, 820])
    checkSnapMove(p, moving, target, after, after);
  const crossed = checkSnapMove(p, moving, 820.6, 821, null);
  checkSnapMove(crossed, moving, 590, before, neighbor.startMs);
  assert.deepEqual(p, original);
});

test("a move aligns either edge to either cross-track boundary and releases outside the threshold", () => {
  const p = arrange([jaw(.5, 100), 50], [preset("眼球", { gaze_lr: 1 }, 300), 500]);
  const [moving] = p.items;
  checkSnapMove(p, moving, 520, 500, 500); // Start to start.
  checkSnapMove(p, moving, 685, 700, 800); // End to end.
  checkSnapMove(p, moving, 819, 800, 800); // Start to end.
  checkSnapMove(p, moving, 380, 400, 500); // End to start.
  checkSnapMove(p, moving, 521, 521, null);
});

test("a cross-track move aligns a staggered sibling and rejects positions blocked on any linked track", () => {
  const linked = preset("并联", { gaze_lr: 1, brow_l_head: 1 }, 200);
  const p = arrange([linked, 100], [jaw(.2, 300), 900]);
  Object.assign(p.items[1], { startMs: 150, durationMs: 60 });
  const aligned = checkSnapMove(p, p.items[0], 785, 790, 900);
  assert.equal(aligned.items[1].startMs + aligned.items[1].durationMs, 900);

  // The jaw start at 798 would put the brow inside a neighbor ending at 799.25.
  const blocked = arrange([linked, 50], [preset("眉毛", { brow_l_head: 1 }, 299.25), 500], [jaw(.2), 798]);
  checkSnapMove(blocked, blocked.items[0], 805, 805, null);
});

test("an overlapping move uses the same-track obstacle even when a closer cross-track start would fit", () => {
  const p = arrange([jaw(.5), 50], [jaw(.2, 299.25), 500], [preset("眼球", { gaze_lr: 1 }, 200), 805]);
  const [moving] = p.items;
  assert.ok(moveOrResizeInstance(p, moving.id, { startMs: 805 }));
  // The jaw ends at 799.25. Its rounded right-hand placement still overlaps.
  checkSnapMove(p, moving, 795, 400, 500);
});

test("move snap ties prefer the same track, then the earlier placement and guide", () => {
  const p = arrange([jaw(.5), 50], [preset("眼球", { gaze_lr: 1 }, 250), 580], [jaw(.3), 700]);
  for (const project of [p, { ...p, items: [...p.items].reverse() }]) {
    checkSnapMove(project, p.items[0], 585, 580, 580);
    checkSnapMove(project, p.items[0], 590, 600, 700);
  }
  // Each 100 ms neighbor offers both its start and its end as a guide for the same placement.
  const equal = arrange([jaw(.5), 50], [preset("眼球", { gaze_lr: 1 }, 100), 520],
    [preset("眉毛", { brow_l_head: 1 }, 100), 500]);
  checkSnapMove(equal, equal.items[0], 510, 500, 500);
});

test("crossing a cluster skips internal edges and gaps too short for the moving block", () => {
  const p = arrange([jaw(.1, 200), 0], [jaw(.3, 300), 800], [jaw(.2, 200), 1120], [jaw(.1, 180), 1320]);
  const moving = p.items[0];
  for (const target of [610, 800, 1049, 1050]) checkSnapMove(p, moving, target, 600, 800);
  for (const target of [1051, 1110, 1320, 1500, 1520]) checkSnapMove(p, moving, target, 1500, 1500);
  checkSnapMove(p, moving, 1521, 1521, null);
});

test("a gap that fits exactly remains available for both moving and dropping a clip", () => {
  const clip = jaw(.1, 200);
  const p = arrange([clip, 0], [jaw(.3, 300), 800], [jaw(.2, 180), 1300]);
  const fit = checkSnapMove(p, p.items[0], 1130, 1100, 1100);
  assert.equal(fit.items[0].startMs + fit.items[0].durationMs, fit.items[2].startMs);
  assert.equal(snapInsertStart(p, clip, 1070, 20), 1100);
});

test("a left-wall obstacle parks the block flush even when already there", () => {
  const p = arrange([jaw(.5), 1000], [jaw(.2, 700), 0]);
  const parked = checkSnapMove(p, p.items[0], 50, 700, 700);
  checkSnapMove(parked, parked.items[0], -100, 700, 700);
  assert.deepEqual(snapMoveInstance(p, "missing", 50, 20), { project: null, startMs: null, snapTimeMs: null });
  // Neither rounded flush placement fits beside this fractional, wall-bound neighbor.
  const fractional = arrange([jaw(.5), 1000], [jaw(.2, 700.25), 0]);
  assert.deepEqual(snapMoveInstance(fractional, fractional.items[0].id, 50, 20),
    { project: null, startMs: null, snapTimeMs: null });
});

test("a parallel move checks every track, preserves offsets, and bounds the whole instance", () => {
  const linked = preset("并联", { gaze_ud: 1, brow_l_head: 1 }, 200);
  const p = arrange([linked, 100], [preset("眼球", { gaze_ud: 1 }, 300), 600],
    [preset("眉毛", { brow_l_head: 1 }, 300), 850]);
  const [gaze, brow] = p.items;
  Object.assign(brow, { startMs: 150, durationMs: 100 });
  const before = checkSnapMove(p, gaze, 740, 400, 600);
  assert.equal(before.items[1].startMs, 450);
  // The nearer gaze end at 900 would put the brow inside its own obstacle.
  const after = checkSnapMove(p, gaze, 900, 1100, 1150);
  assert.equal(after.items[1].startMs, p.items[3].startMs + p.items[3].durationMs);
  assert.equal(checkSnapMove(p, brow, -500, 50, null).items[0].startMs, 0);
  const atEnd = checkSnapMove(p, brow, projectLimitMs, projectLimitMs - 150, null);
  assert.equal(atEnd.items[0].startMs + gaze.durationMs, projectLimitMs);
});

function checkSnapResize(
  p: Project, item: Item, edge: "left" | "right", request: number, min: number,
  duration: number, guide: number | null, snapMs = 20,
) {
  const result = snapResizeInstanceEdge(p, item, edge, request, min, snapMs);
  assert.deepEqual([result.durationMs, result.snapTimeMs, result.clampedToMin],
    [duration, guide, request <= min], `${edge} resize to ${request}`);
  assert.ok(result.project);
  const row = result.project.items.find(row => row.id === item.id)!;
  assert.equal(row.durationMs, duration);
  assert.equal(row.startMs, edge === "right" ? item.startMs : item.startMs + item.durationMs - duration);
  assert.equal(validateProject(result.project), result.project);
  return result.project;
}

test("both resize edges snap at the threshold, stop flush past a neighbor, and respect the speed floor", () => {
  const p = arrange([jaw(.4, 200, "target"), 500], [jaw(0, 150), 200], [jaw(.2, 200), 950]);
  const item = p.items[0];
  const min = evaluateTimelineDiagnostics(p, profile).resizeMinDurations.get(item.id)!.minMs;
  assert.ok(min > 1 && min < item.durationMs);
  for (const [edge, ceiling, contact] of [["left", 350, 350], ["right", 450, 950]] as const) {
    checkSnapResize(p, item, edge, ceiling - 21.2, min, ceiling - 21, null);
    checkSnapResize(p, item, edge, ceiling - 20, min, ceiling, contact);
    const flush = checkSnapResize(p, item, edge, ceiling + 300, min, ceiling, contact);
    checkSnapResize(flush, flush.items[0], edge, ceiling + 50, min, ceiling, contact);
    for (const requested of [min - 1, min]) checkSnapResize(p, item, edge, requested, min, min, null);
    assert.deepEqual(snapResizeInstanceEdge(p, item, edge, 1, ceiling + 1, 20),
      { project: null, durationMs: null, snapTimeMs: null, clampedToMin: true });
  }
});

test("shrinking to the minimum never snaps wider to a neighbor 30 ms beyond it", () => {
  const minMs = 100, snapMs = 50, start = 500;
  const contactDuration = minMs + 30;
  const p = arrange([jaw(.4, contactDuration), start], [jaw(0, 100), start - 100], [jaw(0), start + contactDuration]);
  const item = p.items[0];
  for (const edge of ["left", "right"] as const) {
    const contact = edge === "left" ? start : start + contactDuration;
    for (const request of [minMs, minMs - 1])
      checkSnapResize(p, item, edge, request, minMs, minMs, null, snapMs);
    checkSnapResize(p, item, edge, minMs + 1, minMs, contactDuration, contact, snapMs);
    // A neighbor exactly at the minimum still gets a guide, even on a much shorter request.
    checkSnapResize(p, item, edge, 1, contactDuration, contactDuration, contact, snapMs);
  }
});

test("both resize handles align to either cross-track edge and keep the physical minimum", () => {
  const p = arrange([jaw(.4, 200), 1000], [preset("眼球", { gaze_lr: 1 }, 80), 1060]);
  const [item] = p.items;
  for (const [edge, nearGuide, farGuide] of [["right", 1060, 1140], ["left", 1140, 1060]] as const) {
    checkSnapResize(p, item, edge, 40, 20, 60, nearGuide);
    checkSnapResize(p, item, edge, 160, 20, 140, farGuide);
    checkSnapResize(p, item, edge, 100, 20, 100, null);
    checkSnapResize(p, item, edge, 100, 20, 60, nearGuide, 50);
    for (const request of [49, 50]) checkSnapResize(p, item, edge, request, 50, 50, null);
    checkSnapResize(p, item, edge, 51, 50, 60, nearGuide);
    checkSnapResize(p, item, edge, 66, 65, 66, null); // The closer 60 ms alignment is below the floor.
  }
});

test("resize picks a closer cross-track edge but gives the same-track ceiling ties and overruns", () => {
  const p = arrange([jaw(.4, 200), 1000], [jaw(.1), 800], [jaw(.2), 1300],
    [preset("眼球", { gaze_lr: 1 }, 30), 890], [preset("眼球", { gaze_lr: 0 }, 30), 1280]);
  for (const [edge, crossGuide, ceilingGuide] of [["left", 920, 900], ["right", 1280, 1300]] as const) {
    checkSnapResize(p, p.items[0], edge, 281, 20, 280, crossGuide);
    for (const request of [290, 300, 309, 500])
      checkSnapResize(p, p.items[0], edge, request, 20, 300, ceilingGuide);
  }
});

test("cross-track resize skips a colliding alignment and scales a staggered sibling to the next edge", () => {
  const linked = preset("并联", { gaze_lr: 1, brow_l_head: 1 }, 200);
  const p = arrange([linked, 1000], [preset("眉毛", { brow_l_head: 0 }, 50), 1200], [jaw(.2, 78), 1102]);
  Object.assign(p.items[1], { startMs: 1300, durationMs: 100 });
  // Aligning the gaze end at 1102 would push the brow into its own neighbor.
  assert.equal(resizeInstanceEdge(p, p.items[0], "right", 102, 20), null);
  const aligned = checkSnapResize(p, p.items[0], "right", 99, 20, 90, 1180);
  assert.equal(aligned.items[1].startMs + aligned.items[1].durationMs, 1180);
});

test("parallel resize finds the tightest contact on a staggered sibling and keeps the opposite edge fixed", () => {
  const linked = preset("并联", { gaze_lr: 1, brow_l_head: 1 }, 200);
  const eye = preset("眼球", { gaze_lr: 0 }, 100), brow = preset("眉毛", { brow_l_head: 0 }, 100);
  const p = arrange([linked, 1000], [eye, 600], [brow, 800], [eye, 1800], [brow, 1420]);
  Object.assign(p.items[1], { startMs: 1050, durationMs: 100 });
  const original = structuredClone(p);
  const left = checkSnapResize(p, p.items[0], "left", 395, 50, 400, 900);
  assert.equal(left.items[1].startMs, left.items[3].startMs + left.items[3].durationMs);
  const right = checkSnapResize(p, p.items[0], "right", 999, 50, 560, 1420);
  assert.equal(right.items[1].startMs + right.items[1].durationMs, right.items[5].startMs);
  assert.deepEqual(p, original);
});

test("resize respects project bounds and rejects a staggered collision without showing a guide", () => {
  const linked = preset("并联", { gaze_lr: 1, brow_l_head: 1 }, 200);
  const p = arrange([linked, 1000], [preset("眉毛", { brow_l_head: 0 }, 50), 1200]);
  Object.assign(p.items[1], { startMs: 1300, durationMs: 100 });
  // Shrinking the offset from the gaze pivot moves the brow into the intervening neighbor.
  assert.deepEqual(snapResizeInstanceEdge(p, p.items[0], "right", 110, 20, 20),
    { project: null, durationMs: null, snapTimeMs: null, clampedToMin: false });
  const empty = arrange([linked, 100]);
  delete empty.items[0].instanceId;
  delete empty.items[1].instanceId;
  empty.items[1].durationMs = 400;
  const right = checkSnapResize(empty, empty.items[0], "right", projectLimitMs, 20, (projectLimitMs - 100) / 2, null);
  assert.equal(right.items[1].startMs + right.items[1].durationMs, projectLimitMs);
  checkSnapResize(empty, empty.items[0], "left", 400, 20, 300, null);
});

test("library drops snap before or after a neighbor only on approach or overlap", () => {
  const clip = jaw(.5), p = arrange([jaw(.2, 300), 500], [preset("眼球", { gaze_lr: 1 }), 0]);
  const original = structuredClone(p);
  for (const [target, expected] of [
    [-5, 0], [379.1, 379], [380, 400], [410, 400], [600, 400], [601, 800], [820, 800], [821, 821],
  ]) {
    const start = snapInsertStart(p, clip, target, 20);
    assert.equal(start, expected, `drop at ${target}`);
    assert.equal(insertClip(p, clip, start).items.at(-1)!.startMs, expected);
  }
  assert.deepEqual(p, original);
});

test("library drops preserve fractional flush edges from scaled actions", () => {
  const clip = jaw(.5, 100.25);
  const p = storeClip(arrange([jaw(.2, 300.5), 500]), clip);
  const [neighbor] = p.items;
  for (const target of [390, 420, 780, 810]) {
    const snappedStartMs = snapInsertStart(p, clip, target, 20);
    const placed = insertClip(p, clip, { snappedStartMs }).items.at(-1)!;
    assert.equal(placed.startMs, snappedStartMs);
    if (target < neighbor.startMs) assert.equal(placed.startMs + placed.durationMs, neighbor.startMs);
    else assert.equal(placed.startMs, neighbor.startMs + neighbor.durationMs);
  }
  assert.equal(insertClip(p, clip, 810.5).items.at(-1)!.startMs, 811);
});

test("library drops align either edge to either cross-track boundary, preserving fractional times", () => {
  const clip = jaw(.5, 100.25);
  const p = storeClip(arrange([preset("眼球", { gaze_lr: 1 }, 300.5), 500]), clip);
  for (const [target, expected] of [[520, 500], [688, 700.25], [812, 800.5], [395, 399.75], [521, 521]]) {
    const snappedStartMs = snapInsertStart(p, clip, target, 20);
    assert.equal(snappedStartMs, expected, `drop at ${target}`);
    assert.equal(insertClip(p, clip, { snappedStartMs }).items.at(-1)!.startMs, expected);
  }
});

test("cross-track drop candidates respect every destination, occupied targets and the timeline end", () => {
  const linked = preset("并联", { gaze_lr: 1, jaw_open: 1 }, 100);
  const p = storeClip(arrange([jaw(.3, 300), 500], [preset("眼皮", { lid_tl: 0 }, 207), 590]), linked);
  for (const [target, expected] of [[805, 800], [594, 400]]) {
    const snappedStartMs = snapInsertStart(p, linked, target, 20);
    assert.equal(snappedStartMs, expected);
    assert.deepEqual(insertClip(p, linked, { snappedStartMs }).items.slice(-2).map(i => i.startMs), [expected, expected]);
  }
  const atEnd = arrange([preset("眼皮", { lid_tl: 0 }, 3), projectLimitMs - 18]);
  assert.equal(snapInsertStart(atEnd, jaw(.5, 20), projectLimitMs - 20, 20), projectLimitMs - 35);
});

test("a library drop uses only flush placements that fit all destination tracks and the project bounds", () => {
  const linked = preset("并联", { gaze_lr: 1, jaw_open: 1 }, 100);
  const p = arrange([jaw(.3, 200), 500], [preset("眼球", { gaze_lr: 0 }, 180), 720]);
  for (const [target, expected] of [[650, 400], [651, 900]]) {
    const start = snapInsertStart(p, linked, target, 20);
    assert.equal(start, expected);
    assert.deepEqual(insertClip(p, linked, start).items.slice(-2).map(row => row.startMs), [expected, expected]);
  }
  const atEnd = arrange([jaw(.2, 300), projectLimitMs - 300]);
  assert.equal(snapInsertStart(atEnd, linked, projectLimitMs - 50, 20), projectLimitMs - 400);
});

test("clip minimum uses rounded calibrated endpoints and the limiting jaw servo", () => {
  const custom = defaults();
  Object.assign(custom.servos.find((s) => s.id === "JL")!, {
    min: 10,
    mid: 40,
    max: 140,
  });
  const c = jaw(0.5, 900, "target");
  assert.deepEqual(clipMinDuration(c, custom), {
    minMs: 800,
    tooFast: false,
    travelDeg: 100,
    bottleneckDof: "jaw_open",
    maxDegPerSec: 125,
    bottleneckServoId: "JL",
  });
  const stationary = clipMinDuration(c, custom, { ...rest, jaw_open: 0.5 });
  assert.equal(stationary.minMs, 1);
  assert.equal(stationary.bottleneckServoId, null);
  const oneDegree = preset("nudge", { gaze_lr: 0.51 }, 19);
  assert.equal(clipMinDuration(oneDegree, custom).minMs, 20);
  assert.equal(clipMinDuration(oneDegree, custom).tooFast, true);
});

test("blink and wink travel at 187.5 degrees/s with a 160 ms close, 60 ms hold and 160 ms open", () => {
  const profile = defaults();
  for (const c of projectWithPresets().clips.filter((c) =>
    ["Blink", "Left Wink"].includes(c.name),
  )) {
    const p = arrange([c, 0]);
    assert.equal(c.durationMs, 380);
    assert.equal(itemSpeedInfo(p, p.items[0], profile).peakDegPerSec, 187.5);
    assert.deepEqual(
      c.steps.map((s) => [s.offsetMs, s.durationMs, s.easing]),
      [
        [0, 160, "linear"],
        [220, 160, "linear"],
      ],
    );
    assert.equal(clipMinDuration(c, profile).minMs, 357);
    assert.equal(evaluateTimeline(p, 160).lid_tl, 0);
    assert.equal(evaluateTimeline(p, 220).lid_tl, 0);
    assert.equal(evaluateTimeline(p, 300).lid_tl, 0.25);
    assert.equal(
      evaluateTimeline(p, 190).lid_tr,
      c.name === "Left Wink" ? rest.lid_tr : 0,
    );
    assert.equal(
      computeItemMinDuration(p, { ...p.items[0], durationMs: 356 }, profile)
        .tooFast,
      true,
    );
  }
});

test("multi-step scaling rounds each servo travel up before scaling back to clip duration", () => {
  const c = jaw(0.5, 500, "target");
  c.steps[0].durationMs = 100;
  c.steps.push({
    ...c.steps[0],
    offsetMs: 300,
    durationMs: 25,
    values: { brow_l_head: 1 },
  });
  // The final 20° at 225°/s needs 88.89 ms, rounded to 89 ms before scaling by 500 / 25.
  assert.equal(clipMinDuration(c, profile).minMs, 1780);
  const p = arrange([c, 0]);
  const item = { ...p.items[0], durationMs: 1780 };
  assert.equal(computeItemMinDuration(p, item, profile).tooFast, false);
  assert.equal(computeItemMinDuration(p, { ...item, durationMs: 1779 }, profile).tooFast, true);
});

test("an upstream target doubles the gaze travel and either resize edge preserves its opposite edge", () => {
  const left = preset("left", { gaze_lr: 0, brow_l_head: 0.5 }, 100);
  const right = preset("right", { gaze_lr: 1 }, 580);
  const before = arrange([left, 600]);
  assert.equal(
    computeItemMinDuration(before, before.items[0], profile).minMs,
    150,
  );
  const p = insertClip(
    { ...before, clips: [...before.clips, right] },
    right,
    0,
  );
  const anchor = p.items[1];
  const diag = evaluateTimelineDiagnostics(p, profile);
  assert.equal(diag.minDurations.get(anchor.id)!.minMs, 1);
  const floor = diag.instanceMinDurations.get(instanceKey(anchor))!;
  assert.deepEqual(floor, {
    minMs: 300,
    tooFast: true,
    bottleneckServoId: "gaze_lr",
    bottleneckDof: "gaze_lr",
    travelDeg: 60,
    maxDegPerSec: 200,
  });
  assert.equal(resizeInstanceEdge(p, anchor, "left", 5, floor.minMs), null);
  const fixed = resizeInstanceEdge(p, anchor, "right", 5, floor.minMs)!;
  for (const item of fixed.items.slice(0, 2)) {
    assert.equal(item.startMs, 600);
    assert.equal(item.durationMs, 300);
    assert.equal(computeItemMinDuration(fixed, item, profile).tooFast, false);
  }
  const blocked = insertClip(p, right, 700);
  assert.equal(
    resizeInstanceEdge(blocked, anchor, "right", 5, floor.minMs),
    null,
  );
  const longer = moveOrResizeInstance(fixed, anchor.id, { durationMs: 500 })!;
  const trimmed = resizeInstanceEdge(
    longer,
    longer.items[1],
    "left",
    1,
    floor.minMs,
  )!;
  assert.ok(
    trimmed.items
      .slice(0, 2)
      .every((i) => i.startMs === 800 && i.durationMs === 300),
  );
});

test("unequally stretched legacy rows expose the correct resize floor for either anchor", () => {
  const p = arrange([preset("linked", { gaze_lr: 1, jaw_open: 1 }, 500), 0]);
  const [eye, jaw] = p.items;
  delete eye.instanceId;
  delete jaw.instanceId;
  jaw.durationMs = 250;
  const diag = evaluateTimelineDiagnostics(p, profile);
  assert.equal(diag.minDurations.get(eye.id)!.minMs, 150);
  assert.equal(diag.minDurations.get(jaw.id)!.minMs, 288);
  assert.equal(diag.instanceMinDurations.get(instanceKey(eye))!.minMs, 288);
  for (const anchor of [eye, jaw]) {
    const floor = diag.resizeMinDurations.get(anchor.id)!;
    assert.equal(floor.minMs, anchor === eye ? 576 : 288);
    const next = resizeInstanceEdge(p, anchor, "right", 1, floor.minMs)!;
    assert.deepEqual(
      next.items.map((i) => i.durationMs),
      [576, 288],
    );
    assert.ok(
      [
        ...evaluateTimelineDiagnostics(next, profile).minDurations.values(),
      ].every((info) => !info.tooFast),
    );
  }
});

test("asymmetric and reversed calibration retain endpoint travel but use the steepest traversed slope", () => {
  const custom = defaults();
  const motor = custom.servos.find(s => s.id === "gaze_lr")!;
  Object.assign(motor, {min:60, mid:80, max:120});
  const c = preset("sweep", { gaze_lr: 1 }, 120);
  const p = arrange([c, 0]);
  for (const reverse of [false, true]) {
    motor.reverse = reverse;
    for (const [from, travel, minMs] of [[0, 60, 400], [.5, reverse ? 20 : 40, reverse ? 100 : 200]]) {
      const diag = evaluateTimelineDiagnostics(p, custom, { ...rest, gaze_lr: from });
      const id = p.items[0].id;
      const floor = diag.minDurations.get(id)!;
      assert.deepEqual([floor.travelDeg, floor.minMs], [travel, minMs]);
      near(diag.speeds.get(id)!.peakDegPerSec, (from === 0 ? 80 : travel) / .12);
    }
  }
});

test("followed lids use the composed peak, including calibrated reversal and cancellation", () => {
  const prepare = preset("准备", { gaze_ud: 0, lid_tl: 0 }, 400);
  const open = preset("睁眼抬头", { gaze_ud: .5, lid_tl: .5 }, 160);
  const p = { ...arrange([prepare, 0], [open, 400]), follow: true };
  const rows = p.items.filter(i => i.clipId === open.id);
  const at = compileTimeline(p);
  const servo = profile.servos.find(s => s.id === "lid_tl")!;
  assert.deepEqual([400, 440, 480, 520, 560].map(t => angle(servo, at(t).lid_tl)), [60, 65, 72, 80, 90]);
  const diag = evaluateTimelineDiagnostics(p, profile);
  for (const row of rows) {
    // 30° * t * (.6 + .4t) over 160 ms has terminal slope 262.5°/s.
    near(diag.speeds.get(row.id)!.peakDegPerSec, 262.5);
    const floor = diag.stepMinDurations.get(row.id)![0];
    assert.deepEqual([floor.minMs, floor.travelDeg, floor.bottleneckServoId, floor.tooFast],
      [210, 30, "lid_tl", true]);
    const fixed = repairInstanceMinDurations(p, row.id, [floor], floor.minMs)!;
    assert.equal(evaluateTimelineDiagnostics(fixed, profile).speedWarnings.length, 0);
  }
  assert.equal(diag.speedWarnings.length, 2);
  assert.equal(evaluateTimelineDiagnostics({ ...p, follow: false }, profile).speedWarnings.length, 0);
  const custom = defaults();
  Object.assign(custom.servos.find(s => s.id === "lid_tl")!, { min: 40, mid: 80, max: 160, reverse: true });
  near(evaluateTimelineDiagnostics(p, custom).speeds.get(rows[0].id)!.peakDegPerSec, 700);

  const close = preset("闭眼抬头", { gaze_ud: .5, lid_tl: 0 }, 160);
  const opposed = { ...arrange([preset("向下", { gaze_ud: 0 }, 200), 0], [close, 200]), follow: true };
  const lid = opposed.items.find(i => i.clipId === close.id && i.track === "lids")!;
  near(itemSpeedInfo(opposed, lid, profile).peakDegPerSec, 187.5);
  assert.equal(itemSpeedInfo(opposed, lid, profile).overSpeed, false);
});

test("follow diagnostics respect independent offsets, holds, takeovers and clamped values", () => {
  const gaze = preset("抬头", { gaze_ud: .5 }, 80);
  const lid = preset("睁眼", { lid_tl: .5 }, 160);
  const start = preset("准备", { gaze_ud: 0, lid_tl: 0 }, 200);
  const p = { ...arrange([start, 0], [lid, 200], [gaze, 280]), follow: true };
  const id = p.items.find(i => i.clipId === lid.id)!.id;
  near(evaluateTimelineDiagnostics(p, profile).speeds.get(id)!.peakDegPerSec, 337.5);
  const interrupted = structuredClone(p);
  const change = interrupted.clips.find(c => c.id === lid.id)!;
  change.steps.push({ ...change.steps[0], offsetMs: 80, durationMs: 80, values: { lid_tl: .25 } });
  const diag = evaluateTimelineDiagnostics(interrupted, profile);
  near(diag.speeds.get(id)!.peakDegPerSec, 112.5);
  const gazeOnly = { ...arrange([preset("下看", { gaze_ud: 0 }, 60), 100]), follow: true };
  const wide = defaults();
  Object.assign(wide.servos.find(s => s.id === "lid_tl")!, { min: 0, mid: 90, max: 180 });
  const warning = evaluateTimelineDiagnostics(gazeOnly, wide).speedWarnings.find(w => w.dof === "lid_tl")!;
  near(warning.degPerSec, 600);
  assert.equal(warning.itemId, gazeOnly.items[0].id);
  const clipped = preset("限幅", { lid_tl: 1 }, 20);
  clipped.steps[0].mode = "delta";
  const held = { ...arrange([preset("全开", { lid_tl: 1 }, 200), 0], [clipped, 200]), follow: true };
  assert.equal(evaluateTimelineDiagnostics(held, profile).violations.length, 1);
  assert.equal(itemSpeedInfo(held, held.items[1], profile).peakDegPerSec, 0);
});

test("crossing gaze center uses each lid half and skips long idle periods", () => {
  const down = preset("向下", { gaze_ud: 0 }, 200);
  const sweep = preset("向上", { gaze_ud: 1 }, 60);
  const p = { ...arrange([down, 0], [sweep, projectLimitMs - 60]), follow: true };
  const custom = defaults();
  for (const servo of custom.servos.filter(s => s.id === "lid_tl" || s.id === "lid_bl"))
    Object.assign(servo, { min: 0, mid: 90, max: 180 });
  const diag = evaluateTimelineDiagnostics(p, custom);
  const warnings = diag.speedWarnings.filter(w => w.itemId === p.items[1].id);
  near(warnings.find(w => w.dof === "lid_tl")!.degPerSec, 1200);
  near(warnings.find(w => w.dof === "lid_bl")!.degPerSec, 600);
});

test("validation rejects collapsed timing without rejecting fractional milliseconds", () => {
  const clip = preset("短暂", { jaw_open: 1 }, 100);
  const p = arrange([clip, 0]);
  clip.steps[0].durationMs = 1e-300;
  p.items[0].durationMs = 1e-100;
  assert.throws(() => validateProject(p));
  clip.steps[0].durationMs = .001;
  p.items[0].durationMs = .0001;
  validateProject(p);
  p.items[0].startMs = projectLimitMs - 100;
  assert.throws(() => validateProject(p));
  p.items[0].durationMs = 50;
  assert.equal(moveOrResizeInstance(p, p.items[0].id, { durationMs: .0001 }), null);
  assert.throws(() => insertClip(p, clip, projectLimitMs - 1, .0001));
  const diag = evaluateTimelineDiagnostics(validateProject(p), profile);
  assert.ok(Number.isFinite(diag.resizeMinDurations.get(p.items[0].id)!.minMs));
});

test("v1 hard cuts remain representable when a 1000 ms gaze clip is compressed to 100 ms", () => {
  const p = validateProject({
    version: 1, name: "旧版硬切", follow: false, audioPath: null,
    clips: [{ id: "c", name: "视线", durationMs: 1000,
      keys: [{ at: 0, values: { gaze_lr: .2 } }, { at: 1, values: { gaze_lr: .8 } }] }],
    items: [{ id: "g", clipId: "c", track: "gaze", startMs: 50, durationMs: 100 }],
  });
  const reopened = validateProject(JSON.parse(JSON.stringify(p)));
  const timings = itemStepTimings(reopened.clips[0], reopened.items[0]);
  near(timings[0].durationMs, 1e-8, 1e-15);
  near(evaluateTimeline(reopened, 75).gaze_lr, .35);
  near(evaluateTimeline(reopened, 150).gaze_lr, rest.gaze_lr);
  assert.ok(Number.isFinite(evaluateTimelineDiagnostics(reopened, profile).resizeMinDurations.get("g")!.minMs));
  assert.equal(moveOrResizeInstance(p, "g", { startMs: 100, durationMs: 50 })!.items[0].durationMs, 50);
});

test("asymmetric lid calibration has the same peak with neutral gaze for either follow setting", () => {
  const p = arrange([preset("闭眼", { lid_tl: 0 }, 150), 0]);
  const custom = defaults();
  const servo = custom.servos.find(s => s.id === "lid_tl")!;
  for (const reverse of [false, true]) {
    Object.assign(servo, { min: 40, mid: 50, max: 90, reverse });
    for (const follow of [false, true]) {
      const diag = evaluateTimelineDiagnostics({ ...p, follow }, custom, { ...rest, lid_tl: 1 });
      near(diag.speeds.get(p.items[0].id)!.peakDegPerSec, 80 / .15);
      assert.equal(diag.resizeMinDurations.get(p.items[0].id)!.minMs, 400);
      assert.equal(diag.speedWarnings[0].servoId, "lid_tl");
    }
  }
});

test("one-track follow repair never returns a still-overloaded candidate", () => {
  const prep = preset("准备", { gaze_ud: 0, lid_tl: 0 }, 200);
  const gaze = preset("抬眼", { gaze_ud: .5 }, 160);
  const lid = preset("睁眼", { lid_tl: .5 }, 160);
  const p = { ...arrange([prep, 0], [gaze, 200], [lid, 200]), follow: true };
  const id = p.items.find(i => i.clipId === gaze.id)!.id;
  const diag = evaluateTimelineDiagnostics(p, profile);
  const floor = diag.resizeMinDurations.get(id)!.minMs;
  assert.equal(floor, 210);
  const candidate = moveOrResizeInstance(p, id, { durationMs: floor })!;
  assert.ok(evaluateTimelineDiagnostics(candidate, profile).speeds.get(id)!.peakDegPerSec > 225);
  assert.equal(repairInstanceMinDurations(p, id, diag.stepMinDurations.get(id)!, floor), null);
  assert.equal(checkDurationRepair(p, id, diag.stepMinDurations.get(id)!, floor, profile).reason, "follow");
  const narrow = defaults();
  Object.assign(narrow.servos.find(s => s.id === "lid_tl")!, { min: 80, mid: 90, max: 100 });
  assert.deepEqual(checkDurationRepair(p, id, diag.stepMinDurations.get(id)!, floor, narrow).project, candidate);
  const blocked = insertClip(p, gaze, 360);
  assert.equal(checkDurationRepair(blocked, id, diag.stepMinDurations.get(id)!, floor, profile).reason, "collision");
});

test("identical legacy and recorded gaze curves warn and repair the same 150 ms sweep", () => {
  const p = arrange([preset("左", { gaze_lr: 0 }, 300), 0], [preset("右", { gaze_lr: 1 }, 150), 300]);
  const id = p.items[1].id;
  for (const reverse of [false, true]) {
    const legacy = defaults();
    const gaze = legacy.servos.find(s => s.id === "gaze_lr")!;
    Object.assign(gaze, { min: 40, mid: 50, max: 90, reverse });
    const recorded = structuredClone(legacy);
    recorded.servos.find(s => s.id === gaze.id)!.home = 50;
    const diag = evaluateTimelineDiagnostics(p, legacy);
    assert.deepEqual(diag, evaluateTimelineDiagnostics(p, recorded));
    near(diag.speeds.get(id)!.peakDegPerSec, 80 / .15);
    assert.deepEqual(diag.speedWarnings.map(w => w.servoId), ["gaze_lr"]);
    const floor = diag.minDurations.get(id)!;
    assert.deepEqual([floor.travelDeg, floor.minMs, floor.tooFast], [50, 400, true]);
    const fixed = repairInstanceMinDurations(p, id, diag.stepMinDurations.get(id)!, floor.minMs, legacy)!;
    const repaired = evaluateTimelineDiagnostics(fixed, legacy);
    assert.equal(repaired.speeds.get(id)!.peakDegPerSec, 200);
    assert.deepEqual(repaired.speedWarnings, []);
  }
});

test("a legacy jaw knot affects the peak until endpoint calibration makes the motion linear", () => {
  const p = arrange([jaw(1, 400, "target"), 0]);
  const custom = defaults();
  const motor = custom.servos.find(s => s.id === "JL")!;
  Object.assign(custom.servos.find(s => s.id === "JR")!, { min: 90, mid: 108, max: 126 });
  Object.assign(motor, { min: 40, mid: 50, max: 90 });
  const id = p.items[0].id;
  const old = evaluateTimelineDiagnostics(p, custom);
  assert.equal(old.speeds.get(id)!.peakDegPerSec, 200);
  assert.equal(old.minDurations.get(id)!.minMs, 640);
  motor.home = motor.max;
  const linear = evaluateTimelineDiagnostics(p, custom);
  assert.equal(linear.speeds.get(id)!.peakDegPerSec, 125);
  assert.equal(linear.minDurations.get(id)!.minMs, 400);
  assert.deepEqual(linear.speedWarnings, []);
});
