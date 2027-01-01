import { angle, servoName, validProfile, type Profile } from "./hardware";
import { compileTimeline, type Motion } from "./motion";
import { rest, type Pose, type Project } from "./model";
import { arduinoPlayer } from "./arduinoPlayer";

export interface ArduinoExportOptions {
  sampleMs: 40 | 50 | 80 | 100;
  startMode: "auto" | "trigger";
  startDelayMs: number;
  loop: boolean;
  /** The serial command interface is mandatory in both start modes. */
  includeSerialControl: boolean;
}

export const defaultArduinoOptions: ArduinoExportOptions = {
  sampleMs: 50,
  startMode: "auto",
  startDelayMs: 1000,
  loop: false,
  includeSerialControl: true,
};

const maxFlashBytes = 30720;
// Fixed player, Wire + Serial and AVR core, excluding the packed PROGMEM tables.
// Measured on arduino:avr 1.8.8 (Nano, ATmega328P) by tools/verify_export_compile.mjs.
const playerFlashBytes = 6614;
const estimatedSramBytes = 440;
export const realtimeMemory = { flash: 8838, sram: 628 };
const optionBytes = 6; // uint32_t delay and two uint8_t flags

export function encodeArduinoTimeline(
  source: Project | Motion,
  profile: Profile,
  sampleMs: ArduinoExportOptions["sampleMs"],
  soundtrackMs = 0,
) {
  profile = validProfile(profile);
  if (![40, 50, 80, 100].includes(sampleMs)) throw Error("Invalid sample interval.");
  if (!Number.isFinite(soundtrackMs) || soundtrackMs < 0)
    throw Error("Invalid audio duration.");
  const poseAt = typeof source === "function" ? source : compileTimeline(source, profile);
  const project = poseAt.project;
  const totalMs = Math.ceil(
    project.items.reduce(
      (end, item) => Math.max(end, item.startMs + item.durationMs),
      soundtrackMs,
    ),
  );
  if (!Number.isSafeInteger(totalMs)) throw Error("Show duration is out of range.");
  const channels = profile.servos.map((s) => (s.board << 4) | s.ch);
  const previous = profile.servos.map((s) => angle(s, rest[s.dof]));
  const restPose = previous.flatMap((a, i) => [channels[i], a]);
  const events: number[] = [sampleMs];
  let eventGroupCount = 0,
    channelWriteCount = 0,
    eventBytes = events.length,
    lastTime = 0;
  function group(dt: number, pairs: number[]) {
    const delaySize = dt === sampleMs ? 0 : dt <= 255 ? 1 : 2;
    const writes: number[] = [];
    let runCount = 0;
    for (let i = 0; i < pairs.length;) {
      const first = pairs[i];
      const header = writes.length;
      writes.push(first, pairs[i + 1]);
      i += 2;
      let length = 1;
      while (length < 8 && pairs[i] === first + length) {
        writes.push(pairs[i + 1]);
        i += 2;
        length++;
      }
      writes[header] |= (length - 1) << 5;
      runCount++;
    }
    eventGroupCount++;
    channelWriteCount += pairs.length / 2;
    eventBytes += 1 + delaySize + writes.length;
    // Continue counting oversized shows without keeping an unflashable table in memory.
    if (eventBytes <= maxFlashBytes) {
      events.push((delaySize << 5) | runCount);
      if (delaySize) events.push(dt & 255);
      if (delaySize === 2) events.push(dt >> 8);
      events.push(...writes);
    }
  }

  // Keep the sample grid anchored at zero, even across long empty stretches.
  const boundaries = new Set<number>();
  const ramps: { start: number; end: number }[] = [];
  for (const lane of poseAt.lanes.values()) {
    for (const [i, s] of lane.entries()) {
      // An overlapping segment can end this ramp early, between grid samples.
      const end = Math.min(s.end, lane[i + 1]?.start ?? s.end);
      boundaries.add(end);
      if (end > s.start && s.from !== s.to) ramps.push({ start: s.start, end });
    }
  }
  const ends = [...boundaries].sort((a, b) => a - b);
  ramps.sort((a, b) => a.start - b.start);
  let nextEnd = 0;
  let next = 0;
  let activeUntil = 0;
  function emitPose(ms: number, pose: Pose) {
    const pairs: number[] = [];
    profile.servos.forEach((s, i) => {
      const value = angle(s, pose[s.dof]);
      if (value !== previous[i]) {
        pairs.push(channels[i], value);
        previous[i] = value;
      }
    });
    // Always encode the actual terminal pose and the full soundtrack duration.
    if (pairs.length || ms === totalMs) {
      const delay = ms - lastTime;
      const waitGroups = Math.max(0, Math.floor((delay - 1) / 60000));
      const storedWaits = Math.min(
        waitGroups, Math.max(0, Math.floor((maxFlashBytes - eventBytes) / 3)),
      );
      for (let i = 0; i < storedWaits; ++i) group(60000, []);
      // Count the remaining waits without visiting each unflashable group.
      eventGroupCount += waitGroups - storedWaits;
      eventBytes += (waitGroups - storedWaits) * 3;
      group(delay - waitGroups * 60000, pairs);
      lastTime = ms;
    }
  }
  let pendingMs = 0, pendingPose: Pose = rest;
  for (let t = 0; ;) {
    while (next < ramps.length && ramps[next].start <= t) {
      activeUntil = Math.max(activeUntil, ramps[next++].end);
    }
    const pose = poseAt(t);
    // A turn just after a grid sample must not replace that sample's pose
    // on unrelated axes. Keep the turn in the next available millisecond.
    const nearest = Math.round(t);
    const ms = t > nearest && nearest % sampleMs === 0 ? nearest + 1 : nearest;
    if (ms !== pendingMs) emitPose(pendingMs, pendingPose);
    pendingMs = ms;
    pendingPose = pose;
    if (t === totalMs) break;
    while (nextEnd < ends.length && ends[nextEnd] <= t) nextEnd++;
    const nextSample = t < activeUntil
      ? (Math.floor(t / sampleMs) + 1) * sampleMs
      : Math.ceil((ramps[next]?.start ?? totalMs) / sampleMs) * sampleMs;
    t = Math.min(nextSample, ends[nextEnd] ?? totalMs, totalMs);
  }
  emitPose(pendingMs, pendingPose);

  const progmemBytes = restPose.length + eventBytes + optionBytes;
  // AVR program memory sections are word-aligned by the linker.
  const estimatedFlashBytes =
    playerFlashBytes + 2 * Math.ceil(progmemBytes / 2);
  const fitsNano = estimatedFlashBytes <= maxFlashBytes;
  const warnings: string[] = [];
  if (!fitsNano)
    warnings.push("Not enough Nano flash. Increase the sample interval or shorten the show.");
  if (!project.items.length)
    warnings.push("Empty timeline. Motors will move to Home and hold.");
  const estimate = {
    totalMs,
    eventGroupCount,
    channelWriteCount,
    progmemBytes,
    estimatedFlashBytes,
    maxFlashBytes,
    flashPercent: (estimatedFlashBytes / maxFlashBytes) * 100,
    estimatedSramBytes,
    fitsNano,
    warnings,
  };
  return { restPose, events, estimate };
}

