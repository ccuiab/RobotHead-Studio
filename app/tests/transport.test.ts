import assert from "node:assert/strict";
import test from "node:test";
import { clearPlaybackTimers, frameThrottle, startPlaybackTimers, type PlaybackTimers } from "../src/transport";
import { compileClip, followLids } from "../core/motion";
import { dofs, preset, rest, samePose } from "../core/model";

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

test("live motion samples the clock at dispatch even when board replies miss a 40 ms tick", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  t.mock.method(performance, "now", () => Date.now());
  const sent: [number, number][] = [];
  let ack!: () => void;
  const stream = frameThrottle<number>(degrees => {
    sent.push([Date.now(), degrees]);
    return new Promise<void>(resolve => { ack = resolve; });
  });
  const sample = () => Math.round(Date.now() * .3); // 60° in 200 ms
  stream.sampleAtSend(sample);
  for (const ms of [40, 55, 80, 110, 120, 160, 165]) {
    t.mock.timers.tick(ms - Date.now());
    if (ms % 40 === 0) stream.sampleAtSend(sample);
    else { ack(); await Promise.resolve(); }
  }
  assert.deepEqual(sent, [[0, 0], [55, 17], [110, 33], [165, 50]]);
  stream.sampleAtSend(() => assert.fail("stopped motion must not be sampled"));
  stream.cancel();
  ack();
  await Promise.resolve();
  t.mock.timers.tick(100);
  assert.equal(sent.length, 4);
});

test("a delayed timer yields to a due renderer update without duplicate or early sends", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  const sent: number[] = [];
  const stream = frameThrottle<number>(value => { sent.push(value); });
  stream.push(1);
  clock = 5;
  stream.push(2);
  clock = 39.9;
  stream.checkPending();
  assert.deepEqual(sent, [1]);
  clock = 41;
  stream.push(3);
  stream.checkPending();
  t.mock.timers.tick(100);
  assert.deepEqual(sent, [1, 3]);
  clock = 45;
  stream.push(4);
  stream.cancel();
  clock = 125;
  stream.checkPending();
  assert.deepEqual(sent, [1, 3]);
});
