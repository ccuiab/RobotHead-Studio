import test from "node:test";
import assert from "node:assert/strict";
import { SerialManager } from "../electron/serialManager";
import type { CalibrationRequest, CalibrationStatus } from "../shared/bridge";
import { addressCommand, defaults, endpoint } from "../shared/hardware";

const stripNumber = (line: string) => /^(CAL|STOP,)/.test(line) ? line.slice(0, line.lastIndexOf(",")) : line;
const pong = "PONG,B0:1,B1:1,STOP:1,PWM:500-2500,CAL:2";
async function fixture(report = pong) {
  const profile = defaults(), writes: string[] = [], ready: boolean[] = [];
  let gate!: CalibrationStatus;
  let intercept: (line: string) => boolean | Promise<boolean> = () => false;
  const manager = new SerialManager(async raw => {
    const line = raw.trim();
    writes.push(line);
    if (await intercept(line)) return;
    if (line === "PING" || line.startsWith("ADDR,")) manager.receive(report);
    if (line.startsWith("ADDR,")) manager.receive("OK:ADDR");
    if (line.startsWith("CAL") || stripNumber(line) === "STOP") manager.receive("OK:" + line);
    if (line.startsWith("HOME,")) manager.receive("OK:HOME");
    if (line.startsWith("H,")) manager.receive("OK:H,B" + line[2]);
    if (line === "RESUME") manager.receive("OK:READY");
  }, () => {}, value => ready.push(!value), () => {}, () => {}, value => { gate = value; });
  manager.receive("BOOT");
  manager.receive(report);
  await manager.send([addressCommand(profile)]);
  const request = (degrees: number, start = true, servo = profile.servos[0]): CalibrationRequest => ({
    id: servo.id, board: servo.board, ch: servo.ch, address: profile.addresses[servo.board],
    reverse: servo.reverse, revision: gate.revision, degrees, start, singleJaw: false, expanded: false,
  });
  return { profile, manager, writes, ready, request, get gate() { return gate; },
    intercept(fn: typeof intercept) { intercept = fn; } };
}

test("locked calibration requires a fresh explicit target for each route and never enables full motion", async () => {
  const f = await fixture(), { manager, profile, request } = f;
  assert.equal(f.gate.mode, "ready");
  assert.deepEqual(f.writes, ["ADDR,40,41"]);
  for (const raw of ["CALBEGIN", "CAL,0,0,105", "CAM,0,0,105", "OK:CALBEGIN"])
    await assert.rejects(manager.send([raw], profile), /Invalid serial command/);
  for (const patch of [{ start: false }, { address: 65 }, { ch: 1 }, { reverse: true }, { expanded: 1 },
    { degrees: 0 }, { degrees: 180.1 }, { degrees: NaN }, { degrees: -1, expanded: true }])
    await assert.rejects(manager.calibrate({ ...request(105), ...patch } as CalibrationRequest, profile));
  const jaw = profile.servos.find(s => s.id === "JL")!;
  await assert.rejects(manager.calibrate(request(80, true, jaw), profile), /Disconnect the jaw linkage/);
  const first = request(103);
  await manager.calibrate(first, profile);
  await assert.rejects(manager.calibrate(first, profile), /expired/);
  assert.deepEqual(f.gate.angles, { "0:0": 103 });
  await manager.ping();
  assert.deepEqual(f.gate.angles, { "0:0": 103 });
  await assert.rejects(manager.calibrate(request(106, false), profile), /1° steps/);
  await assert.rejects(manager.calibrate(request(103), profile), /1° steps/);
  await assert.rejects(manager.calibrate(request(profile.servos[1].mid, false, profile.servos[1]), profile), /1° steps/);
  await manager.calibrate(request(104, false), profile);
  await manager.calibrate(request(103, false), profile);
  await manager.calibrate({ ...request(80, true, jaw), singleJaw: true }, profile);
  assert.equal((f.gate as CalibrationStatus).angles[endpoint(jaw)], 80);
  assert.deepEqual(f.writes.map(stripNumber), ["ADDR,40,41", "CALBEGIN", "CAL,0,0,103", "PING", "CAL,0,0,104",
    "CAL,0,0,103", "CALBEGIN", "CAL,1,0,80"]);
  for (const command of ["F,0:0=103", "J,0,0,103"])
    await assert.rejects(manager.send([command], profile), /locked/);
  assert.equal(f.ready.includes(true), false);
  await manager.home(f.gate.revision, profile);
  assert.deepEqual(f.gate.angles, {});
  assert.equal(f.ready.at(-1), true);
  assert.equal(f.writes.at(-1), "RESUME");
  await assert.rejects(manager.calibrate(request(104), profile), /locked/);
});

