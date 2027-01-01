import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { SerialManager } from "../electron/serialManager";
import { ProfileStore, rememberHardwareProfile } from "../electron/profileStore";
import { motorDraftErrors, parseAddress, swapRoute } from "../src/hardware/hardwareDraft";
import { calibrationJogger, jogControl } from "../src/hardware/servoCalibration";
import {
  commandedAngles, conflicts, defaultAngle, defaultHomeSequence, defaults, endpoint, frames, frameInterlock, homeSequence, mappingChanged, validProfile,
  type BoardStatus, type Profile,
} from "../core/hardware";
import { rest } from "../core/model";

const online: BoardStatus = { boards: [true, true], bench: false };
const status = (boards: [number, number], locked: boolean) =>
  "PONG,B0:" + boards[0] + ",B1:" + boards[1] + ",STOP:" + Number(locked) + ",PWM:500-2500";

test("address text follows the Nano range and profile validation rejects duplicate or sparse addresses", () => {
  for (const [text, expected] of [["08", 8], [" 0x43 ", 0x43], ["0X77", 0x77]] as const)
    assert.equal(parseAddress(text), expected);
  for (const text of ["", "40b", "0x", "0X7", "7", "0x78", "0xFF", "64.0", "-1"])
    assert.ok(Number.isNaN(parseAddress(text)), text);
  const profile = defaults();
  assert.throws(() => validProfile({ ...profile, addresses: [0x42, 0x42] }), /different I²C addresses/);
  assert.throws(() => validProfile({ ...profile, addresses: [, 0x41] }), /Invalid profile/);
});

test("draft route swap preserves calibration and resolves exactly one occupied endpoint", () => {
  const original = defaults(), draft = defaults();
  const [selected] = draft.servos;
  const displaced = draft.servos.find(s => s.id === "lip_ul")!;
  Object.assign(selected, { board: displaced.board, ch: displaced.ch, mid: 107 });
  assert.throws(() => validProfile(draft), /Duplicate channel/);
  const next = swapRoute(original, draft, selected.id);
  assert.ok(next);
  assert.equal(validProfile(next).servos.find(s => s.id === displaced.id)!.board, 0);
  assert.equal(next.servos.find(s => s.id === displaced.id)!.ch, 0);
  assert.equal(next.servos[0].mid, 107);
  assert.equal(endpoint(displaced), "1:2");
  Object.assign(draft.servos[1], { board: 0, ch: 0 });
  assert.equal(swapRoute(original, draft, selected.id), null);
  Object.assign(draft.servos[1], { board: 1, ch: 2 });
  assert.equal(swapRoute(original, draft, selected.id), null);
});

test("row errors cover every conflicting or invalid motor without outlining the unchanged jaw", () => {
  const applied = defaults(), draft = defaults();
  const motor = (id: string) => draft.servos.find(servo => servo.id === id)!;
  const issues = () => motorDraftErrors(draft, applied, new Set(conflicts(draft)));
  motor("JL").board = 0;
  assert.deepEqual([...issues().keys()].sort(), ["JL", "lid_tl"]);
  assert.match(issues().get("JL")!, /B0 CH0.*one board for both jaw motors/);
  assert.equal(swapRoute(applied, draft, "JL"), null);

  motor("lid_bl").ch = 0;
  motor("gaze_lr").ch = 4;
  motor("brow_r_tail").min = 180;
  assert.deepEqual([...issues().keys()].sort(), ["JL", "brow_r_tail", "gaze_lr", "gaze_ud", "lid_bl", "lid_tl"]);
  assert.match(issues().get("brow_r_tail")!, /Check Min, Home and Max/);
  assert.equal(swapRoute(applied, draft, "lid_bl"), null);
  const fixed = swapRoute(applied, draft, "gaze_lr")!;
  assert.deepEqual(conflicts(fixed).sort(), ["JL", "lid_bl", "lid_tl"]);
  assert.equal(endpoint(fixed.servos.find(s => s.id === "gaze_ud")!), "0:5");
});

