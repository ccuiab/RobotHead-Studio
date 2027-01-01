import assert from "node:assert/strict";
import test from "node:test";
import {
  angle, calibrationValue, defaults, frames, loadProfileData, mappingChanged, type Profile, validProfile,
} from "../core/hardware";
import { servoMechDeltaRad, shaftRotationAtAngle } from "../src/viewport/kinematics";
import { cadAngle, crankDegrees, editCadAngle, shaftDegrees, wrapDegrees } from "../core/modelCalibration";
import { modelDegrees } from "../core/modelTravel";
import { servoSpecs } from "../core/servoSpecs";
import { dofs, rest } from "../core/model";
import { calibrationReference } from "../src/hardware/hardwareDraft";
import { patchServo } from "../src/hardware/servoLayout";

const motor = (p: Profile, id: string) => p.servos.find(s => s.id === id)!;
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, a + " ≠ " + b);

test("all 21 motors use a fixed CAD zero and three model anchors independent of PWM calibration", () => {
  const profile = defaults();
  assert.equal(new Set(profile.servos.map(s => s.dof)).size, 20);
  assert.equal(dofs.length, 20);
  for (const s of profile.servos) {
    const spec = servoSpecs[s.id];
    close(servoMechDeltaRad(s, spec.cadZeroValue), 0);
    for (const key of ["min", "home", "max"] as const) {
      const x = calibrationReference(s, key).value;
      const command = calibrationValue(s, key);
      assert.equal(angle(s, x), command);
      close(shaftDegrees(s, x), (modelDegrees(s.dof, x) - modelDegrees(s.dof, spec.cadZeroValue)) * spec.mechSign);
      close(shaftRotationAtAngle(s, command), servoMechDeltaRad(s, x));
      assert.equal(cadAngle(s, key), wrapDegrees(shaftDegrees(s, x)));
      const edited = validProfile(editCadAngle(profile, s.id, key, cadAngle(s, key) + 3));
      const next = motor(edited, s.id);
      assert.equal(cadAngle(next, key), wrapDegrees(cadAngle(s, key) + 3));
      close(shaftDegrees(next, x), shaftDegrees(s, x) + 3);
      assert.deepEqual(frames(edited, { ...rest, [s.dof]: x }), frames(profile, { ...rest, [s.dof]: x }));
      assert.equal(mappingChanged(profile, edited), false);
      assert.deepEqual(editCadAngle(edited, s.id, key, cadAngle(s, key)), profile);
    }
  }
  assert.equal(cadAngle(motor(profile, "lid_tl"), "home"), 354);
  assert.equal(cadAngle(motor(profile, "lid_tr"), "home"), 6);
});

test("359° → 0° → 1° follows the short arc through assembly, including reversed wiring", () => {
  let p = editCadAngle(defaults(), "gaze_lr", "min", -1);
  p = editCadAngle(p, "gaze_lr", "max", 361);
  const s = motor(p, "gaze_lr");
  assert.deepEqual(s.cadAngles, [359, 0, 1]);
  const reverse = patchServo(s, { min: 20, home: 70, max: 150, reverse: true });
  assert.equal(cadAngle(reverse, "min"), 1);
  assert.equal(cadAngle(reverse, "max"), 359);
  for (let i = 0; i <= 100; i++) {
    close(shaftDegrees(s, i / 100), i / 50 - 1);
    close(shaftDegrees(reverse, i / 100), i / 50 - 1);
  }
  p = editCadAngle(p, "gaze_lr", "home", 359);
  const custom = motor(p, "gaze_lr");
  close(shaftDegrees(custom, .5), -1);
  close(shaftDegrees(custom, .75), 0);
  close(shaftDegrees(custom, 1), 1);
  assert.deepEqual(loadProfileData(JSON.parse(JSON.stringify(p))).profile, p);
  assert.equal(servoSpecs.gaze_lr.cadZeroValue, .5);
});

test("jaw Home aliases the closed stop, with opposed local angles and separate electrical limits", () => {
  const p = editCadAngle(editCadAngle(defaults(), "JR", "min", 358), "JL", "min", 49);
  const left = motor(p, "JL"), right = motor(p, "JR");
  assert.deepEqual(left.cadAngles, [2, 2, 49]);
  assert.deepEqual(right.cadAngles, [358, 358, 311]);
  for (const x of [0, .25, .5, 1]) {
    close(shaftDegrees(left, x), -shaftDegrees(right, x));
    close(crankDegrees(left, x), 2 + 47 * x);
    close(crankDegrees(right, x), crankDegrees(left, x));
  }
  assert.equal(cadAngle(left, "max"), cadAngle(left, "home"));
  assert.equal(cadAngle(right, "min"), cadAngle(right, "home"));
  validProfile(p);
  right.cadAngles![2] = 10;
  assert.throws(() => validProfile(p), /mirrored/);
  right.cadAngles![0] = 42;
  assert.throws(() => validProfile(p), /closed stop/);
});

test("half-turn model anchors keep the two jaw shafts opposed even at the wrap tie", () => {
  for (const home of [0, 180, 359]) {
    const p = editCadAngle(editCadAngle(defaults(), "JL", "home", home), "JL", "min", home + 180);
    const left = motor(p, "JL"), right = motor(p, "JR");
    for (const x of [0, .25, .5, .75, 1]) {
      close(shaftDegrees(left, x), -shaftDegrees(right, x));
      close(shaftDegrees(left, x) - shaftDegrees(left, 0), 180 * x);
    }
  }
});

test("bad model anchors are rejected, old lid limits are preserved for review", () => {
  for (const bad of [null, 5, [], [1, 2], [2, 3, 360], [NaN, 0, 0], [1.2, 1, 3], new Array(3)]) {
    const p = defaults();
    Object.assign(p.servos[0], { cadAngles: bad });
    assert.throws(() => validProfile(p), /3D angles/);
  }
  const { lidHome, ...old } = defaults();
  Object.assign(old.servos[0], { min: 90, mid: 105, home: 120, max: 120 });
  const copy = structuredClone(old);
  const reviewed = loadProfileData(old);
  assert.equal(reviewed.needsReview, true);
  assert.equal(reviewed.profile.servos[0].home, undefined);
  assert.equal(reviewed.profile.servos[0].mid, 105);
  assert.equal(reviewed.profile.servos[0].max, 120);
  assert.deepEqual(old, copy);
  assert.throws(() => loadProfileData({ ...old, pwmUs: [1000, 2000] }), /PWM/);
});
