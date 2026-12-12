import assert from "node:assert/strict";
import test from "node:test";
import { defaults } from "../shared/hardware";
import { compileClip, compileTimeline, insertClip, newProject, preset, rest } from "../shared/model";
import { gazePreview } from "../src/gazePreview";
import { drawGazePath } from "../src/gazeStroke";

const profile = defaults();
const point = { x: .8, y: .4 };
const base = preset("闭环", { gaze_lr: .5, gaze_ud: .5, jaw_open: .7 }, 1500);
const clip = drawGazePath(base, 0, [point, { x: .3, y: .7 }, point]);
test("a standalone stroke previews exactly one segment, keeping earlier targets and other axes", () => {
  const p = newProject();
  const preview = gazePreview(p, clip, 0, null, profile)!;
  assert.equal(preview.timelineEnd, null);
  assert.equal(preview.duration, 1500);
  const at = compileClip(clip, rest, p.follow, profile);
  for (let ms = 0; ms <= 1500; ms += 50) assert.deepEqual(preview.at(ms), at(ms));
  assert.equal(preview.at(1500).jaw_open, .7);
  assert.equal(gazePreview(p, base, 0, null, profile), null);
});

test("the selected scaled instance uses its composed start pose and the editor duration", () => {
  const before = preset("左", { gaze_lr: 0, gaze_ud: .1 }, 800);
  let p = insertClip({ ...newProject(), clips: [before, base] }, before, 0);
  p = insertClip(p, base, 900, 3000);
  const jaw = p.items.find(i => i.track === "jaw")!;
  const preview = gazePreview(p, clip, 0, jaw.id, profile)!;
  assert.equal(preview.timelineEnd, 3900);
  assert.equal(preview.duration, 1500);
  const at = compileTimeline({ ...p, clips: [before, clip] });
  assert.equal(preview.at(0).gaze_lr, 0);
  for (let ms = 0; ms <= 1500; ms += 50) assert.deepEqual(preview.at(ms), at(900 + ms * 2));
});
