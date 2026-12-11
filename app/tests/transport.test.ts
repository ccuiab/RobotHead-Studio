import assert from "node:assert/strict";
import test from "node:test";
import { clearPlaybackTimers, frameThrottle, standalonePreview, startPlaybackTimers, type PlaybackTimers } from "../src/transport";
import { compileClip, dofs, followLids, newProject, preset, rest, samePose } from "../shared/model";

test("standalone preview starts at rest, holds the authored endpoint for 240 ms and eases back to rest", () => {
  const target = followLids({ ...rest, jaw_open: 1, gaze_ud: 0 }, true);
  for (const [clipMs, returnMs] of [[100, 260], [400, 400], [1200, 500]]) {
    const clip = preset("张嘴低头", { jaw_open: 1, gaze_ud: 0 }, clipMs);
    const { durationMs, poseAt } = standalonePreview(clip, true);
    const returnStart = clipMs + 240;
    assert.equal(durationMs, returnStart + returnMs);
    assert.deepEqual(poseAt(0), rest);
    assert.equal(poseAt(clipMs / 2).jaw_open, 0.5);
    for (const ms of [clipMs, clipMs + 120, returnStart]) assert.deepEqual(poseAt(ms), target);
    assert.equal(poseAt(returnStart + returnMs / 4).jaw_open, 0.84375);
    assert.equal(poseAt(returnStart + returnMs / 2).jaw_open, 0.5);
    assert.deepEqual(poseAt(durationMs), rest);
    assert.deepEqual(poseAt(durationMs + 100), rest);
    assert.deepEqual(compileClip(clip, rest, true)(durationMs), target);
  }
});

test("blink, wink and all-rest previews finish at their original duration", () => {
  const { clips } = newProject();
  for (const name of ["双眼眨眼", "左眼 Wink", "全部归自然位"]) {
    const clip = clips.find(c => c.name === name)!;
    const { durationMs, poseAt } = standalonePreview(clip, true);
    assert.equal(durationMs, clip.durationMs);
    assert.deepEqual(poseAt(0), rest);
    assert.deepEqual(poseAt(durationMs), rest);
    if (name !== "全部归自然位") {
      assert.equal(poseAt(110).lid_tl, 0);
      assert.equal(poseAt(110).lid_tr, name === "左眼 Wink" ? 1 : 0);
    }
  }
});

test("compileClip applies sparse deltas from an explicit base pose", () => {
  const c = preset("jaw", {jaw_open:.2}, 200);
  c.steps[0].mode = "delta";
  const base = Object.freeze({ ...rest, gaze_ud:.23, jaw_open:.3, tongue_ud:.9, cheek_ll:.24 });
  const at = compileClip(c, base);
  assert.deepEqual(at(0), base);
  for (const t of [0, 27, 100, 200]) for (const d of dofs)
    if (d !== "jaw_open") assert.equal(at(t)[d], base[d]);
  assert.equal(at(200).jaw_open, .5);
  assert.equal(base.jaw_open, .3);
  assert.equal(compileClip(c)(200).jaw_open, .2);
});

test("compileClip applies gaze-driven lid following once with an explicit base pose", () => {
  const base = followLids({...rest, gaze_ud:.15, lid_tl:.62, lip_lr:.21}, true);
  const jaw = compileClip(preset("jaw", {jaw_open:.67}), base, true);
  assert.deepEqual(jaw(0), base);
  assert.equal(jaw(500).lid_tl, base.lid_tl);
  const gaze = compileClip(preset("gaze", {gaze_ud:.5}), base, true);
  assert.equal(gaze(1000).lid_tl, .62);
  assert.equal(gaze(1000).lip_lr, .21);
});

test("static playback holds compare all 20 numeric channels even across different pose objects", () => {
  assert.ok(samePose(rest, {...rest}));
  assert.equal(samePose(rest, undefined), false);
  for (const d of dofs) assert.equal(samePose(rest, {...rest, [d]:rest[d] + .01}), false);
});

test("scrub bursts send at most once per 40 ms, deliver the last sample and cancel pending motion", t => {
  t.mock.timers.enable({apis:["setTimeout","Date"], now:0});
  t.mock.method(performance, "now", () => Date.now());
  const sent: [number, number][] = [];
  const scrub = frameThrottle<number>(value => { sent.push([Date.now(), value]); });
  for (let i = 0; i < 95; i++) {
    scrub.push(i);
    t.mock.timers.tick(1);
  }
  t.mock.timers.tick(25);
  assert.deepEqual(sent, [[0,0],[40,39],[80,79],[120,94]]);
  scrub.push(100);
  scrub.cancel();
  t.mock.timers.tick(100);
  assert.equal(sent.at(-1)![1], 94);
});

test("a first tick already at the end creates no interval or animation frame", () => {
  let active = true;
  const timers: PlaybackTimers = { ticker:null, serialTimer:null };
  startPlaybackTimers(timers, () => active, () => {active = false;}, () => assert.fail("render after end"));
  assert.deepEqual(timers, {ticker:null, serialTimer:null});
});

test("disposing playback clears its serial timer and its outstanding animation frame", t => {
  t.mock.timers.enable({apis:["setInterval"]});
  const cancelled: number[] = [];
  const original = Object.getOwnPropertyDescriptors(globalThis);
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable:true, value:() => 71 });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable:true, value:(id: number) => cancelled.push(id) });
  t.after(() => {
    for (const name of ["requestAnimationFrame", "cancelAnimationFrame"] as const) {
      if (original[name]) Object.defineProperty(globalThis, name, original[name]);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  const timers: PlaybackTimers = {ticker:null, serialTimer:null};
  const serial: (number | undefined)[] = [];
  const drawn: (number | undefined)[] = [];
  startPlaybackTimers(timers, () => true, ms => serial.push(ms), ms => drawn.push(ms), 135);
  assert.deepEqual(serial, [135]);
  assert.deepEqual(drawn, [135]);
  t.mock.timers.tick(40);
  assert.deepEqual(serial, [135, undefined]);
  clearPlaybackTimers(timers);
  t.mock.timers.tick(240);
  assert.equal(serial.length, 2);
  assert.deepEqual(cancelled, [71]);
  assert.deepEqual(timers, {ticker:null, serialTimer:null});
});

test("slow serial acknowledgements coalesce seeks without a catch-up burst", async t => {
  t.mock.timers.enable({apis:["setTimeout","Date"], now:0});
  t.mock.method(performance, "now", () => Date.now());
  const sent: [number, number][] = [];
  let ack!: () => void;
  const stream = frameThrottle<number>(value => {
    sent.push([Date.now(), value]);
    return new Promise<void>(ok => { ack = ok; });
  });
  stream.push(1);
  t.mock.timers.tick(40);
  stream.push(2);
  t.mock.timers.tick(35);
  stream.push(3);
  ack();
  await Promise.resolve();
  assert.deepEqual(sent, [[0,1], [75,3]]);
  t.mock.timers.tick(5);
  stream.push(4);
  ack();
  await Promise.resolve();
  t.mock.timers.tick(35);
  assert.deepEqual(sent, [[0,1], [75,3], [115,4]]);
  ack();
});
