import { angle, servoName, validProfile, type Profile } from "./hardware";
import { compileTimeline, rest, type Pose, type Project } from "./model";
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
  project: Project,
  profile: Profile,
  sampleMs: ArduinoExportOptions["sampleMs"],
  soundtrackMs = 0,
) {
  profile = validProfile(profile);
  if (![40, 50, 80, 100].includes(sampleMs)) throw Error("采样间隔无效");
  if (!Number.isFinite(soundtrackMs) || soundtrackMs < 0)
    throw Error("音轨时长无效");
  const totalMs = Math.ceil(
    project.items.reduce(
      (end, item) => Math.max(end, item.startMs + item.durationMs),
      soundtrackMs,
    ),
  );
  if (!Number.isSafeInteger(totalMs)) throw Error("演出总时长超出可表示范围");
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
  const poseAt = compileTimeline(project, profile);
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
    const ms = Math.round(t);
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
    warnings.push("超出 Nano 可用 Flash，请增大采样间隔或缩短演出时长。");
  if (!project.items.length)
    warnings.push("动作时间轴为空，烧录后舵机将保持自然位。");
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

function sketchHeader(
  project: Project,
  profile: Profile,
  exportedAt: string,
  instructions: string,
) {
  // Project names are user-editable. Keep them within a single C++ comment line.
  const clean = (s: string) =>
    s
      .replace(/[\u0000-\u001f\u007f\u2028\u2029\\]/g, " ")
      .replaceAll("*/", "* /");
  const mapping = profile.servos.map(
    (s) =>
      ` * B${s.board} CH${s.ch.toString().padStart(2, "0")}  ${servoName(s)} (${s.id})  ${s.min} / ${angle(s, rest[s.dof])} / ${s.max}°  ${s.reverse ? "反向" : "正向"}`,
  );
  return [
    "/* RobotHead Studio · Arduino Nano V3 (ATmega328P)",
    " * 工程名　" + clean(project.name),
    " * 导出时间　" + clean(exportedAt),
    " * 驱动板　B0 / B1 = " + profile.addresses.map(hexAddress).join(" / "),
    " * 接线　A4 → SDA，A5 → SCL。逻辑 VCC 接 5V，舵机 V+ 接独立 5–6V 大电流电源，Nano、两板及电源必须共 GND。",
    " * 接入 V+ 前断电核对 A0 地址跳线（出厂 B0 = 0x40，B1 = 0x41）。先取下舵臂，逐路核对默认位，再安装舵臂并检查机械限位。",
    " * 烧录　在 Arduino IDE 选择 Arduino AVR Boards → Arduino Nano、处理器 ATmega328P 和串口，然后上传。",
    ...instructions.split("\n").map((line) => " * " + line),
    " * 通道映射与指令角（最小 / 默认位（自然表情） / 最大）",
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
    throw Error("启动延时须为 0 至 4294967295 的整数毫秒");
  const instructions = [
    auto
      ? `上电回自然位，等待 ${options.startDelayMs} ms 后自动播放。`
      : "上电回自然位，将 D2 按钮接至 GND，按下或发送 GO 启动。",
    `采样间隔 ${options.sampleMs} ms，${options.loop ? "循环播放" : "播放一次"}。仅导出舵机动作。`,
    "串口 115200，命令以换行结束。GO 从头播放，PAUSE 暂停或继续，STOP 急停并保持当前位置，",
    "HOME 回自然位并解除急停，STATUS 查询状态及两板在线标志。",
  ].join("\n");
  return [
    sketchHeader(project, validProfile(profile), exportedAt, instructions),
    "#include <Wire.h>",
    "#include <avr/pgmspace.h>",
    "",
    `const uint8_t address[2] = {${profile.addresses.map(hexAddress).join(", ")}};`,
    `const uint32_t START_DELAY_MS PROGMEM = ${startDelayMs}UL;`,
    `const uint8_t AUTO_START PROGMEM = ${Number(auto)};`,
    `const uint8_t LOOP_SHOW PROGMEM = ${Number(options.loop && timeline.estimate.totalMs > 0)};`,
    byteTable("REST_POSE", timeline.restPose),
    "// 首字节为采样间隔。每组先存时长字节数（高 3 位）和通道段数（低 5 位），",
    "// 接着存 0–2 个间隔字节（小端，0 字节表示默认采样间隔）。",
    "// 每个通道段存长度减一（高 3 位）、起始通道（低 5 位）和各通道角度。",
    byteTable("EVENTS", timeline.events),
    arduinoPlayer,
  ].join("\n");
}

export function generateRealtimeArduino(
  project: Project,
  profile: Profile,
  firmwareSource: string,
  exportedAt: string,
) {
  profile = validProfile(profile);
  const addressDeclaration = /^(\s*uint8_t\s+address\[2\]\s*=\s*)\{[^}]+\}/m;
  if (!addressDeclaration.test(firmwareSource))
    throw Error("找不到联机固件的默认板卡地址");
  const firmware = firmwareSource.replace(
    addressDeclaration,
    `$1{${profile.addresses.map(hexAddress).join(", ")}}`,
  );
  return (
    sketchHeader(
      project,
      profile,
      exportedAt,
      "联机使用　烧录后关闭串口监视器，在 RobotHead Studio 选择串口并连接。\n串口 115200，Studio 连接后会发送当前接线档案的板卡地址。\n逐路校准　双板在线、整机锁定时，先发送 CALBEGIN,n，再发送 CAL,板号,通道,角度,n。每条请求使用新的序号 n（1–2147483647）。STOP,n 结束会话并保持当前输出，兼容 STOP。",
    ) +
    "\n" +
    firmware
  );
}