export function estimateArduinoExport(
  project: Project,
  profile: Profile,
  options = defaultArduinoOptions,
  soundtrackMs = 0,
) {
  return encodeArduinoTimeline(project, profile, options.sampleMs, soundtrackMs)
    .estimate;
}

export const hexAddress = (n: number) =>
  "0x" + n.toString(16).padStart(2, "0").toUpperCase();

function sketchHeader(profile: Profile, exportedAt: string, instructions: string) {
  // Keep user names and paths out of generated C++ entirely.
  const mapping = profile.servos.map(
    (s) =>
      ` * B${s.board} CH${s.ch.toString().padStart(2, "0")}  ${servoName(s)} (${s.id})  ${s.min} / ${angle(s, rest[s.dof])} / ${s.max}°  ${s.reverse ? "Reverse" : "Forward"}`,
  );
  return [
    "/* RobotHead Studio - Arduino Nano V3 (ATmega328P)",
    ...(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(exportedAt)
      ? [" * Exported " + exportedAt] : []),
    " * Boards B0 / B1 = " + profile.addresses.map(hexAddress).join(" / "),
    " * A4 to SDA, A5 to SCL. Use 5 V for logic VCC and a separate high-current 5-6 V supply for servo V+.",
    " * Connect the Nano, both boards and the servo supply to a common GND.",
    " * Power off before checking A0 jumpers (default B0 = 0x40, B1 = 0x41).",
    " * Remove servo horns, verify each Home angle, then fit the horns and check mechanical limits.",
    " * Arduino IDE: select Arduino Nano (ATmega328P) and the port, then upload.",
    ...instructions.split("\n").map((line) => " * " + line),
    " * Motor Map - Min / Home / Max (degrees)",
    ...mapping,
    " */\n",
  ].join("\n");
}

