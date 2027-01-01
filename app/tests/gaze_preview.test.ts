import assert from "node:assert/strict";
import test from "node:test";
import { defaults } from "../core/hardware";
import { compileClip, compileTimeline } from "../core/motion";
import { insertClip } from "../core/timeline";
import { newProject, preset, rest } from "../core/model";
import { gazePreview } from "../src/editor/gazePreview";
import { drawGazePath } from "../src/editor/gazeStroke";

const profile = defaults();
const point = { x: .8, y: .4 };
const base = preset("闭环", { gaze_lr: .5, gaze_ud: .5, jaw_open: .7 }, 1500);
const clip = drawGazePath(base, 0, [point, { x: .3, y: .7 }, point]);
test("a standalone stroke previews exactly one segment, keeping earlier targets and other axes", () => {
  const p = newProject();
  const preview = gazePreview(p, clip, 0, profile)!;
  assert.equal(preview.duration, 1500);
  const at = compileClip(clip, rest, p.follow, profile);
  for (let ms = 0; ms <= 1500; ms += 50) assert.deepEqual(preview.at(ms), at(ms));
  assert.equal(preview.at(1500).jaw_open, .7);
  assert.equal(gazePreview(p, base, 0, profile), null);
});

test("drawing a draft leaves even a scaled placement alone and previews the editor duration", () => {
  const before = preset("左", { gaze_lr: 0, gaze_ud: .1 }, 800);
  let p = insertClip({ ...newProject(), clips: [before, base] }, before, 0);
  p = insertClip(p, base, 900, 3000);
  const preview = gazePreview(p, clip, 0, profile)!;
  assert.equal(preview.duration, 1500);
  const at = compileClip(clip, rest, p.follow, profile);
  const timeline = compileTimeline(p);
  assert.equal(timeline(900).gaze_lr, 0);
  assert.notEqual(preview.at(0).gaze_lr, timeline(900).gaze_lr);
  for (let ms = 0; ms <= 1500; ms += 50) assert.deepEqual(preview.at(ms), at(ms));
  assert.equal(timeline(3900).gaze_lr, .5);
});
