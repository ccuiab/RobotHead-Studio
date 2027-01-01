import { test } from "node:test";
import assert from "node:assert/strict";
import { projectWithPresets } from "../core/demonstration";
import { newProject, preset, rest, uid, groups, values } from "../core/model";
import { insertClip } from "../core/timeline";
import { evaluateTimeline } from "../core/motion";
import { validateProject } from "../core/project";
import {
  defaults,
  angle,
  frames,
  jog,
  conflicts,
  validProfile,
  addressCommand,
  normalized,
} from "../core/hardware";
test("sparse concurrent tracks, direct seeking and sustained endpoints", () => {
  const a = preset("扫视", { gaze_lr: 1 }, 1000, true),
    b = preset("眨眼", values("lids", [0, 0, 0, 0]), 200);
  let p = newProject();
  p.clips = [a, b];
  p = insertClip(insertClip(p, a, 100), b, 100);
  const direct = evaluateTimeline(p, 450);
  for (let t = 0; t < 450; t += 40) evaluateTimeline(p, t);
  assert.deepEqual(evaluateTimeline(p, 450), direct);
  assert.equal(direct.gaze_lr, 1);
  assert.equal(direct.lid_tl, 0);
  assert.equal(direct.jaw_open, 0);
  assert.equal(evaluateTimeline(p, 200).lid_br, 0.25);
  assert.deepEqual(evaluateTimeline(p, 1100), {
    ...rest,
    ...b.steps[0].values,
  });
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(p))), p);
});
test("multi-track insert shifts all lanes together and same-track overlap is rejected", () => {
  let p = projectWithPresets();
  const c = p.clips.find((c) => c.name === "Laugh")!;
  p = insertClip(insertClip(p, c, 0), c, 0);
  assert.deepEqual(
    p.items.map((i) => i.startMs),
    [0, 0, 0, c.durationMs, c.durationMs, c.durationMs],
  );
  const overlapping = {
    ...p,
    items: [...p.items, { ...p.items[0], id: uid() }],
  };
  assert.throws(() => validateProject(overlapping));
});
test("eye-follow is deterministic and leaves closed lids closed", () => {
  const c = preset("凝视", { gaze_ud: 0, lid_tl: 0 });
  let p = newProject();
  p.clips = [c];
  p = insertClip(p, c, 0);
  const out = evaluateTimeline({ ...p, follow: true }, c.durationMs);
  assert.equal(out.lid_tl, 0);
  assert.equal(out.lid_tr, 0.3);
  assert.equal(evaluateTimeline(p, 0).lid_tr, rest.lid_tr);
});
test("21 motors / 20 normalized channels and opposed jaw linkage", () => {
  const p = validProfile(defaults());
  assert.equal(Object.values(groups).flat().length, 20);
  assert.equal(p.servos.length, 21);
  const [l, r] = p.servos.filter((s) => s.dof === "jaw_open");
  assert.deepEqual(
    [angle(l, 0), angle(r, 0), angle(l, 1), angle(r, 1)],
    [90, 90, 30, 150],
  );
  assert.equal(normalized(l, 60), 0.5);
  assert.equal(angle({ ...l, mid: 65 }, 0.5), 65);
});
test("detect duplicate board/channel and malformed profile", () => {
  const p = defaults();
  p.servos[1].ch = p.servos[0].ch;
  assert.deepEqual(conflicts(p), ["lid_tl", "lid_bl"]);
  assert.throws(() => validProfile(p));
  assert.throws(() => validProfile({ ...defaults(), addresses: [64, 64] }));
});
test("Nano text protocol encodes complete per-board frames and clamps jog angle", () => {
  const p = defaults();
  assert.equal(addressCommand(p), "ADDR,40,41");
  assert.equal(jog(p.servos[0], 200), "J,0,0,180");
  const [first, second] = frames(p, { ...rest, jaw_open: 1 });
  assert.equal(
    first,
    "F,0:0=90,1=90,2=90,3=90,4=90,5=90,6=90,7=90,8=90,9=90",
  );
  assert.match(second, /^F,1:0=30,1=150,/);
  assert.equal(second.split("=").length - 1, 11);
});

test("the sample library contains exactly the target-pose presets", () => {
  const { clips } = projectWithPresets();
  assert.deepEqual(
    clips.map((c) => c.name),
    [
      "Look Left",
      "Look Right",
      "Look Up",
      "Close Eyes",
      "Open Eyes",
      "Blink",
      "Left Wink",
      "Open Jaw",
      "Close Jaw",
      "Frown",
      "Smile",
      "Lift Tongue",
      "Startled",
      "Laugh",
      "Go Home",
    ],
  );
  assert.ok(clips.every((c) => c.steps.every((s) => s.mode === "target")));
  assert.deepEqual(clips.at(-1)!.steps[0].values, rest);
});

test("loading a v2 rest step normalizes only its masked channels and retains relative playback", () => {
  const c = preset("legacy", { jaw_open: 0.4, lid_tl: -1 }, 200);
  c.steps[0].mode = "delta";
  const neutral = preset("home", { jaw_open: 1, lid_tl: 0 }, 200);
  neutral.steps[0].mode = "rest";
  const legacy = insertClip(
    insertClip({ ...newProject(), clips: [c, neutral] }, c, 0),
    neutral,
    300,
  );
  const next = validateProject(legacy);
  assert.equal(next.clips[0].steps[0].mode, "delta");
  assert.equal(next.clips[1].steps[0].mode, "target");
  assert.deepEqual(next.clips[1].steps[0].values, { jaw_open: 0, lid_tl: rest.lid_tl });
  assert.equal(neutral.steps[0].mode, "rest");
  for (const t of [0, 100, 200, 300, 400, 500])
    assert.deepEqual(evaluateTimeline(legacy, t), evaluateTimeline(next, t));
});