test("jogging requires a matching applied endpoint and acknowledged angle, and cannot snap back across limits", async () => {
  const profile = defaults(), servo = profile.servos[0];
  const start = {
    port: "mock", confirmed: true, emergency: false, boardStatus: online, pose: rest, wide: false,
    jawLinked: true, busy: false, wiringChanged: false, angles: { [endpoint(servo)]: servo.mid },
  };
  const written: string[] = [];
  let acknowledge: () => void;
  const jog = calibrationJogger(async lines => {
    written.push(...lines);
    await new Promise<void>(resolve => { acknowledge = resolve; });
  }, () => assert.fail("Unexpected preview"));
  const step = (target: number, overrides: Partial<typeof start> = {}) =>
    jog(profile, servo, target, jogControl(servo, { ...start, ...overrides }));
  for (const patch of [{ wiringChanged: true }, { angles: {} }, { emergency: true }, { confirmed: false },
    { angles: { [endpoint(servo)]: NaN } }, { angles: { [endpoint(servo)]: servo.max + 3 } }])
    await step(servo.max, patch);
  await jog(profile, { ...servo, ch: 15 }, servo.mid + 1, jogControl(servo, start));
  await jog(profile, { ...servo, reverse: !servo.reverse }, servo.mid + 1, jogControl(servo, start));
  assert.deepEqual(written, []);
  const first = step(servo.mid + 1);
  await step(servo.mid - 1);
  acknowledge!();
  await first;
  const expanded = step(180, { wide: true, angles: { [endpoint(servo)]: 179 } });
  acknowledge!();
  await expanded;
  await step(181, { wide: true, angles: { [endpoint(servo)]: 180 } });
  assert.deepEqual(written, ["J,0,0,91", "J,0,0,180"]);
});

function instrumentSerial() {
  const writes: string[] = [], statuses: BoardStatus[] = [], positions: Record<string, number>[] = [];
  let report: [number, number] = [1, 1];
  let locked = true;
  const manager = new SerialManager(async payload => {
    for (const line of payload.trim().split("\n")) {
      writes.push(line);
      if (line === "STOP") manager.receive("OK:STOP");
      if (line.startsWith("ADDR,")) {
        manager.receive(status(report, true));
        manager.receive("OK:ADDR");
      }
      if (line.startsWith("HOME")) manager.receive("OK:HOME");
      if (/^[HJF],/.test(line)) manager.receive("OK:" + line[0] + ",B" + line[2]);
      if (line === "RESUME") manager.receive("OK:READY");
    }
  }, () => {}, value => { locked = value; }, value => statuses.push(value), value => positions.push(value));
  manager.receive(status(report, true));
  return { manager, writes, statuses, positions, get locked() { return locked; },
    setReport(value: [number, number]) { report = value; } };
}

test("acknowledged jogs block even queued frames across discard and reapply until a safe recovery", async () => {
  const f = instrumentSerial(), profile = defaults();
  const home = defaultHomeSequence(profile, online);
  const output = frames(profile, rest);
  await f.manager.send(home, profile);
  const jog = (degrees: number) => f.manager.send(["J,0,0," + degrees], profile);
  await jog(132);
  const out = jog(133);
  const queued = assert.rejects(f.manager.send(output, profile), /outside limits/);
  await Promise.all([out, queued]);
  const before = f.writes.length;
  await assert.rejects(f.manager.send(output, structuredClone(profile)), /outside limits/);
  await assert.rejects(f.manager.send(["J,0,0,120", "J,0,0,119"], profile), /one motor/);
  assert.equal(f.writes.length, before);
  assert.equal(f.locked, false);
  await jog(110);
  await f.manager.send(output, profile);
  const narrow = defaults();
  Object.assign(narrow.servos[0], { mid: 80, max: 89 });
  await assert.rejects(f.manager.send(frames(narrow, rest), narrow), /outside limits/);
  await f.manager.send(defaultHomeSequence(narrow, online), narrow);
  await f.manager.send(frames(narrow, rest), narrow);
  await f.manager.send(["J,1,0,88"], profile);
  await assert.rejects(f.manager.send(output, profile), /Jaw not aligned/);
  await f.manager.send(home, profile);
  await f.manager.send(output, profile);
  assert.deepEqual(f.writes.slice(-2), output);
  f.manager.close();
});

