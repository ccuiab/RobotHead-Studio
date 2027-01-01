import { test } from "node:test";
import assert from "node:assert/strict";
import {
  angle, calibrationValue, commandedAngles, defaultAngle, defaultHomeSequence,
  defaults, endpoint, frames, homeSequence, loadProfileData, naturalAnchor, normalized,
  validCalibration, validProfile,
} from "../core/hardware";
import { evaluateTimelineDiagnostics } from "../core/motion";
import { insertClip } from "../core/timeline";
import { newProject, preset, rest } from "../core/model";
import { patchServo, rebaseCalibrationDraft, safeJog } from "../src/hardware/servoLayout";

const online = { boards: [true, true] as [boolean, boolean], bench: false };

test("unchanged v2 profiles keep every old knot and derive the default from the rest expression", () => {
  const p = defaults();
  for (const s of p.servos) {
    s.mid = s.min + 3;
    assert.equal(defaultAngle(s), angle(s, rest[s.dof]));
    assert.deepEqual(patchServo(s, { ch: s.ch }), s);
    for (let k = 0; k <= 1000; k++) {
      const x = s.reverse ? 1 - k / 1000 : k / 1000;
      const legacy = Math.round(x <= .5 ? s.min + (s.mid - s.min) * x * 2
        : s.mid + (s.max - s.mid) * (x - .5) * 2);
      assert.equal(angle(s, k / 1000), legacy);
    }
  }
  assert.deepEqual(loadProfileData(JSON.parse(JSON.stringify(p))).profile, p);
  assert.deepEqual(defaultHomeSequence(p, online), homeSequence(p, rest, online));
});

test("all 21 calibrated motors round-trip all commands in either direction, with rest matching home", () => {
  for (const invert of [true, false]) {
    const p = defaults();
    p.servos = p.servos.map((s, i) => {
      const min = 20 + i, max = 159 - i, reverse = invert !== s.reverse;
      const neutral = rest[s.dof];
      const home = neutral === .5 ? min + 17 + i : (neutral === 0) !== reverse ? min : max;
      const next = patchServo(s, { min, max, reverse, home });
      assert.equal(calibrationValue(next, "home"), home);
      assert.equal(angle(next, neutral), home);
      assert.equal(normalized(next, home), neutral);
      assert.equal(angle(next, 0), reverse ? max : min);
      assert.equal(angle(next, 1), reverse ? min : max);
      for (let a = min; a <= max; a++) assert.equal(angle(next, normalized(next, a)), a);
      for (const t of [.25, .5, .75]) {
        const x = reverse ? 1 - t : t;
        const expected = neutral !== .5 ? min + (max - min) * x : x <= .5
          ? min + (home - min) * x * 2 : home + (max - home) * (x - .5) * 2;
        assert.equal(angle(next, t), Math.round(expected));
      }
      return next;
    });
    const saved = loadProfileData(JSON.parse(JSON.stringify(p)));
    assert.equal(saved.needsReview, false);
    assert.deepEqual(saved.profile, p);
    for (const status of [online, { boards: [false, true] as [boolean, boolean], bench: true }]) {
      const lines = defaultHomeSequence(saved.profile, status);
      assert.deepEqual(lines, homeSequence(p, rest, status));
      assert.deepEqual(commandedAngles(lines), commandedAngles(frames(p, rest, status)));
      assert.deepEqual(commandedAngles(lines), Object.fromEntries(
        p.servos.filter(s => status.boards[s.board]).map(s => [endpoint(s), s.home])));
    }
    const pair = p.servos.filter(s => s.dof === "jaw_open");
    for (const s of pair) {
      const jog = safeJog(p, s, defaultAngle(s));
      assert.equal(jog.value, 0);
      assert.deepEqual(commandedAngles([jog.command]), Object.fromEntries(pair.map(m => [endpoint(m), m.home])));
    }
    assert.throws(() => defaultHomeSequence(p, { boards: [false, true], bench: false }));
  }
});

