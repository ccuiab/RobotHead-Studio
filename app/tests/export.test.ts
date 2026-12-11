import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { demonstration } from "../shared/demonstration";
import { angle, defaults } from "../shared/hardware";
import {
  evaluateTimeline,
  insertClip,
  moveOrResizeInstance,
  newProject,
  preset,
  rest,
  type Project,
} from "../shared/model";
import {
  defaultArduinoOptions as options,
  encodeArduinoTimeline,
  estimateArduinoExport,
  generateRealtimeArduino,
  generateStandaloneArduino,
} from "../shared/arduinoExport";

const date = "2026-12-10T12:00:00Z";
const profile = defaults();
const firmware = readFileSync(
  new URL(
    "../../firmware/robot_head_nano/robot_head_nano.ino",
    import.meta.url,
  ),
  "utf8",
);

test("live firmware and the exported player use the same 500–2500 µs, 50 Hz PWM scale", () => {
  const player = generateStandaloneArduino(demonstration(), profile, options, date);
  assert.match(firmware, /map\(constrain\(angle, 0L, 180L\), 0, 180, 500, 2500\)/);
  assert.match(player, /map\(angle, 0, 180, 500, 2500\)/);
  for (const sketch of [firmware, player])
    assert.match(sketch, /ticks = us \* 4096L \* 50 \/ 1000000L/);
});

function readGroups(bytes: number[]) {
  const groups = [];
  let time = 0;
  for (let i = 0; i < bytes.length; ) {
    const dt = bytes[i++] | (bytes[i++] << 8);
    const count = bytes[i++];
    assert.ok(dt <= 60000 && count <= 21);
    time += dt;
    const pairs = new Map<number, number>();
    for (let n = 0; n < count; n++) {
      const ch = bytes[i++],
        a = bytes[i++];
      assert.ok(ch < 32 && a >= 0 && a <= 180 && !pairs.has(ch));
      pairs.set(ch, a);
    }
    groups.push({ time, pairs });
  }
  return groups;
}

function withJaw(start: number, duration: number): Project {
  const clip = preset("下颌", { jaw_open: 1 }, duration);
  return insertClip({ ...newProject(), clips: [clip] }, clip, start);
}

test("sampled demonstration decodes to Studio physical poses at every sample and at the off-grid end", () => {
  const demo = demonstration();
  const last = demo.items.at(-1)!;
  const project = moveOrResizeInstance({ ...demo, follow: true }, last.id, {
    durationMs: last.durationMs + 17,
  })!;
  const byteCounts = new Set<number>();
  for (const sampleMs of [40, 50, 80, 100] as const) {
    const { events, restPose, estimate } = encodeArduinoTimeline(
      project,
      profile,
      sampleMs,
    );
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
    assert.equal(
      estimate.progmemBytes,
      42 + 6 + 3 * groups.length + 2 * estimate.channelWriteCount,
    );
    assert.equal(estimate.progmemBytes, events.length + restPose.length + 6);
    assert.ok(estimate.fitsNano);
    const source = generateStandaloneArduino(
      project,
      profile,
      { ...options, sampleMs },
      date,
    );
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
  for (const name of ["双眼眨眼", "左眼 Wink"]) {
    const blink = p.clips.find(c => c.name === name)!;
    const show = insertClip(p, blink, 37);
    for (const interval of [40, 50, 80, 100] as const) {
      const { events, estimate } = encodeArduinoTimeline(show, profile, interval);
      assert.equal(estimate.totalMs, 257);
      const samples = readGroups(events);
      for (const lid of profile.servos.filter(s => s.id.startsWith("lid_"))) {
        const moves = name === "双眼眨眼" || ["lid_tl", "lid_bl"].includes(lid.id);
        const at = (ms: number) => samples.filter(g => g.time <= ms && g.pairs.has(lid.ch))
          .at(-1)?.pairs.get(lid.ch) ?? angle(lid, 1);
        assert.equal(at(117), angle(lid, moves ? 0 : 1), `${name} / ${interval} ms`);
        assert.equal(at(177), at(117));
        assert.equal(at(257), angle(lid, 1));
      }
    }
  }
});

test("empty timeline emits calibrated rest and a valid zero-time terminal group", () => {
  const project = newProject();
  const compiled = encodeArduinoTimeline(project, profile, 50);
  assert.deepEqual(compiled.events, [0, 0, 0]);
  assert.equal(compiled.estimate.channelWriteCount, 0);
  assert.ok(compiled.estimate.warnings.some((w) => w.includes("时间轴为空")));
  assert.match(
    generateStandaloneArduino(
      project,
      profile,
      { ...options, loop: true },
      date,
    ),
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
      [30, 59],
      [17, 117],
    ],
  );
  assert.deepEqual(
    [...groups[2].pairs],
    [
      [30, 46],
      [17, 126],
    ],
  );
});

