import { test } from "node:test";
import assert from "node:assert/strict";
import {
  newProject,
  preset,
  insertClip,
  evaluateTimeline,
  rest,
  validateProject,
  uid,
  groups,
  values,
} from "../shared/model";
import {
  defaults,
  angle,
  frames,
  jog,
  conflicts,
  validProfile,
  addressCommand,
  normalized,
} from "../shared/hardware";
test("sparse concurrent tracks, direct seeking and fade envelopes", () => {
  const a = preset("扫视", { gaze_lr: 1 }, 1000, true),
    b = preset("眨眼", values("lids", [0, 0, 0, 0]), 1000);
  let p = newProject();
  p.clips = [a, b];
  p = insertClip(insertClip(p, a, 100), b, 100);
  p.items[1].fadeMs = 200;
  const direct = evaluateTimeline(p, 450);
  for (let t = 0; t < 450; t += 40) evaluateTimeline(p, t);
  assert.deepEqual(evaluateTimeline(p, 450), direct);
  assert.equal(direct.gaze_lr, 1);
  assert.equal(direct.lid_tl, 0);
  assert.equal(direct.jaw_open, 0);
  assert.equal(evaluateTimeline(p, 200).lid_br, 0.5);
  assert.deepEqual(evaluateTimeline(p, 1100), rest);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(p))), p);
});
test("multi-track insert shifts all lanes together and same-track overlap is rejected", () => {
  let p = newProject();
  const c = p.clips.find((c) => c.name === "大笑")!;
  p = insertClip(insertClip(p, c, 0), c, 0);
  assert.deepEqual(
    p.items.map((i) => i.startMs),
    [0, 0, c.durationMs, c.durationMs],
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
  const out = evaluateTimeline({ ...p, follow: true }, 0);
  assert.equal(out.lid_tl, 0);
  assert.equal(out.lid_tr, 0.6);
  assert.equal(evaluateTimeline(p, 0).lid_tr, 1);
});
test("21 motors / 20 normalized channels and opposed jaw linkage", () => {
  const p = validProfile(defaults());
  assert.equal(Object.values(groups).flat().length, 20);
  assert.equal(p.servos.length, 21);
  const [l, r] = p.servos.filter((s) => s.dof === "jaw_open");
  assert.deepEqual(
    [angle(l, 0), angle(r, 0), angle(l, 1), angle(r, 1)],
    [90, 90, 50, 130],
  );
  assert.equal(normalized(l, 70), 0.5);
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
    "F,0:0=150,1=50,2=10,3=130,4=113,5=90,6=95,7=65,8=90,9=90",
  );
  assert.match(second, /^F,1:0=50,1=130,/);
  assert.equal(second.split("=").length - 1, 11);
});