test("CAL rejects old firmware, incomplete boards, invalid profiles and stale mappings", async () => {
  for (const report of [pong.slice(0, -6), pong.replace("CAL:2", "CAL:1"), pong.replace("B1:1", "B1:0")]) {
    const f = await fixture(report);
    await assert.rejects(f.manager.calibrate(f.request(104), f.profile), /firmware|Board offline/);
    assert.deepEqual(f.writes, ["ADDR,40,41"]);
  }
  const f = await fixture();
  const bad = defaults();
  bad.servos[1].ch = 0;
  await assert.rejects(f.manager.calibrate(f.request(105), bad), /Duplicate channel/);
  const changed = defaults();
  changed.addresses[1]++;
  await assert.rejects(f.manager.calibrate(f.request(105), changed), /address/);
  assert.deepEqual(f.writes, ["ADDR,40,41"]);
});

test("STOP cancels both stages, rejects queued retries and requires fresh PING and new target", async () => {
  for (const waiting of ["CALBEGIN", "CAL,0,0,105"]) {
    const f = await fixture(), { manager, profile } = f;
    const old = f.request(105);
    f.intercept(line => stripNumber(line) === waiting);
    const pending = assert.rejects(manager.calibrate(old, profile), /Emergency stop/);
    await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(manager.calibrate(old, profile), /Wait/);
    const late = f.writes.at(-1)!;
    const stop = manager.stop();
    manager.receive("OK:" + late);
    await Promise.all([pending, stop]);
    assert.match(f.writes.at(-1)!, /^STOP,[1-9]\d*$/);
    if (waiting === "CALBEGIN") assert.equal(f.writes.some(line => line.startsWith("CAL,")), false);
    assert.equal(f.gate.mode, "stopped");
    assert.deepEqual(f.gate.angles, {});
    await assert.rejects(manager.calibrate(f.request(105), profile), /locked/);
    await manager.ping();
    assert.equal(f.gate.mode, "ready");
    await assert.rejects(manager.calibrate(old, profile), /expired/);
    await assert.rejects(manager.calibrate(f.request(106, false), profile), /1° steps/);
  }
});

test("bad channel, angle, board or BOOT during CAL cannot establish a target", async () => {
  for (const bad of ["OK:CAL,0,1,105", "OK:CAL,0,0,104", "OK:CAL,1,0,105", "BOOT", "ERR:I2C,B1", "close"]) {
    const f = await fixture(), { manager } = f;
    f.intercept(line => {
      if (!line.startsWith("CAL,")) return false;
      if (bad === "close") manager.close();
      else manager.receive(bad.startsWith("OK:CAL") ? bad + "," + line.split(",").at(-1) : bad);
      manager.receive("OK:" + line);
      return true;
    });
    await assert.rejects(manager.calibrate(f.request(105), f.profile));
    assert.deepEqual(f.gate.angles, {});
    assert.notEqual(f.gate.mode, "ready");
    if (bad === "BOOT") {
      manager.receive(pong);
      await manager.ping();
      assert.equal(f.gate.mode, "reconnect");
      await assert.rejects(manager.home(f.gate.revision, f.profile), /Reconnect/);
    }
  }
});

test("a changed route or freshly restored board invalidates earlier calibration steps", async () => {
  const f = await fixture(), { manager, profile } = f;
  await manager.calibrate(f.request(105), profile);
  const step = f.request(104, false);
  manager.receive(pong.replace("B0:1", "B0:0"));
  await manager.ping();
  assert.deepEqual(f.gate.angles, {});
  await assert.rejects(manager.calibrate(step, profile), /expired/);
  await manager.calibrate(f.request(105), profile);
  await manager.send(["STOP"]);
  profile.addresses[1]++;
  await manager.send([addressCommand(profile)]);
  assert.deepEqual(f.gate.angles, {});
  await assert.rejects(manager.calibrate(f.request(104, false), profile), /1° steps/);
});