test("jaw Home is independently editable without overwriting Min/Max and enforces open-stop bounds", () => {
  for (const s of defaults().servos.filter(s => rest[s.dof] !== .5)) {
    const key = naturalAnchor(s);
    assert.notEqual(key, "home");
    const edited = patchServo(s, { home: s.mid });
    assert.equal(defaultAngle(edited), s.mid);
    assert.equal(angle(edited, rest[s.dof]), s.mid);
    assert.equal(edited.min, s.min);
    assert.equal(edited.max, s.max);
    assert.ok(validCalibration(edited));
    const atClosed = patchServo(s, { home: s[key] });
    assert.ok(validCalibration(atClosed));
    assert.equal(defaultAngle(atClosed), s[key]);
    const atOpen = patchServo(s, { home: key === "min" ? s.max : s.min });
    assert.ok(!validCalibration(atOpen));
    const outOfRange = patchServo(s, { home: key === "min" ? s.min - 1 : s.max + 1 });
    assert.ok(!validCalibration(outOfRange));
    const narrow = patchServo(s, { min: 104, home: 104, max: 105 });
    const narrowChecked = key === "min" ? narrow : patchServo(s, { min: 104, home: 105, max: 105 });
    assert.ok(validCalibration(narrowChecked));
    for (const degrees of [104, 105]) assert.equal(angle(narrowChecked, normalized(narrowChecked, degrees)), degrees);
  }
  const p = defaults();
  p.servos[0] = patchServo(p.servos[0], { min: 104, home: 105, max: 106 });
  const clip = preset("闭眼", { lid_tl: 0 }, 100);
  const show = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  assert.equal(evaluateTimelineDiagnostics(show, validProfile(p)).speeds.get(show.items[0].id)!.peakDegPerSec, 10);
  p.servos[0].home = 104;
  assert.throws(() => defaultHomeSequence(p, online), /Home/);
});

test("off-centre gaze replaces a stale legacy knot and ambiguous anchors cannot be applied", () => {
  const p = defaults(), i = p.servos.findIndex(s => s.id === "gaze_ud");
  const gaze = patchServo(p.servos[i], { min: 74, home: 93, max: 112, reverse: false });
  p.servos[i] = { ...gaze, mid: 81 };
  assert.deepEqual(validProfile(p).servos[i], gaze);
  assert.deepEqual([74, 93, 112].map(a => normalized(gaze, a)), [0, .5, 1]);
  for (const home of [74, 112, 113, 73, 93.1, NaN, Infinity]) {
    const bad = patchServo(gaze, { home });
    assert.equal(validCalibration(bad), false);
    p.servos[i] = bad;
    assert.throws(() => defaultHomeSequence(p, online));
    assert.ok(Number.isFinite(normalized(bad, 74)));
  }
  assert.ok(!validCalibration(patchServo(gaze, { min: 92, max: 93 })));
  assert.ok(validCalibration(patchServo(gaze, { min: 92, max: 94 })));
});

test("rebase merges separate endpoint changes without conflicts on derived fields", () => {
  const p = defaults(), table = defaults(), saved = defaults();
  table.servos[0] = patchServo(p.servos[0], { home: 117 });
  saved.servos[0] = patchServo(p.servos[0], { min: 100 });
  assert.deepEqual(rebaseCalibrationDraft(p, table, saved).servos[0], patchServo(p.servos[0], { min: 100, home: 117 }));
  saved.servos[0] = patchServo(p.servos[0], { home: 118 });
  assert.throws(() => rebaseCalibrationDraft(p, table, saved), /Conflicting edits/);
});

test("v1 conversion requires review for collapsed lid knots", () => {
  const p = defaults();
  Object.assign(p.servos[0], { min: 1, mid: 2, max: 3 });
  const data = loadProfileData({ ...p, version: 1, pwmUs: [1000, 2000] });
  assert.ok(data.needsReview && data.migratedFromLegacy);
  const servo = data.profile.servos[0];
  assert.deepEqual([servo.min, defaultAngle(servo), servo.max], [46, 46, 47]);
  assert.throws(() => validProfile(data.profile));
  data.profile.servos[0] = patchServo(servo, { home: 47, max: 48 });
  assert.equal(validProfile(data.profile), data.profile);
});

test("off-centre action diagnostics use the faster half of the calibrated motion", () => {
  const p = defaults(), i = p.servos.findIndex(s => s.id === "gaze_lr");
  const clip = preset("扫视", { gaze_lr: 1 }, 150);
  const show = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  for (const reverse of [false, true]) {
    p.servos[i] = patchServo(p.servos[i], { min: 40, home: 50, max: 90, reverse });
    const d = evaluateTimelineDiagnostics(show, p, { ...rest, gaze_lr: 0 });
    const speed = d.speeds.get(show.items[0].id)!;
    assert.ok(speed.overSpeed && Math.abs(speed.peakDegPerSec - 800 / 1.5) < 1e-6);
  }
});