function byteTable(name: string, bytes: number[]) {
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += 20)
    lines.push("  " + bytes.slice(i, i + 20).join(", "));
  return `const uint8_t ${name}[] PROGMEM = {\n${lines.join(",\n")}\n};`;
}

export function generateStandaloneArduino(
  project: Project,
  profile: Profile,
  options: ArduinoExportOptions,
  exportedAt: string,
  timeline = encodeArduinoTimeline(project, profile, options.sampleMs),
) {
  if (!timeline.estimate.fitsNano) throw Error(timeline.estimate.warnings[0]);
  const auto = options.startMode === "auto";
  const startDelayMs = auto ? options.startDelayMs : 0;
  if (
    !Number.isInteger(startDelayMs) ||
    startDelayMs < 0 ||
    startDelayMs > 0xffffffff
  )
    throw Error("Use a whole-number delay from 0 to 4294967295 ms.");
  const instructions = [
    auto
      ? `On power-up, move to Home, wait ${startDelayMs} ms, then play.`
      : "On power-up, move to Home. Press a button wired from D2 to GND or send GO to play.",
    `Motion only. Sample interval ${options.sampleMs} ms. ${options.loop && timeline.estimate.totalMs > 0 ? "Loop" : "Play once"}.`,
    "Serial 115200, one command per line. GO starts from the beginning. PAUSE pauses or resumes.",
    "STOP holds position. HOME returns to Home and clears STOP. STATUS reports playback and board readiness.",
  ].join("\n");
  return [
    sketchHeader(validProfile(profile), exportedAt, instructions),
    "#include <Wire.h>",
    "#include <avr/pgmspace.h>",
    "",
    `const uint8_t address[2] = {${profile.addresses.map(hexAddress).join(", ")}};`,
    `const uint32_t START_DELAY_MS PROGMEM = ${startDelayMs}UL;`,
    `const uint8_t AUTO_START PROGMEM = ${Number(auto)};`,
    `const uint8_t LOOP_SHOW PROGMEM = ${Number(options.loop && timeline.estimate.totalMs > 0)};`,
    byteTable("REST_POSE", timeline.restPose),
    "// First byte: sample interval. Group header: delay width (high 3 bits), run count (low 5).",
    "// Delay: 0-2 bytes, little-endian. Zero bytes means one sample interval.",
    "// Run: length minus one (high 3 bits), first channel (low 5), then one angle per channel.",
    byteTable("EVENTS", timeline.events),
    arduinoPlayer,
  ].join("\n");
}

export function generateRealtimeArduino(
  _project: Project,
  profile: Profile,
  firmwareSource: string,
  exportedAt: string,
) {
  profile = validProfile(profile);
  const addressDeclaration = /^(\s*uint8_t\s+address\[2\]\s*=\s*)\{[^}]+\}/m;
  if (!addressDeclaration.test(firmwareSource))
    throw Error("Board addresses missing from live firmware.");
  const firmware = firmwareSource.replace(
    addressDeclaration,
    `$1{${profile.addresses.map(hexAddress).join(", ")}}`,
  );
  return (
    sketchHeader(
      profile,
      exportedAt,
      [
        "Live firmware. Close Serial Monitor, select the Nano port in Studio and connect.",
        "Studio sends the board addresses at 115200 baud.",
        "With both boards online and motion locked, send CALBEGIN,n then CAL,board,ch,degrees,n.",
        "Use a new n (1-2147483647) per request. STOP,n or STOP ends calibration and holds position.",
      ].join("\n"),
    ) +
    "\n" +
    firmware
  );
}
