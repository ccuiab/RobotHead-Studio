import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { SerialManager } from "../electron/serialManager";
import { audioCandidates } from "../electron/audioPaths";
import {
  defaults,
  angle,
  homeFrames,
  homeSequence,
  type BoardStatus,
  servoAngleClamped,
  validProfile,
} from "../shared/hardware";
import { rest } from "../shared/model";

test("all 21 factory channels have the specified closed/low, midpoint and open/high commands", () => {
  const expected: Record<string, number[]> = {
    lid_tl: [60,90,132], lid_bl: [120,90,56], lid_tr: [120,90,48], lid_br: [60,90,124],
    gaze_ud: [60,90,124], gaze_lr: [44,90,130],
    brow_l_head: [118,90,58], brow_r_head: [62,90,122],
    brow_l_tail: [56,90,113], brow_r_tail: [124,90,67],
    JL: [90,60,30], JR: [90,120,150],
    lip_ul: [110,90,51], lip_ur: [70,90,129], lip_ll: [57,90,108], lip_lr: [123,90,72],
    cheek_ul: [111,90,78], cheek_ur: [69,90,102], cheek_ll: [58,90,130], cheek_lr: [122,90,50],
    tongue_ud: [98,90,59],
  };
  const { servos } = defaults();
  assert.deepEqual(servos.map(s => s.id).sort(), Object.keys(expected).sort());
  for (const servo of servos) {
    assert.deepEqual([0, .5, 1].map(v => angle(servo, v)), expected[servo.id], servo.id);
    assert.equal(angle(servo, rest[servo.dof]), 90, servo.id + " rest");
  }
  assert.equal(angle(servos.find(s => s.id === "lid_tl")!, .4), 84);
});

test("legacy curve knots must be internal and both jaw servos must share a board", () => {
  for (const key of ["min", "max"] as const) {
    const p = defaults();
    p.servos[0][key] = p.servos[0].mid;
    assert.throws(() => validProfile(p), /legacy midpoint/);
  }
  const p = defaults();
  p.servos.find((s) => s.id === "JR")!.board = 0;
  assert.throws(() => validProfile(p), /JL and JR must use the same board/);
});

test("rest closes the jaw, and only explicit wide calibration exceeds applied limits", () => {
  const p = defaults();
  assert.match(homeFrames(p, rest)[1], /^H,1:0=90,1=90,/);
  const servo = p.servos.find((s) => s.id === "JL")!;
  assert.deepEqual(
    [-5, 80, 200].map((a) => servoAngleClamped(servo, a, false)),
    [30, 80, 90],
  );
  assert.deepEqual(
    [-5, 15, 200].map((a) => servoAngleClamped(servo, a, true)),
    [0, 15, 180],
  );
});

test("foreign path separators preserve the project audio subdirectory before basename fallback", () => {
  const dir = path.resolve("工程"),
    project = path.join(dir, "演出.json");
  for (const hint of ["音乐\\第一幕\\开场.wav", "音乐/第一幕/开场.wav"]) {
    assert.deepEqual(audioCandidates(project, hint), [
      path.join(dir, "音乐", "第一幕", "开场.wav"),
      path.join(dir, "开场.wav"),
    ]);
  }
});

