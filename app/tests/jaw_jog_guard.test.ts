import assert from "node:assert/strict";
import test from "node:test";
import { angle, defaults, endpoint, type Profile, type Servo } from "../core/hardware";
import { rest } from "../core/model";
import { calibrationJogger, jogControl } from "../src/hardware/servoCalibration";

function fixture() {
  const profile = defaults();
  const left = profile.servos.find(s => s.id === "JL")!;
  const right = profile.servos.find(s => s.id === "JR")!;
  const writes: string[] = [], previews: Record<string, number>[] = [];
  const jog = calibrationJogger(async lines => { writes.push(...lines); }, angles => previews.push(angles));
  const state = {
    profile, port: "mock", confirmed: true, emergency: false, busy: false, wiringChanged: false,
    boardStatus: { boards: [true, true] as [boolean, boolean], bench: false },
    angles: { [endpoint(left)]: 90, [endpoint(right)]: 90 }, pose: rest, wide: false, jawLinked: true,
  };
  function step(servo: Servo, target: number, overrides: Partial<typeof state> = {}) {
    return jog(profile, servo, target, jogControl(servo, { ...state, ...overrides }));
  }
  return { profile, left, right, state, writes, previews, jog, step };
}

test("after individual JR adjustment, switching to JL and re-linking cannot pull JR from 110 to 91", async () => {
  const { left, right, state, writes, step } = fixture();
  await step(right, 110, { jawLinked: false });
  state.angles[endpoint(right)] = 110;
  for (const servo of [left, right]) {
    const control = jogControl(servo, state);
    assert.ok(control.blocked);
    assert.match(control.jawWarning ?? "", /align.*confirm/);
    await step(servo, state.angles[endpoint(servo)] - 1);
  }
  assert.deepEqual(writes, ["J,1,1,110"]);
  state.angles[endpoint(right)] = 90;
  await step(left, 89);
  assert.deepEqual(writes, ["J,1,1,110", "F,1:0=89,1=91"]);
});

test("linked motion requires two current in-range confirmations, including after expansion or reconnection", async () => {
  const { state, left, right, step, writes, profile, jog } = fixture();
  for (const value of [NaN, 89, 127, 90.5, 180]) {
    await step(left, 89, { wide: true, angles: { ...state.angles, [endpoint(right)]: value } });
  }
  await step(left, 89, { angles: { [endpoint(left)]: 90 } });
  await step(left, 89, { angles: {} });
  await step(left, 89, { emergency: true });
  await step(left, 89, { wiringChanged: true });
  const stale = jogControl(left, state);
  const remapped: Profile = { ...profile, addresses: [0x42, 0x43] };
  await assert.rejects(jog(remapped, left, 89, stale), /align/);
  right.board = 0;
  await step(left, 89);
  assert.deepEqual(writes, []);
});

test("the send path checks both angles even without a profile at render time", async () => {
  const { state, left, right, profile, jog, writes } = fixture();
  const control = jogControl(left, {
    ...state, profile: undefined, angles: { ...state.angles, [endpoint(right)]: 110 },
  });
  await assert.rejects(jog(profile, left, 89, control), /align/);
  assert.deepEqual(writes, []);
});

test("asymmetric remapped jaws accept rounded common poses from either side and reject amplified steps", async () => {
  const { state, left, right, writes, step } = fixture();
  Object.assign(left, { min: 50, mid: 70, max: 93, board: 0, ch: 11 });
  Object.assign(right, { min: 84, mid: 112, max: 129, board: 0, ch: 14 });
  for (let i = 0; i <= 1000; i++) {
    const pose = i / 1000;
    state.angles = { [endpoint(left)]: angle(left, pose), [endpoint(right)]: angle(right, pose) };
    assert.equal(jogControl(left, state).blocked, false, "pose " + pose);
  }
  await step(left, 51);
  await step(right, 128);
  assert.deepEqual(writes, ["F,0:11=51,14=128", "F,0:11=51,14=128"]);
  left.mid = 51;
  await assert.rejects(step(left, 51), /would jump/);
  assert.equal(writes.length, 2);
});

test("offline linked preview can start without confirmed hardware commands", async () => {
  const { step, left, writes, previews } = fixture();
  await step(left, 89, { port: "", angles: {}, wide: true });
  assert.deepEqual(writes, []);
  assert.deepEqual(previews, [{ "1:0": 89, "1:1": 91 }]);
});
