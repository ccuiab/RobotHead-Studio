import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { absoluteAudioPath, audioCandidates, savedAudioPath } from "../electron/audioPaths";
import { saveArduinoSketch, sketchName } from "../electron/arduinoSketch";
import { parseProjectJSON, validateProject } from "../core/project";
import { insertClip } from "../core/timeline";
import { newProject, preset } from "../core/model";

test("project import handles UTF-8 BOM, rejects malformed JSON and rejects array-valued modes", () => {
  const clip = preset("张嘴", { jaw_open: 0.2 }, 300);
  let project = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  project = insertClip(project, clip, 500);
  project.name = "演出 · The Entertainer";
  project.audioPath = "曲目/第一幕/开场.ogg";
  assert.deepEqual(parseProjectJSON("\uFEFF" + JSON.stringify(project)), project);
  assert.throws(() => parseProjectJSON("{"), /project JSON/);
  assert.throws(() => parseProjectJSON(JSON.stringify({ version: 1, clips: [null], items: [] })), /legacy project/);
  const malformed = structuredClone(project);
  Object.assign(malformed.clips[0].steps[0], { mode: ["target"] });
  assert.throws(() => parseProjectJSON(JSON.stringify(malformed)), /Invalid project/);
});

test("saved project retains nested soundtracks when moved and rebases them on Save As", () => {
  const fixture = tmpdir();
  const original = join(fixture, "original", "show.json");
  const music = join(fixture, "original", "music", "cue.wav");
  const hint = savedAudioPath(original, music)!;
  assert.equal(hint, "music/cue.wav");
  const moved = join(fixture, "moved", "show.json");
  const movedMusic = join(fixture, "moved", "music", "cue.wav");
  assert.equal(audioCandidates(moved, hint)[0], movedMusic);
  // A currently missing soundtrack remains anchored to its previous location.
  const resolved = absoluteAudioPath(moved, hint);
  const copy = join(fixture, "backup", "copy.json");
  const copyHint = savedAudioPath(copy, resolved)!;
  assert.equal(audioCandidates(copy, copyHint)[0], movedMusic);
  assert.equal(savedAudioPath(copy, absoluteAudioPath(copy, copyHint)), copyHint);
});

test("Arduino save creates a matching sketch folder and protects an occupied folder", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "robot-head-sketch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const selected = join(dir, "show.ino");
  const sketch = join(dir, "show", "show.ino");
  assert.equal(await saveArduinoSketch(selected, "first", writeFile), sketch);
  await assert.rejects(saveArduinoSketch(selected, "second", writeFile), /Sketch folder already exists/);
  assert.equal(await readFile(sketch, "utf8"), "first");
  assert.equal(await saveArduinoSketch(sketch, "second", writeFile), sketch);
  assert.equal(await readFile(sketch, "utf8"), "second");
  for (const invalid of ["show", "show.INO", "动作.ino", " ".repeat(4) + ".ino", "a".repeat(64) + ".ino"])
    await assert.rejects(saveArduinoSketch(join(dir, invalid), "", writeFile), /Invalid sketch name/);
  assert.equal(sketchName("CON.ino"), "robot_CON.ino");
  assert.equal(sketchName("机器人"), "robot_head.ino");
  await assert.rejects(saveArduinoSketch(join(dir, "failed.ino"), "", async () => {
    throw Error("disk error");
  }), /disk error/);
  await mkdir(join(dir, "failed"));
});

test("project validation preserves row order and checks nested split siblings on each track", () => {
  const clips = ["a", "b", "c"].map(id => ({ ...preset(id, { jaw_open: 1 }, 1000), id }));
  const row = (clipId: string, startMs: number, durationMs: number, instanceId = "split") =>
    ({ id: clipId + startMs, instanceId, track: "jaw" as const, clipId, startMs, durationMs });
  const items = [row("b", 20, 10), row("a", 0, 200), row("b", 30, 10), row("c", 200, 10, "next")];
  const project = { ...newProject(), clips, items };
  const before = structuredClone(project);
  assert.deepEqual(validateProject(project), before);
  assert.deepEqual(project, before);
  for (const conflict of [row("c", 100, 10, "other"), row("b", 25, 1), row("a", 199, 2)])
    assert.throws(() => validateProject({ ...project, items: [...items, conflict] }), /Invalid project/);
});