const turn = () => new Promise<void>((ok) => setImmediate(ok));
async function serialFixture(stopped = false) {
  const writes: string[] = [],
    log: string[] = [],
    locks: boolean[] = [], boards: BoardStatus[] = [],
    commands: Record<string, number>[] = [];
  let drain!: () => void;
  let notifyWrite: (() => void) | undefined;
  const manager = new SerialManager(
    (data) => {
      writes.push(data.trimEnd());
      notifyWrite?.();
      return new Promise<void>((ok) => {
        drain = ok;
      });
    },
    (msg) => log.push(msg),
    (locked) => locks.push(locked),
    (status) => boards.push(status),
    (angles) => commands.push(angles),
  );
  manager.receive("PONG,B0:1,B1:1,STOP:1,PWM:500-2500");
  if (!stopped) {
    const started = manager.send(home);
    for (const ack of ["OK:HOME", "OK:H,B0", "OK:H,B1", "OK:READY"]) {
      manager.receive(ack);
      drain();
      await turn();
    }
    await started;
    writes.length = 0;
    log.length = 0;
    commands.length = 0;
  }
  return {
    manager,
    writes,
    nextWrite: () =>
      new Promise<void>((ok) => {
        notifyWrite = ok;
      }),
    log,
    locks,
    boards, commands,
    drain: async () => {
      for (const line of writes.at(-1)!.split("\n")) {
        if (/^[JF],/.test(line)) manager.receive("OK:" + line[0] + ",B" + line[2]);
      }
      drain();
      await turn();
    },
  };
}
test("busy writes send the latest complete pose and settle its callers only after drain", async () => {
  const f = await serialFixture();
  const first = f.manager.send(["F,0:0=10", "F,1:0=90"]);
  const middle = f.manager.send(["F,0:0=11", "F,1:0=91"]);
  const last = f.manager.send(["F,0:0=12", "F,1:0=92"]);
  let submitted = false;
  void last.then(() => {
    submitted = true;
  });
  assert.equal(f.writes.length, 1);
  await f.drain();
  assert.deepEqual(f.writes, ["F,0:0=10\nF,1:0=90", "F,0:0=12\nF,1:0=92"]);
  assert.equal(submitted, false);
  await f.drain();
  await Promise.all([first, middle, last]);
  assert.equal(submitted, true);
  assert.equal(
    f.log.some((l) => l.startsWith("→ F,")),
    false,
  );
});
test("jogs coalesce as complete linked pairs", async () => {
  const f = await serialFixture();
  const requests = [90, 89, 88, 87].map((a) =>
    f.manager.send(["J,1,0," + a, "J,1,1," + (180 - a)]),
  );
  const latest = f.nextWrite();
  await f.drain();
  await latest;
  await f.drain();
  await Promise.all(requests);
  assert.deepEqual(f.writes, ["J,1,0,90\nJ,1,1,90", "J,1,0,87\nJ,1,1,93"]);
  assert.equal(f.log.filter((l) => l.startsWith("→ J,")).length, 2);
  assert.deepEqual(f.commands, [{"1:0":90, "1:1":90}, {"1:0":87, "1:1":93}]);
});
test("STOP bypasses the jog cooldown without waiting for another drain", async () => {
  const f = await serialFixture();
  const jog = f.manager.send(["J,0,0,10"]);
  const dropped = assert.rejects(f.manager.send(["J,0,0,11"]), /Emergency stop/);
  await f.drain();
  await jog;
  const stop = f.manager.send(["STOP"]);
  assert.deepEqual(f.writes, ["J,0,0,10", "STOP"]);
  f.manager.receive("OK:STOP");
  await f.drain();
  await Promise.all([stop, dropped]);
});
test("STOP supersedes all pending jobs and an older PONG cannot unlock motion", async () => {
  const f = await serialFixture();
  const cancelled = Promise.all(
    [["F,0:0=10"], ["J,0,0,11"], ["PING"], ["F,0:0=12"], ["J,0,0,13"]].map(
      (lines) => assert.rejects(f.manager.send(lines), /Emergency stop/),
    ),
  );
  const stop = f.manager.send(["STOP"]);
  f.manager.receive("PONG,B0:1,B1:1,STOP:0,PWM:500-2500");
  await assert.rejects(f.manager.send(["F,0:0=14"]), /locked/);
  await f.drain();
  assert.deepEqual(f.writes, ["F,0:0=10", "STOP"]);
  f.manager.receive("OK:STOP");
  await f.drain();
  await Promise.all([stop, cancelled]);
  await assert.rejects(f.manager.send(["J,0,0,10"]), /locked/);
});
const home = ["HOME,3", ...homeFrames(defaults(), rest), "RESUME"];
test("reconnect honors STOP; failed homing never resumes; retry waits for every board and READY", async () => {
  const f = await serialFixture(true);
  await assert.rejects(f.manager.send(["J,0,0,77"]), /locked/);
  const failed = assert.rejects(f.manager.send(home), /ERR:I2C,B1/);
  for (const reply of ["OK:HOME", "OK:H,B0", "ERR:I2C,B1"]) {
    f.manager.receive(reply);
    await f.drain();
  }
  await failed;
  assert.deepEqual(f.writes, home.slice(0, -1));
  await assert.rejects(f.manager.send(["F,0:0=20"]), /A0/);
  await assert.rejects(f.manager.send(home), /A0/);
  f.manager.receive("PONG,B0:1,B1:1,STOP:1,PWM:500-2500");
  const recovery = f.manager.send(home);
  for (const reply of ["OK:HOME", "OK:H,B0", "OK:H,B1"]) {
    f.manager.receive(reply);
    await f.drain();
  }
  assert.deepEqual(f.writes.slice(-4), home);
  await f.drain();
  await assert.rejects(f.manager.send(["J,0,0,77"]), /locked/);
  f.manager.receive("OK:READY");
  await recovery;
  assert.equal(f.locks.at(-1), false);
  const jog = f.manager.send(["J,0,0,77"]);
  await f.drain();
  await jog;
});
test("STOP interrupts a home ACK wait and stale replies never release it", async () => {
  const f = await serialFixture();
  const interrupted = assert.rejects(f.manager.send(home), /Emergency stop/);
  f.manager.receive("OK:HOME");
  await f.drain();
  await f.drain();
  const stop = f.manager.send(["STOP"]);
  await turn();
  assert.deepEqual(f.writes, ["HOME,3", home[1], "STOP"]);
  f.manager.receive("OK:H,B0");
  f.manager.receive("OK:READY");
  f.manager.receive("OK:STOP");
  await f.drain();
  await Promise.all([interrupted, stop]);
  assert.equal(f.locks.at(-1), true);
});
test("closing a session rejects pending writes and isolates late replies", async () => {
  const f = await serialFixture();
  const pending = [["PING"], ["F,0:0=17"]].map((lines) =>
    assert.rejects(f.manager.send(lines), /disconnected/),
  );
  f.manager.close();
  await Promise.all(pending);
  const count = f.log.length;
  f.manager.receive("PONG,B0:1,B1:1,STOP:0,PWM:500-2500");
  assert.equal(f.log.length, count);
  await assert.rejects(f.manager.send(["PING"]), /disconnected/);
  await f.drain();
});

