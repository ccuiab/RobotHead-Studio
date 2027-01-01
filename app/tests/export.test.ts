import { test } from "node:test";
import assert from "node:assert/strict";
import { firmware } from "../scripts/firmware";
import { demonstration } from "../core/demonstration";
import { angle, commandedAngles, defaults, endpoint, frames, type Profile, type Servo } from "../core/hardware";
import { blinkClip, dofs, newProject, preset, rest, type Project } from "../core/model";
import { compileTimeline, evaluateTimeline } from "../core/motion";
import { insertClip, moveOrResizeInstance } from "../core/timeline";
import { validateProject } from "../core/project";
import {
  defaultArduinoOptions as options,
  encodeArduinoTimeline,
  estimateArduinoExport,
  generateRealtimeArduino,
  generateStandaloneArduino,
} from "../core/arduinoExport";

const date = "2026-12-10T12:00:00Z";
const profile = defaults();
test("both sketches inline exactly one common driver with no local includes", () => {
  for (const source of Object.values(firmware)) {
    assert.doesNotMatch(source, /#include "/);
    assert.equal(source.match(/bool setAngle\(/g)?.length, 1);
  }
});

function readGroups(bytes: number[]) {
  const groups = [];
  const interval = bytes[0];
  let time = 0;
  for (let i = 1; i < bytes.length;) {
    const header = bytes[i++];
    const width = header >> 5;
    assert.ok(width <= 2);
    const dt = width === 0 ? interval : width === 1 ? bytes[i++] : bytes[i++] | bytes[i++] << 8;
    assert.ok(dt >= 0 && dt <= 60000);
    time += dt;
    const pairs = new Map<number, number>();
    for (let n = 0; n < (header & 31); n++) {
      const run = bytes[i++];
      for (let f = 0; f <= run >> 5; f++) {
        const ch = (run & 31) + f;
        const a = bytes[i++];
        assert.ok(ch < 32 && a >= 0 && a <= 180 && !pairs.has(ch));
        pairs.set(ch, a);
      }
    }
    assert.ok(pairs.size <= 21);
    groups.push({ time, pairs });
  }
  return groups;
}

function withJaw(start: number, duration: number): Project {
  const clip = preset("Jaw", { jaw_open: 1 }, duration);
  return insertClip({ ...newProject(), clips: [clip] }, clip, start);
}

// Sweep every logical channel through both ends and back to its own natural pose.
// The physical jaw pair shares a logical channel but has opposite directions.
function checkCalibratedSweep(hardware: Profile, expected: (servo: Servo, value: number) => number) {
  const all = (value: number) => Object.fromEntries(dofs.map(d => [d, value]));
  const clip = preset("Sweep", all(0), 1200);
  clip.steps = [all(0), all(1), rest].map((values, i) => ({
    ...clip.steps[0], values, offsetMs: 400 * i, durationMs: 400,
  }));
  const placed = insertClip({ ...newProject(), follow: false, clips: [clip] }, clip, 0);
  const show = validateProject(JSON.parse(JSON.stringify(placed)));
  const poseAt = compileTimeline(show, hardware);
  const encoded = encodeArduinoTimeline(show, hardware, 50);
  const { restPose, events } = encoded;
  const groups = readGroups(events);
  const decoded = new Map<number, number>();
  for (let i = 0; i < restPose.length; i += 2) decoded.set(restPose[i], restPose[i + 1]);
  assert.equal(decoded.size, 21);
  let next = 0;
  for (let t = 0; t <= 1200; t += 50) {
    while (groups[next]?.time <= t)
      for (const [channel, target] of groups[next++].pairs) decoded.set(channel, target);
    const pose = poseAt(t);
    const live = commandedAngles(frames(hardware, pose));
    for (const s of hardware.servos) {
      const value = t === 0 || t === 1200 ? rest[s.dof] : pose[s.dof];
      if (t === 400 || t === 600 || t === 800) assert.equal(value, (t - 400) / 400);
      const target = expected(s, value);
      assert.equal(live[endpoint(s)], target, `live ${s.id} at ${t}`);
      assert.equal(decoded.get(s.board * 16 + s.ch), target, `Nano ${s.id} at ${t}`);
    }
  }
  assert.equal(next, groups.length);
  for (const source of [generateStandaloneArduino(firmware, hardware, date, options, encoded),
    generateRealtimeArduino(firmware, hardware, date)]) {
    for (const s of hardware.servos)
      assert.ok(source.includes(`(${s.id})  ${s.min} / ${expected(s, rest[s.dof])} / ${s.max}°`));
  }
}

test("legacy asymmetric knots survive export without replacing the natural lid or jaw command", () => {
  for (const invert of [false, true]) {
    const hardware = defaults();
    hardware.servos.forEach((s, i) => {
      s.min = 30 + i;
      s.mid = 70 + i;
      s.max = 150 + i;
      if (invert) s.reverse = !s.reverse;
    });
    checkCalibratedSweep(hardware, (s, value) => {
      const x = s.reverse ? 1 - value : value;
      return Math.round(x <= .5 ? s.min + 80 * x : s.mid + 160 * (x - .5));
    });
  }
});

test("all 21 recalibrated outputs follow physical endpoints and natural anchors in either direction", () => {
  for (const invert of [false, true]) {
    const hardware = defaults();
    hardware.servos.forEach((s, i) => {
      if (invert) s.reverse = !s.reverse;
      const natural = s.reverse ? 1 - rest[s.dof] : rest[s.dof];
      s.min = 30 + i;
      s.max = 150 + i;
      s.mid = 100 + i;
      s.home = natural === 0 ? s.min : natural === 1 ? s.max : 74 + i;
    });
    checkCalibratedSweep(hardware, (s, value) => {
      const x = s.reverse ? 1 - value : value;
      // End-rest mechanisms use the full span. Interior-rest mechanisms
      // split at the calibrated neutral, 44 degrees above the lower stop.
      if (rest[s.dof] !== .5) return Math.round(s.min + 120 * x);
      return Math.round(s.min + (x <= .5 ? 88 * x : 44 + 152 * (x - .5)));
    });
  }
});

test("one-degree lid closure exports Home and the closed stop while ambiguous gaze anchors block both sketches", () => {
  const hardware = defaults();
  const lid = hardware.servos.find(s => s.dof === "lid_tl")!;
  Object.assign(lid, { min: 81, max: 83, home: 82, reverse: false });
  const clip = preset("Close lids", { lid_tl: 0 }, 100);
  const show = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  const timeline = encodeArduinoTimeline(show, hardware, 50);
  const { restPose, events } = timeline;
  assert.equal(restPose[hardware.servos.indexOf(lid) * 2 + 1], 82);
  assert.equal(readGroups(events).at(-1)!.pairs.get(lid.ch), 81);
  const gaze = hardware.servos.find(s => s.dof === "gaze_ud")!;
  Object.assign(gaze, { min: 81, max: 82, home: 81 });
  assert.throws(() => generateStandaloneArduino(firmware, hardware, date, options, timeline), /gaze_ud/);
  assert.throws(() => generateRealtimeArduino(firmware, hardware, date), /gaze_ud/);
});

function gazeLoop() {
  const clip = preset("Loop", { gaze_lr: .5, gaze_ud: .5, jaw_open: .25 }, 800);
  clip.steps[0].gazePath = [
    { x: .5, y: .5 }, { x: .75, y: .5 }, { x: .75, y: .75 },
    { x: .5, y: .75 }, { x: .5, y: .5 },
  ];
  return clip;
}

test("closed gaze preserves off-grid corners and scaled samples even when both endpoints are neutral", () => {
  const clip = gazeLoop();
  const hardware = defaults();
  hardware.addresses = [0x42, 0x45];
  const horizontal = hardware.servos.find(s => s.dof === "gaze_lr")!;
  const vertical = hardware.servos.find(s => s.dof === "gaze_ud")!;
  Object.assign(horizontal, { board: 1, ch: 15, min: 40, mid: 88, max: 125, reverse: true });
  Object.assign(vertical, { board: 1, ch: 14, min: 62, mid: 85, max: 130 });
  for (const duration of [80, 800, 1200]) {
    const placed = insertClip({ ...newProject(), clips: [clip], follow: true }, clip, 13, duration);
    const show = validateProject(JSON.parse(JSON.stringify(placed)));
    const poseAt = compileTimeline(show);
    const corners = [1, 2, 3, 4].map(i => 13 + duration * i / 4);
    assert.equal(poseAt(corners[0]).gaze_lr, .75);
    assert.equal(poseAt(corners[1]).gaze_ud, .75);
    for (const interval of [40, 50, 80, 100] as const) {
      const { events, restPose, estimate } = encodeArduinoTimeline(show, hardware, interval);
      const groups = readGroups(events);
      const samples = new Set(corners);
      for (let t = 0; t < duration + 13; t += interval) samples.add(t);
      const angles = new Map<number, number>();
      for (let i = 0; i < restPose.length; i += 2) angles.set(restPose[i], restPose[i + 1]);
      let next = 0;
      for (const t of [...samples].sort((a, b) => a - b)) {
        while (groups[next]?.time <= t)
          for (const [ch, value] of groups[next++].pairs) angles.set(ch, value);
        const expected = poseAt(t);
        for (const s of hardware.servos)
          assert.equal(angles.get(s.board * 16 + s.ch), angle(s, expected[s.dof]),
            `${duration} ms / ${interval} ms at ${t}: ${s.id}`);
      }
      assert.equal(groups.at(-1)!.time, duration + 13);
      assert.ok(estimate.fitsNano);
      assert.ok(groups.length <= samples.size);
      assert.equal(estimate.progmemBytes, events.length + restPose.length + 6);
    }
  }
});

test("gaze entry and fractional reversal are sampled before rounding to Nano milliseconds", () => {
  const clip = preset("Return", { gaze_lr: .75, gaze_ud: .5 }, 400);
  clip.steps[0].gazePath = [{ x: .75, y: .5 }, { x: .75, y: .75 }, { x: .75, y: .5 }];
  const show = insertClip({ ...newProject(), clips: [clip], follow: false }, clip, 7, 241);
  const groups = readGroups(encodeArduinoTimeline(show, profile, 100).events);
  const horizontal = profile.servos.find(s => s.dof === "gaze_lr")!;
  const vertical = profile.servos.find(s => s.dof === "gaze_ud")!;
  assert.equal(groups.find(g => g.time === 87)?.pairs.get(horizontal.ch), angle(horizontal, .75));
  assert.equal(groups.find(g => g.time === 168)?.pairs.get(vertical.ch), angle(vertical, .75));
  assert.equal(groups.at(-1)!.time, 248);
  assert.equal(groups.at(-1)!.pairs.get(vertical.ch), angle(vertical, .5));
});

test("a gaze corner at 100.33 ms preserves the jaw sample at 100 ms", () => {
  const gaze = preset("Corner", { gaze_lr: .5, gaze_ud: .75 }, 301);
  gaze.steps[0].gazePath = [{ x: .75, y: .5 }, { x: .75, y: .75 }, { x: .5, y: .75 }];
  const jaw = preset("Jaw", { jaw_open: 1 }, 132);
  const base = { ...newProject(), clips: [gaze, jaw] };
  const project = insertClip(insertClip(base, gaze, 0), jaw, 0);
  const groups = readGroups(encodeArduinoTimeline(project, profile, 50).events);
  const motor = profile.servos.find(s => s.id === "JL")!;
  const channel = motor.board * 16 + motor.ch;
  assert.equal(groups.find(g => g.time === 100)?.pairs.get(channel), angle(motor, 100 / 132));
  assert.equal(groups.find(g => g.time === 101)?.pairs.get(channel), angle(motor, 301 / 3 / 132));
});

test("64-point circles coalesce same-millisecond turns and count oversized shows beyond the retained bytes", () => {
  const clip = preset("Circle", { gaze_lr: .5, gaze_ud: .5 }, 1260);
  const center = { x: .5, y: .5 };
  clip.steps[0].gazePath = Array.from({ length: 64 }, (_, i) => {
    if (!i || i === 63) return center;
    const phase = i * 2 * Math.PI / 63;
    return { x: .5 + .25 * Math.sin(phase), y: .75 - .25 * Math.cos(phase) };
  });
  const base = { ...newProject(), clips: [clip], follow: false };
  for (const duration of [23, 1260]) {
    const show = insertClip(base, clip, 0, duration);
    const { events } = encodeArduinoTimeline(show, profile, 100);
    const groups = readGroups(events);
    assert.ok(groups.length <= Math.min(duration + 1, 64 + Math.ceil(duration / 100)));
    assert.equal(new Set(groups.map(g => g.time)).size, groups.length);
    assert.equal(groups.at(-1)!.time, duration);
    for (const s of profile.servos.filter(s => s.dof.startsWith("gaze_"))) {
      const values = groups.flatMap(g => g.pairs.has(s.ch) ? [g.pairs.get(s.ch)!] : []);
      assert.ok(Math.max(...values) - Math.min(...values) > 5);
      assert.equal(values.at(-1), angle(s, .5));
    }
  }
  let show = base;
  for (let i = 0; i < 180; i++) show = insertClip(show, clip, i * clip.durationMs);
  const encoded = encodeArduinoTimeline(show, profile, 100);
  assert.ok(encoded.estimate.progmemBytes > encoded.estimate.maxFlashBytes);
  assert.ok(encoded.events.length <= encoded.estimate.maxFlashBytes);
  assert.throws(() => generateStandaloneArduino(firmware, profile, date, { ...options, sampleMs: 100 }, encoded), /Not enough Nano flash/);
});

test("reusing Studio motion keeps all Nano samples and the soundtrack tail identical", () => {
  const project = { ...demonstration(), follow: true };
  const motion = compileTimeline(project, profile);
  const end = Math.max(...project.items.map(i => i.startMs + i.durationMs)) + 317;
  for (const interval of [40, 50, 80, 100] as const) {
    assert.deepEqual(encodeArduinoTimeline(motion, profile, interval, end),
      encodeArduinoTimeline(project, profile, interval, end));
  }
});

test("sampled demonstration decodes to Studio physical poses at every sample and at the off-grid end", () => {
  const demo = demonstration();
  const last = demo.items.at(-1)!;
  const project = moveOrResizeInstance({ ...demo, follow: true }, last.id, {
    durationMs: last.durationMs + 17,
  })!;
  const byteCounts = new Set<number>();
  for (const sampleMs of [40, 50, 80, 100] as const) {
    const timeline = encodeArduinoTimeline(project, profile, sampleMs);
    const { events, restPose, estimate } = timeline;
    const groups = readGroups(events);
    assert.equal(groups.at(-1)!.time, estimate.totalMs);
    assert.equal(groups.length, estimate.eventGroupCount);
    const pose = new Map<number, number>();
    for (let i = 0; i < restPose.length; i += 2)
      pose.set(restPose[i], restPose[i + 1]);
    assert.equal(pose.size, 21);
    let idx = 0;
    for (let t = 0; ; t = Math.min(estimate.totalMs, t + sampleMs)) {
      const expected = evaluateTimeline(project, t);
      while (groups[idx] && groups[idx].time <= t) {
        for (const [ch, a] of groups[idx++].pairs) {
          assert.notEqual(pose.get(ch), a);
          pose.set(ch, a);
        }
      }
      for (const s of profile.servos)
        assert.equal(
          pose.get((s.board << 4) | s.ch),
          angle(s, expected[s.dof]),
        );
      if (t === estimate.totalMs) break;
    }
    byteCounts.add(estimate.progmemBytes);
    assert.equal(groups.reduce((sum, group) => sum + group.pairs.size, 0), estimate.channelWriteCount);
    assert.equal(estimate.progmemBytes, events.length + restPose.length + 6);
    assert.ok(estimate.fitsNano);
    const source = generateStandaloneArduino(firmware, profile, date, { ...options, sampleMs }, timeline);
    for (const [name, bytes] of [
      ["EVENTS", events],
      ["REST_POSE", restPose],
    ] as const) {
      const array = source.match(
        new RegExp(name + "\\[\\] PROGMEM = \\{([^}]+)\\}"),
      );
      assert.deepEqual(array![1].split(",").map(Number), bytes);
    }
    for (const s of profile.servos) assert.ok(source.includes(`(${s.id})`));
    assert.ok(source.includes(date));
  }
  assert.equal(byteCounts.size, 4);
});

test("every Nano sample interval preserves the off-grid 220 ms blink and wink", () => {
  const p = newProject();
  for (const wink of [false, true]) {
    const blink = blinkClip(wink);
    const show = insertClip({ ...p, clips: [blink] }, blink, 37);
    for (const interval of [40, 50, 80, 100] as const) {
      const { events, estimate } = encodeArduinoTimeline(show, profile, interval);
      assert.equal(estimate.totalMs, 257);
      const samples = readGroups(events);
      for (const lid of profile.servos.filter(s => s.id.startsWith("lid_"))) {
        const moves = !wink || ["lid_tl", "lid_bl"].includes(lid.id);
        const at = (ms: number) => samples.filter(g => g.time <= ms && g.pairs.has(lid.ch))
          .at(-1)?.pairs.get(lid.ch) ?? angle(lid, rest[lid.dof]);
        assert.equal(at(117), angle(lid, moves ? 0 : rest[lid.dof]), `${blink.name} / ${interval} ms`);
        assert.equal(at(177), at(117));
        assert.equal(at(257), angle(lid, rest[lid.dof]));
      }
    }
  }
});

test("empty timeline emits calibrated rest and a valid zero-time terminal group", () => {
  const project = newProject();
  const compiled = encodeArduinoTimeline(project, profile, 50);
  assert.deepEqual(compiled.events, [50, 32, 0]);
  assert.equal(compiled.estimate.channelWriteCount, 0);
  assert.ok(compiled.estimate.warnings.some((w) => w.includes("Empty timeline")));
  assert.match(
    generateStandaloneArduino(firmware, profile, date, { ...options, loop: true }, compiled),
    /LOOP_SHOW PROGMEM = 0;/,
  );
});

test("70 s idle, mirrored jaw at remapped channels, off-grid end and persistent calibrated jaw angles", () => {
  const custom = defaults();
  const left = custom.servos.find((s) => s.id === "JL")!;
  left.ch = 14;
  left.min = 46;
  const project = withJaw(70000, 75);
  const { events } = encodeArduinoTimeline(project, custom, 50);
  const groups = readGroups(events);
  assert.deepEqual(
    groups.map((g) => g.time),
    [60000, 70050, 70075],
  );
  assert.deepEqual([...groups[0].pairs], []);
  assert.deepEqual(
    [...groups[1].pairs],
    [
      [30, 55],
      [17, 130],
    ],
  );
  assert.deepEqual(
    [...groups[2].pairs],
    [
      [30, 46],
      [17, 150],
    ],
  );
});

test("unchanging final pose preserves silent tail and subdivides long waits", () => {
  const clip = preset("Still", { jaw_open: rest.jaw_open }, 130001);
  const project = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  const { events } = encodeArduinoTimeline(project, profile, 100);
  assert.deepEqual(
    readGroups(events).map((g) => g.time),
    [60000, 120000, 130001],
  );
});

test("stationary time inside a clip encodes the same as a soundtrack tail", () => {
  const end = 86_400_000;
  const clip = preset("Long hold", { jaw_open: 1 }, end);
  clip.steps[0].durationMs = 80;
  const show = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  const held = encodeArduinoTimeline(show, profile, 40);
  assert.deepEqual(held, encodeArduinoTimeline(withJaw(0, 80), profile, 40, end));
});

test("a decoded soundtrack preserves the full loop period after the last movement", () => {
  const project = withJaw(0, 100);
  const { events, estimate } = encodeArduinoTimeline(
    project,
    profile,
    50,
    70500.5,
  );
  assert.equal(estimate.totalMs, 70501);
  assert.deepEqual(
    readGroups(events).map((g) => g.time),
    [50, 100, 60100, 70501],
  );
});

test("long idle estimates stay bounded and reject an unrepresentable total", () => {
  const duration = 1_000_000_000_000_000;
  const encoded = encodeArduinoTimeline(newProject(), profile, 50, duration);
  assert.equal(encoded.estimate.eventGroupCount, Math.ceil(duration / 60000));
  assert.equal(encoded.estimate.progmemBytes, 49 + 3 * encoded.estimate.eventGroupCount);
  assert.equal(encoded.estimate.fitsNano, false);
  assert.ok(encoded.events.length <= encoded.estimate.maxFlashBytes);
  assert.throws(() => encodeArduinoTimeline(newProject(), profile, 50, Number.MAX_VALUE), /Show duration/);
});

test("startup options select auto delay or debounced D2 with serial control in either mode", () => {
  const project = withJaw(0, 1000);
  const timeline = encodeArduinoTimeline(project, profile, options.sampleMs);
  const auto = generateStandaloneArduino(firmware, profile, date, options, timeline);
  assert.match(auto, /START_DELAY_MS PROGMEM = 1000UL/);
  assert.match(auto, /AUTO_START PROGMEM = 1/);
  const trigger = generateStandaloneArduino(firmware, profile, date, {
    ...options, startMode: "trigger", loop: true, includeSerialControl: false,
  }, timeline);
  assert.match(trigger, /AUTO_START PROGMEM = 0/);
  assert.match(trigger, /LOOP_SHOW PROGMEM = 1/);
  assert.match(trigger, /pinMode\(2, INPUT_PULLUP\)/);
  for (const src of [auto, trigger]) {
    for (const command of ["GO", "PAUSE", "STOP", "HOME", "STATUS"])
      assert.ok(src.includes('"' + command + '"'));
    assert.match(src, /Wire.setWireTimeout\(3000, true\)/);
    assert.match(src, /pgm_read_word\(next\)/);
  }
  assert.throws(
    () =>
      generateStandaloneArduino(firmware, profile, date, { ...options, startDelayMs: NaN }, timeline),
    /delay/,
  );
});

test("oversized timeline has an exact byte count and blocks Nano export", () => {
  const clip = preset("Sweep", Object.fromEntries(dofs.map(d => [d, 1 - rest[d]])), 1200);
  const reset = preset("Home", { ...rest }, 800);
  const project = { ...newProject(), clips: [clip, reset] };
  const first = insertClip(insertClip(project, clip, 0), reset, clip.durationMs);
  const firstRun = encodeArduinoTimeline(first, profile, 40);
  let show = first;
  for (let i = 1; i < 160; i++) {
    const start = i * (clip.durationMs + reset.durationMs);
    show = insertClip(
      insertClip(show, clip, start),
      reset,
      start + clip.durationMs,
    );
  }
  const estimate = estimateArduinoExport(show, profile, {
    ...options,
    sampleMs: 40,
  });
  assert.ok(estimate.estimatedFlashBytes > estimate.maxFlashBytes);
  assert.equal(estimate.maxFlashBytes, 30720);
  assert.equal(estimate.fitsNano, false);
  // Both actions fit the sample grid and reset returns to the same physical pose.
  const repeatedBytes = firstRun.events.length - 1;
  assert.equal(estimate.progmemBytes, firstRun.estimate.progmemBytes + 159 * repeatedBytes);
  assert.ok(estimate.progmemBytes < 48 + 3 * estimate.eventGroupCount + 2 * estimate.channelWriteCount);
  assert.match(estimate.warnings.join(" "), /Increase the sample interval or shorten/);
  assert.throws(
    () =>
      generateStandaloneArduino(firmware, profile, date, { ...options, sampleMs: 40 },
        encodeArduinoTimeline(show, profile, 40)),
    /Not enough Nano flash/,
  );
});

test("realtime sketch retains the Studio protocol and bakes both addresses", () => {
  const custom = defaults();
  custom.addresses = [0x42, 0x45];
  const source = generateRealtimeArduino(firmware, custom, date);
  assert.match(source, /address\[2\] = \{0x42, 0x45\}/);
  assert.match(source, /PWM:500-2500,CAL:2/);
  assert.match(source, /OK:CALBEGIN,/);
  assert.match(source, /OK:CAL,/);
  assert.ok(source.endsWith(firmware.live.replace("{0x40, 0x41}", "{0x42, 0x45}")));
  assert.doesNotMatch(source, /^#error/m);
  assert.equal(source.match(/^ \* B[01] CH\d\d /gm)?.length, 21);
});

test("a 60.5 ms peak is evaluated before rounding the event timestamp", () => {
  const c = preset("peak", { gaze_lr: 1 }, 200);
  c.steps[0].durationMs = 100;
  c.steps.push({ ...c.steps[0], offsetMs:100, durationMs:1, easing:"linear", values:{gaze_lr:0} });
  const p = insertClip({ ...newProject(), clips:[c] }, c, 0, 121);
  const custom = defaults();
  const s = custom.servos.find(s => s.id === "gaze_lr")!;
  s.max = 115;
  const at = readGroups(encodeArduinoTimeline(p, custom, 50).events);
  assert.equal(evaluateTimeline(p, 60.5).gaze_lr, 1);
  assert.ok(evaluateTimeline(p, 61).gaze_lr < .2);
  assert.equal(at.find(g => g.time === 61)?.pairs.get(s.ch), 44);
  // A subsequent exact boundary at 61.105 ms quantizes into the same slot.
  // Moving that return out of the slot preserves the earlier peak.
  c.steps[1].durationMs = 5;
  const spread = readGroups(encodeArduinoTimeline(p, custom, 50).events);
  assert.equal(spread.find(g => g.time === 61)?.pairs.get(s.ch), 115);
  assert.equal(spread.find(g => g.time === 64)?.pairs.get(s.ch), 44);
  assert.equal(new Set(at.map(g => g.time)).size, at.length);
});

test("every Arduino interval samples the full linear ramp and its off-grid end, including for legacy projects", () => {
  const custom = defaults();
  custom.servos.find(s => s.id === "gaze_lr")!.max = 150;
  const clip = preset("Look and open jaw", { gaze_lr: 1, jaw_open: 1 }, 320);
  const p = insertClip({ ...newProject(), clips: [clip] }, clip, 13);
  const legacy = structuredClone(p);
  legacy.clips[0].steps[0].easing = "step";
  legacy.items[0].easingOverride = "easeIn";
  for (const interval of [40, 50, 80, 100] as const) {
    const encoded = encodeArduinoTimeline(p, custom, interval);
    assert.deepEqual(encodeArduinoTimeline(validateProject(legacy), custom, interval), encoded);
    const groups = readGroups(encoded.events);
    const times = [];
    for (let t = interval; t < 333; t += interval) times.push(t);
    times.push(333);
    assert.deepEqual(groups.map(g => g.time), times);
    for (const { time, pairs } of groups) {
      const phase = (time - 13) / 320;
      assert.equal(pairs.get(5), Math.round(90 + 60 * phase));
      assert.equal(pairs.get(16), Math.round(90 - 60 * phase));
      assert.equal(pairs.get(17), Math.round(90 + 60 * phase));
    }
    assert.equal(encoded.estimate.progmemBytes, 49 + times.length * 6 + 1);
  }
});

test("an off-grid linear reversal preserves the partial peak of the interrupted motion", () => {
  const clip = preset("Return", { gaze_lr: 1 }, 300);
  clip.steps[0].durationMs = 60;
  clip.steps.push({
    offsetMs: 30, durationMs: 30, mode: "target", easing: "linear", values: { gaze_lr: .5 },
  });
  const p = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  const groups = readGroups(encodeArduinoTimeline(p, profile, 100).events);
  assert.deepEqual(groups.map(g => [g.time, g.pairs.get(5)]), [[30, 110], [60, 90], [300, undefined]]);
});

test("both exported sketch headers include power isolation, A0 checks and per-servo natural commands", () => {
  const p = withJaw(0, 500);
  p.name = "中文工程 */\n#error injected";
  p.clips[0].name = "自定义动作";
  p.audioPath = "原文件/音乐.ogg";
  const original = structuredClone(p);
  const unsafeDate = "*/\n#error injected";
  for (const source of [generateStandaloneArduino(firmware, profile, unsafeDate, options,
    encodeArduinoTimeline(p, profile, options.sampleMs)),
    generateRealtimeArduino(firmware, profile, unsafeDate)]) {
    assert.deepEqual(p, original);
    assert.doesNotMatch(source, /\p{Script=Han}|#error injected|Center at 50%/u);
    const header = source.slice(0, source.indexOf("*/"));
    for (const pattern of [/5 V for logic VCC/, /separate high-current 5-6 V supply for servo V\+/, /common GND/,
      /Power off before checking A0/, /B0 = 0x40, B1 = 0x41/, /Remove servo horns.*Home angle.*fit the horns.*limits/,
      /Motor Map - Min \/ Home \/ Max/]) assert.match(header, pattern);
    for (const s of profile.servos) {
      const home = angle(s, rest[s.dof]);
      assert.ok(header.includes(`(${s.id})  ${s.min} / ${home} / ${s.max}°`));
    }
  }
});

test("a shortened terminal step lands at the exact item end despite floating-point scaling", () => {
  const c = preset("terminal", {jaw_open:1}, 25);
  const p = insertClip({...newProject(), clips:[c]}, c, 0, 7);
  const encoded = encodeArduinoTimeline(p, profile, 50);
  assert.equal(evaluateTimeline(p, 7).jaw_open, 1);
  assert.equal(readGroups(encoded.events).at(-1)!.pairs.get(16), 30);
});
