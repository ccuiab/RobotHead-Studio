import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { audioCandidates, savedAudioPath } from "../electron/audioPaths";
import { encodeArduinoTimeline } from "../core/arduinoExport";
import { DEMO_AUDIO, DEMO_DURATION_MS, demonstration } from "../core/demonstration";
import { angle, defaults } from "../core/hardware";
import { servoSpecs } from "../core/servoSpecs";
import { parseProjectJSON } from "../core/project";
import { compileTimeline, evaluateTimelineDiagnostics } from "../core/motion";
import { dofs, newProject, rest, sequentialSteps, setClipStepDuration, setClipStepGap } from "../core/model";

test("a new project reopens blank and rests without an action or soundtrack", () => {
  const project = newProject();
  assert.deepEqual(project, {
    version: 2, lidHome: 0.5, name: "Untitled", follow: false, audioPath: null, clips: [], items: [],
  });
  assert.deepEqual(parseProjectJSON(JSON.stringify(project)), project);
  const pose = compileTimeline(project, defaults());
  assert.deepEqual(pose(0), rest);
  assert.deepEqual(pose(5000), rest);
  assert.notEqual(project.clips, newProject().clips);
  assert.notEqual(project.items, newProject().items);
});

test("portable demo reopens with an adjacent Vorbis score of the same duration", t => {
  const dir = mkdtempSync(join(tmpdir(), "robothead-example-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const folder = join(dir, "外置示例 The Entertainer");
  execFileSync(process.execPath, ["--import", "tsx", "scripts/export-entertainer.ts", folder]);
  const path = join(folder, "entertainer.json");
  const project = parseProjectJSON(readFileSync(path, "utf8"));
  assert.equal(project.name, "The Entertainer");
  for (const clip of project.clips) {
    assert.match(clip.name, /[A-Za-z]/);
    assert.doesNotMatch(clip.name, /\p{Script=Han}/u);
  }
  assert.equal(project.audioPath, DEMO_AUDIO);
  const music = audioCandidates(path, project.audioPath!)[0];
  assert.equal(music, join(folder, DEMO_AUDIO));
  assert.equal(savedAudioPath(path, music), DEMO_AUDIO);
  const bytes = readFileSync(music);
  assert.equal(bytes.toString("ascii", 0, 4), "OggS");
  assert.equal(bytes.toString("ascii", 29, 35), "vorbis");
  assert.equal(bytes[39], 2, "stereo soundtrack");
  const rate = bytes.readUInt32LE(40);
  const lastPage = bytes.lastIndexOf("OggS");
  assert.ok(bytes[lastPage + 5] & 4);
  const frames = Number(bytes.readBigUInt64LE(lastPage + 6));
  assert.equal(frames * 1000 / rate, DEMO_DURATION_MS);
  assert.equal(Math.max(...project.items.map(i => i.startMs + i.durationMs)), DEMO_DURATION_MS);
});

test("all four-step phrases are placed and support normal segment and gap edits", () => {
  const project = demonstration();
  const phrases = project.clips.filter(c => c.steps.length === 4);
  assert.equal(phrases.length, 13);
  for (const clip of phrases) {
    assert.ok(project.items.some(i => i.clipId === clip.id), clip.name);
    assert.ok(sequentialSteps(clip.steps), clip.name);
    const edited = setClipStepDuration(clip, 2, clip.steps[2].durationMs + 50);
    assert.equal(edited.durationMs, clip.durationMs + 50);
    const gap = setClipStepGap(clip, 1, 123);
    assert.equal(gap.steps[1].offsetMs, gap.steps[0].durationMs + 123);
  }
});

test("repeatable Studio playback hits the pickup, laugh and wink, then rests within Nano limits", () => {
  const profile = defaults();
  const project = demonstration();
  const diag = evaluateTimelineDiagnostics(project, profile);
  assert.deepEqual(diag.violations, []);
  assert.deepEqual(diag.speedWarnings, []);
  assert.equal(diag.instanceMinDurations.size, 108);
  for (const floor of diag.instanceMinDurations.values()) assert.equal(floor.tooFast, false);
  const at = compileTimeline(project, profile);
  const example = parseProjectJSON(readFileSync("../examples/The Entertainer/entertainer.json", "utf8"));
  const again = compileTimeline(example, profile);
  assert.ok(example.clips.some(c => c.steps.some(s => s.gazePath)));
  assert.deepEqual(at(0), rest);
  assert.equal(at(4800).jaw_open, .56);
  assert.equal(at(5400).jaw_open, .72);
  assert.equal(at(20100).jaw_open, .9);
  assert.equal(at(20400).jaw_open, .6);
  assert.equal(at(30000).lid_tl, 0);
  assert.equal(at(30000).lid_tr, rest.lid_tr);
  assert.equal(at(29010).tongue_ud, .9);
  assert.equal(at(58800).lid_tl, 0);
  assert.deepEqual(at(DEMO_DURATION_MS), rest);
  const moved = new Set<string>();
  let next = rest;
  for (let t = DEMO_DURATION_MS; t >= 0; t -= 40) {
    const pose = at(t);
    assert.deepEqual(pose, again(t), "Bundled example at " + t);
    for (const servo of profile.servos) {
      const change = Math.abs(angle(servo, next[servo.dof]) - angle(servo, pose[servo.dof]));
      assert.ok(change <= servoSpecs[servo.id].maxDegPerSec * .04, servo.id + " at " + t);
    }
    next = pose;
    for (const axis of dofs) if (pose[axis] !== rest[axis]) moved.add(axis);
    if (pose.tongue_ud > .5) assert.ok(pose.jaw_open > .6);
  }
  assert.equal(moved.size, dofs.length);
  for (const interval of [40, 50, 80, 100] as const)
    assert.ok(encodeArduinoTimeline(project, profile, interval, DEMO_DURATION_MS).estimate.fitsNano);
});