test("a repeated angle needs a unique reply number across steps and reconnects", async () => {
  const f = await fixture(), { manager, profile } = f;
  await manager.calibrate(f.request(105), profile);
  const original = f.writes.at(-1)!;
  await manager.calibrate(f.request(104, false), profile);
  f.intercept(line => {
    if (!line.startsWith("CAL,")) return false;
    manager.receive("OK:" + original);
    return true;
  });
  await assert.rejects(manager.calibrate(f.request(105, false), profile), /reply/);
  assert.deepEqual(f.gate.angles, {});
  manager.close();
  const g = await fixture();
  await g.manager.calibrate(g.request(105), g.profile);
  const numbers = [...f.writes, ...g.writes].filter(line => line.startsWith("CAL")).map(line => {
    const id = Number(line.split(",").at(-1));
    assert.ok(Number.isInteger(id) && id >= 1 && id <= 2147483647);
    return id;
  });
  assert.equal(numbers.length, 6);
  assert.equal(new Set(numbers).size, 6);
});

test("STOP overtakes a stalled write or drain, even after CALBEGIN acknowledgement", async () => {
  for (const earlyAck of [true, false]) {
    const f = await fixture(), { manager } = f;
    f.intercept(line => {
      if (!line.startsWith("CALBEGIN,")) return false;
      if (earlyAck) manager.receive("OK:" + line);
      return new Promise<boolean>(() => {});
    });
    const waiting = assert.rejects(manager.calibrate(f.request(105), f.profile), /Emergency stop/);
    await new Promise(resolve => setImmediate(resolve));
    const stop = manager.stop();
    assert.equal(f.gate.mode, "stopping");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.writes.map(stripNumber), ["ADDR,40,41", "CALBEGIN", "STOP"]);
    await Promise.all([waiting, stop]);
    assert.equal(f.gate.mode, "stopped");
    assert.deepEqual(f.gate.angles, {});
  }
});

test("a stalled transport or missing STOP acknowledgement never reports a confirmed stop", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const command of ["STOP", "CALBEGIN"]) {
    const f = await fixture(), { manager } = f;
    f.intercept(line => {
      if (stripNumber(line) !== command) return false;
      if (command === "STOP") return true;
      manager.receive("OK:" + line);
      return new Promise<boolean>(() => {});
    });
    const failure = assert.rejects(command === "STOP" ? manager.stop() :
      manager.calibrate(f.request(105), f.profile), /timed out/);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(1001);
    await failure;
    assert.equal(f.gate.mode, "fault");
    manager.receive("OK:STOP");
    await manager.ping();
    assert.equal(f.gate.mode, "fault");
    await assert.rejects(manager.home(f.gate.revision, f.profile), /Reconnect/);
    assert.equal(f.writes.some(line => line.startsWith("CAL,")), false);
  }
});

test("a late STOP receipt cannot confirm a retry on CAL:2 or a legacy connection", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const report of [pong, pong.slice(0, -6)]) {
    const f = await fixture(report), { manager } = f;
    f.intercept(line => stripNumber(line) === "STOP");
    const timedOut = assert.rejects(manager.stop(), /timed out/);
    await new Promise(resolve => setImmediate(resolve));
    const first = f.writes.at(-1)!;
    t.mock.timers.tick(1001);
    await timedOut;
    const retry = assert.rejects(manager.stop(), /timed out|unconfirmed/);
    const second = f.writes.at(-1)!;
    assert.equal(first === second, report !== pong);
    manager.receive("OK:" + first);
    await new Promise(resolve => setImmediate(resolve));
    if (report === pong) {
      assert.equal(f.gate.mode, "stopping");
      t.mock.timers.tick(1001);
    }
    await retry;
    assert.equal(f.gate.mode, "fault");
    assert.deepEqual(f.gate.angles, {});
  }
  const old = await fixture(pong.slice(0, -6));
  await old.manager.stop();
  assert.equal(old.writes.at(-1), "STOP");
});

test("STOP during the acknowledgement guard invalidates the dial edit before it returns", async () => {
  const f = await fixture();
  const result = assert.rejects(f.manager.calibrate({ ...f.request(90), expanded: true }, f.profile), /expired/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.gate.angles["0:0"], 90);
  await f.manager.stop();
  await result;
  assert.deepEqual(f.gate.angles, {});
});