test("full frame checks accept normal jaw motion and detect missing positions even on a valid map", () => {
  const p = defaults();
  assert.match(frameInterlock(p, {}), /unknown/);
  for (let step = 0; step <= 1000; step++) {
    const pose = { ...rest, jaw_open: step / 1000 };
    assert.equal(frameInterlock(p, commandedAngles(frames(p, pose))), "");
  }
});

test("applying a draft routes motion to the saved board and channel only after HOME and a fresh ACK", async t => {
  const dir = await mkdtemp(join(tmpdir(), "hardware-calibration-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const f = instrumentSerial();
  let persisted: Profile | undefined;
  const profiles = new ProfileStore(join(dir, "hardware.json"), async (_file, value) => { persisted = value; });
  const previous = (await profiles.load()).profile;
  await f.manager.send(homeSequence(previous, rest, online), previous);
  f.writes.length = 0;
  const serial = { connected: true, send: (lines: string[]) => f.manager.send(lines),
    disconnect: async () => f.manager.close() };
  const draft = defaults(), motor = draft.servos[0];
  draft.addresses = [0x42, 0x43];
  Object.assign(motor, { board: 1, ch: 15, min: 92, mid: 108, max: 128 });
  assert.equal(profiles.requireConfirmed(), previous);
  // Direct single-channel jog can test any channel even before applying the draft.
  await f.manager.send(["J,1,15,109"], previous);
  assert.deepEqual(f.writes, ["J,1,15,109"]);
  f.writes.length = 0;
  f.setReport([0, 1]);
  await rememberHardwareProfile(profiles, serial, draft);
  assert.equal(persisted, draft);
  assert.equal(profiles.requireConfirmed(), draft);
  assert.deepEqual(f.writes, ["STOP", "ADDR,42,43"]);
  assert.deepEqual(f.statuses.at(-1), { boards: [false, true], bench: false });
  assert.equal(f.locked, true);
  await assert.rejects(f.manager.send(["J,1,15,109"], draft), /A0/);
  await assert.rejects(f.manager.send(["F,0:0=108"], draft), /unmapped/);
  f.manager.receive(status([1, 1], true));
  await assert.rejects(f.manager.send(["J,1,15,109"], draft), /locked/);
  await f.manager.send(homeSequence(draft, rest, online), draft);
  await f.manager.send(["J,1,15,109"], draft);
  assert.deepEqual(f.positions.at(-1), { "1:15": 109 });
  await assert.rejects(f.manager.send(["F,1:15=129"], draft), /exceeds/);
  f.writes.length = 0;
  const calibration = structuredClone(draft);
  calibration.servos[0].home = calibration.servos[0].min - 1;
  await assert.rejects(rememberHardwareProfile(profiles, serial, calibration), /Min < Home < Max/);
  assert.equal(profiles.requireConfirmed(), draft);
  Object.assign(calibration.servos[0], { home: 109, max: 115, mid: 109 });
  await rememberHardwareProfile(profiles, serial, calibration);
  assert.equal(profiles.requireConfirmed(), calibration);
  assert.deepEqual(f.writes, []);
  f.manager.close();
  const reconnected = instrumentSerial();
  await reconnected.manager.send(["ADDR,42,43"]);
  await assert.rejects(reconnected.manager.send(["J,1,15,110"], draft), /locked/);
});

test("a new address requires a locked Nano status and clears old bench mode", async () => {
  const f = instrumentSerial();
  for (const line of ["ADDR,07,41", "ADDR,40,40", "ADDR,40,78"])
    await assert.rejects(f.manager.send([line]), /Invalid serial command/);
  assert.deepEqual(f.writes, []);
  f.manager.receive(status([1, 0], true));
  await f.manager.setBench(true);
  f.setReport([1, 0]);
  await f.manager.send(["ADDR,42,43"]);
  assert.deepEqual(f.statuses.at(-1), { boards: [true, false], bench: false });

  const noConfirmation = new SerialManager(async () => {
    noConfirmation.receive(status([1, 1], false));
    noConfirmation.receive("OK:ADDR");
    noConfirmation.receive("ERR:FORMAT");
  }, () => {}, () => {});
  noConfirmation.receive(status([1, 1], true));
  await assert.rejects(noConfirmation.send(["ADDR,42,43"]), /ERR:FORMAT/);
});

test("failed routing or persistence keeps the previous profile and closes the stale session", async t => {
  const dir = await mkdtemp(join(tmpdir(), "hardware-calibration-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const failure of ["address", "save"]) {
    let writes = 0, disconnected = false;
    const store = new ProfileStore(join(dir, "hardware.json"), async () => { writes++; throw Error("disk"); });
    const previous = (await store.load()).profile;
    const draft = { ...previous, addresses: [0x42, 0x43] as Profile["addresses"] };
    const sends: string[] = [];
    const serial = { connected: true, async send(lines: string[]) {
      sends.push(...lines);
      if (failure === "address" && lines[0].startsWith("ADDR")) throw Error("serial");
    }, async disconnect() { disconnected = true; } };
    await assert.rejects(rememberHardwareProfile(store, serial, draft), failure === "save" ? /disk/ : /serial/);
    assert.equal(writes, Number(failure === "save"));
    assert.equal(store.requireConfirmed(), previous);
    assert.deepEqual(sends, ["STOP", "ADDR,42,43"]);
    assert.ok(disconnected);
  }
  const p = defaults(), reversed = defaults();
  reversed.servos[0].reverse = !reversed.servos[0].reverse;
  assert.ok(mappingChanged(p, reversed));
});

test("manual ping resolves each request from its own reply, even for unchanged boards", async () => {
  const changes: BoardStatus[] = [];
  const manager = new SerialManager(async () => {}, () => {}, () => {}, value => changes.push(value));
  manager.receive(status([1, 1], true));
  for (const [left, right] of [[1, 0], [1, 1], [1, 1]]) {
    const current = manager.ping();
    manager.receive(status([left, right], true));
    assert.deepEqual(await current, [Boolean(left), Boolean(right)]);
  }
  assert.equal(changes.length, 3);
  const pending = manager.ping();
  manager.close();
  await assert.rejects(pending, /disconnected/);
  await assert.rejects(manager.ping(), /disconnected/);
});

test("a missing PONG cannot re-use an earlier success", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const manager = new SerialManager(async () => {}, () => {}, () => {});
  manager.receive(status([1, 1], true));
  const pending = manager.ping();
  t.mock.timers.tick(1001);
  await assert.rejects(pending, /timed out/);
  manager.close();
});

test("hardware home sends exactly each stored default, even when reversed or off-centre, with both boards required", () => {
  const profile = defaults();
  for (const servo of profile.servos) servo.mid = servo.reverse ? servo.max - 2 : servo.min + 3;
  const lines = defaultHomeSequence(validProfile(profile), online);
  assert.equal(lines[0], "HOME,3");
  assert.equal(lines.at(-1), "RESUME");
  assert.deepEqual(commandedAngles(lines), Object.fromEntries(profile.servos.map(s => [endpoint(s), defaultAngle(s)])));
  assert.deepEqual(lines, homeSequence(profile, rest, online));
  assert.throws(() => defaultHomeSequence(profile, { boards: [true, false], bench: false }), /Board offline/);
  assert.throws(() => defaultHomeSequence(profile, { boards: [false, true], bench: false }), /Board offline/);
});