test("unchanging final pose preserves silent tail and subdivides long waits", () => {
  const clip = preset("静默", { jaw_open: rest.jaw_open }, 130001);
  const project = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  const { events } = encodeArduinoTimeline(project, profile, 100);
  assert.deepEqual(
    readGroups(events).map((g) => g.time),
    [60000, 120000, 130001],
  );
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

test("startup options select auto delay or debounced D2 with serial control in either mode", () => {
  const project = withJaw(0, 1000);
  const auto = generateStandaloneArduino(project, profile, options, date);
  assert.match(auto, /START_DELAY_MS PROGMEM = 1000UL/);
  assert.match(auto, /AUTO_START PROGMEM = 1/);
  const trigger = generateStandaloneArduino(
    project,
    profile,
    {
      ...options,
      startMode: "trigger",
      loop: true,
      includeSerialControl: false,
    },
    date,
  );
  assert.match(trigger, /AUTO_START PROGMEM = 0/);
  assert.match(trigger, /LOOP_SHOW PROGMEM = 1/);
  assert.match(trigger, /pinMode\(2, INPUT_PULLUP\)/);
  for (const src of [auto, trigger]) {
    for (const command of ["GO", "PAUSE", "STOP", "HOME", "STATUS"])
      assert.ok(src.includes('"' + command + '"'));
    assert.match(src, /Wire.setWireTimeout\(3000, true\)/);
    assert.match(src, /pgm_read_word\(EVENTS \+ cursor\)/);
  }
  assert.throws(
    () =>
      generateStandaloneArduino(
        project,
        profile,
        { ...options, startDelayMs: NaN },
        date,
      ),
    /延时/,
  );
});

test("oversized timeline has an exact byte count and blocks Nano export", () => {
  const project = newProject();
  const clip = project.clips.find((c) => c.name === "大笑")!;
  const reset = project.clips.find((c) => c.name === "全部归自然位")!;
  let show = project;
  for (let i = 0; i < 160; i++) {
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
  assert.equal(
    estimate.progmemBytes,
    48 + 3 * estimate.eventGroupCount + 2 * estimate.channelWriteCount,
  );
  assert.match(estimate.warnings.join(" "), /增大采样间隔或缩短/);
  assert.throws(
    () =>
      generateStandaloneArduino(
        show,
        profile,
        { ...options, sampleMs: 40 },
        date,
      ),
    /超出/,
  );
});

test("realtime sketch retains the Studio protocol and bakes both addresses", () => {
  const custom = defaults();
  custom.addresses = [0x42, 0x45];
  const project = { ...demonstration(), name: "hello */\n#error injected" };
  const source = generateRealtimeArduino(project, custom, firmware, date);
  assert.match(source, /address\[2\] = \{0x42, 0x45\}/);
  assert.ok(source.endsWith(firmware.replace("{0x40, 0x41}", "{0x42, 0x45}")));
  assert.doesNotMatch(source, /^#error/m);
  assert.equal(source.match(/自然位 \d+°/g)?.length, 21);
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
  assert.equal(at.find(g => g.time === 61)?.pairs.get(s.ch), 60);
  // A subsequent exact boundary at 61.105 ms quantizes into the same slot.
  // Moving that return out of the slot preserves the earlier peak.
  c.steps[1].durationMs = 5;
  const spread = readGroups(encodeArduinoTimeline(p, custom, 50).events);
  assert.equal(spread.find(g => g.time === 61)?.pairs.get(s.ch), 115);
  assert.equal(spread.find(g => g.time === 64)?.pairs.get(s.ch), 60);
  assert.equal(new Set(at.map(g => g.time)).size, at.length);
});

test("every Arduino sample interval includes each calibrated step arrival and holds the exact angles", () => {
  const custom = defaults();
  custom.servos.find(s => s.id === "gaze_lr")!.max = 150;
  const clip = preset("扫视张嘴", { gaze_lr: 1, jaw_open: 1 }, 320);
  clip.steps[0].easing = "step";
  const p = insertClip({ ...newProject(), clips: [clip] }, clip, 13);
  for (const interval of [40, 50, 80, 100] as const) {
    const groups = readGroups(encodeArduinoTimeline(p, custom, interval).events);
    const sample = (time: number) => groups.find(g => g.time === time)?.pairs;
    assert.equal(sample(interval)?.get(5), Math.round(90 + (interval - 13) * .4));
    assert.equal(sample(157)?.get(16), 54); // Both jaw servos travel 36° in 144 ms.
    assert.equal(sample(157)?.get(17), 126);
    assert.equal(sample(163)?.get(5), 150); // 60° at 400°/s takes 150 ms.
    assert.deepEqual(groups.filter(g => g.time > 163), [{ time: 333, pairs: new Map() }]);
  }
});

test("only steps reaching a non-rest target less than one PWM cycle before looping warn", () => {
  const c = preset("jump", {jaw_open: 1}, 100);
  c.steps[0].easing = "step";
  const p = insertClip({...newProject(), clips:[c]}, c, 0);
  const estimate = (tail = 0) => encodeArduinoTimeline(p, profile, 50, tail).estimate;
  assert.ok(estimate().terminalStep);
  assert.ok(estimate(119).terminalStep);
  assert.equal(estimate(120).terminalStep, false);
  p.items[0].durationMs = 163;
  assert.ok(estimate().terminalStep); // Arrives at 144 ms and holds for 19 ms.
  p.items[0].durationMs = 164;
  assert.equal(estimate().terminalStep, false);
  p.items[0].durationMs = 100;
  p.items[0].easingOverride = "linear";
  assert.equal(estimate().terminalStep, false);
  delete p.items[0].easingOverride;
  c.steps[0].values = {jaw_open: 0};
  assert.equal(estimate().terminalStep, false);
});

test("an off-grid step reversal preserves the partial peak of the interrupted motion", () => {
  const clip = preset("折返", { gaze_lr: 1 }, 300);
  clip.steps[0].durationMs = 60;
  clip.steps.push({
    offsetMs: 30, durationMs: 30, mode: "rest", easing: "step", values: { gaze_lr: .5 },
  });
  const p = insertClip({ ...newProject(), clips: [clip] }, clip, 0);
  for (const easing of ["step", "linear"] as const) {
    clip.steps[0].easing = easing;
    const groups = readGroups(encodeArduinoTimeline(p, profile, 100).events);
    assert.deepEqual(groups.map(g => [g.time, g.pairs.get(5)]), [[30, 105], [60, 90], [300, undefined]]);
  }
});

test("both exported sketch headers include power isolation, A0 checks and horn-free centering", () => {
  const p = newProject();
  for (const source of [generateStandaloneArduino(p, profile, options, date),
    generateRealtimeArduino(p, profile, firmware, date)]) {
    const header = source.slice(0, source.indexOf("*/"));
    for (const pattern of [/逻辑 VCC 接 5V/, /V\+ 接独立 5–6V 大电流/, /共 GND/, /断电核对 A0/,
      /B0 = 0x40，B1 = 0x41/, /先取下舵臂.*50% 中位.*再安装舵臂.*限位/]) assert.match(header, pattern);
  }
});

test("a shortened terminal step lands at the exact item end despite floating-point scaling", () => {
  const c = preset("terminal", {jaw_open:1}, 25);
  c.steps[0].easing = "step";
  const p = insertClip({...newProject(), clips:[c]}, c, 0, 7);
  const encoded = encodeArduinoTimeline(p, profile, 50);
  assert.equal(evaluateTimeline(p, 7).jaw_open, 1);
  assert.equal(readGroups(encoded.events).at(-1)!.pairs.get(16), 54);
  assert.equal(encoded.estimate.terminalStep, true);
});