test("legacy, incorrect or malformed PWM handshakes fail immediately and stay locked", async () => {
  for (const reply of ["PONG", "PONG,B0:1,B1:1,STOP:0", "PONG,B0:1,B1:1,STOP:0,PWM:1000-2000",
    "PONG,B0:1,B1:2,STOP:0,PWM:500-2500"]) {
    const f = await serialFixture(true);
    const ping = assert.rejects(f.manager.send(["PING"]), /Export and flash the latest 500–2500 µs/);
    f.manager.receive(reply);
    await f.drain();
    await ping;
    assert.equal(f.manager.identified, false);
    await assert.rejects(f.manager.send(home), /firmware/);
    await assert.rejects(f.manager.send(["J,0,0,90"]), /firmware/);
    assert.deepEqual(f.writes, ["PING"]);
  }
});

test("a ready PONG on a new connection or after STOP cannot substitute for local homing", async () => {
  const f = await serialFixture(true);
  f.manager.receive("PONG,B0:1,B1:1,STOP:0,PWM:500-2500");
  await assert.rejects(f.manager.send(["F,0:0=90"]), /locked/);
  assert.deepEqual(f.writes, []);
});

test("an offline board blocks full-head motion and opt-in bench sessions authorize only one board", async () => {
  for (const b of [0, 1]) {
    const f = await serialFixture(true);
    f.manager.receive("PONG,B0:" + Number(b === 0) + ",B1:" + Number(b === 1) + ",STOP:1,PWM:500-2500");
    const status = f.boards.at(-1)!;
    assert.equal(status.bench, false);
    for (const lines of [home, ["J," + b + ",0,90"], ["F," + b + ":0=90"]])
      await assert.rejects(f.manager.send(lines), /Turn off servo V\+.*A0.*0x41/);
    assert.deepEqual(f.writes, []);
    const opted = f.manager.setBench(true);
    f.manager.receive("OK:STOP");
    await f.drain();
    await opted;
    const bench = f.boards.at(-1)!;
    const seq = homeSequence(defaults(), rest, bench);
    assert.equal(seq[0], "HOME," + (1 << b));
    await assert.rejects(f.manager.send([seq[0], seq[1], seq[1], "RESUME"]), /mask/);
    const homing = f.manager.send(seq);
    for (const ack of ["OK:HOME", "OK:H,B" + b, "OK:READY"]) {
      f.manager.receive(ack);
      await f.drain();
    }
    await homing;
    await assert.rejects(f.manager.send(["J," + (1 - b) + ",0,90"]), /A0/);
    assert.ok(Object.keys(f.commands[0]).every(key => key.startsWith(b + ":")));
    f.manager.receive("PONG,B0:1,B1:1,STOP:0,PWM:500-2500");
    assert.deepEqual(f.boards.at(-1), {boards:[true, true], bench:false});
    await assert.rejects(f.manager.send(["J," + b + ",0,90"]), /locked/);
  }
});

test("out-of-range or duplicate physical endpoints cannot be reported as successful sends", async () => {
  const f = await serialFixture();
  for (const lines of [["F,0:0=181"], ["J,1,16,20"], ["F,0:0=5,00=8"]])
    await assert.rejects(f.manager.send(lines), /Invalid serial command/);
  assert.deepEqual(f.commands, []);
  assert.deepEqual(f.writes, []);
});

test("a second-board NACK withholds both endpoint updates and locks subsequent motion", async () => {
  const f = await serialFixture();
  const sending = assert.rejects(f.manager.send(["F,0:3=91", "F,1:3=88"]), /ERR:I2C,B1/);
  f.manager.receive("OK:F,B0");
  assert.deepEqual(f.commands, []);
  f.manager.receive("ERR:I2C,B1");
  await f.drain();
  await sending;
  assert.deepEqual(f.commands, []);
  assert.deepEqual(f.boards.at(-1), {boards:[true, false], bench:false});
  assert.equal(f.locks.at(-1), true);
});

test("transport errors clear the commanded position and closing clears a single-board session", async () => {
  let angles: Record<string,number> = {}, fail = false;
  const statuses: BoardStatus[] = [];
  const manager = new SerialManager(async payload => {
    if (fail) throw Error("write failed");
    for (const line of payload.trim().split("\n")) {
      if (line === "STOP") manager.receive("OK:STOP");
      else if (line.startsWith("HOME")) manager.receive("OK:HOME");
      else if (line.startsWith("H,")) manager.receive("OK:H,B1");
      else if (line === "RESUME") manager.receive("OK:READY");
    }
  }, () => {}, locked => { if (locked) angles = {}; },
  status => statuses.push(status), completed => Object.assign(angles, completed));
  manager.receive("PONG,B0:0,B1:1,STOP:1,PWM:500-2500");
  await manager.setBench(true);
  await manager.send(homeSequence(defaults(), rest, statuses.at(-1)!));
  assert.equal(angles["1:0"], 90);
  fail = true;
  await assert.rejects(manager.send(["J,1,0,81"]), /write failed/);
  assert.deepEqual(angles, {});
  await assert.rejects(manager.send(["J,1,0,81"]), /locked/);
  manager.close();
  assert.deepEqual(statuses.at(-1), {boards:[false,false], bench:false});
});
