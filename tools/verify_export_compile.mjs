import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appRequire = createRequire(join(root, "app/package.json"));
const { require: loadTS } = appRequire("tsx/cjs/api");
const { demonstration, legacyDemonstration } = loadTS(
  "../app/core/demonstration.ts",
  import.meta.url,
);
const { defaults } = loadTS("../app/core/hardware.ts", import.meta.url);
const { insertClip } = loadTS("../app/core/timeline.ts", import.meta.url);
const { newProject, preset, rest } = loadTS("../app/core/model.ts", import.meta.url);
const { saveArduinoSketch } = loadTS("../app/electron/arduinoSketch.ts", import.meta.url);
const {
  generateStandaloneArduino,
  generateRealtimeArduino,
  encodeArduinoTimeline,
  defaultArduinoOptions,
  realtimeMemory,
} = loadTS("../app/core/arduinoExport.ts", import.meta.url);

const project = demonstration(),
  profile = defaults(),
  date = new Date().toISOString();
const { firmware } = loadTS("../app/scripts/firmware.ts", import.meta.url);
const repo =
  basename(dirname(root)) === ".worktrees" ? resolve(root, "../..") : root;
const cache = join(repo, ".cache/arduino");
const check = await mkdtemp(join(tmpdir(), "robot-head-nano-"));
const env = {
  ...process.env,
  ARDUINO_DIRECTORIES_DATA: process.env.ARDUINO_DIRECTORIES_DATA ?? join(cache, "data"),
  ARDUINO_DIRECTORIES_DOWNLOADS: process.env.ARDUINO_DIRECTORIES_DOWNLOADS ?? join(cache, "downloads"),
  ARDUINO_DIRECTORIES_USER: process.env.ARDUINO_DIRECTORIES_USER ?? join(cache, "user"),
  ARDUINO_BUILD_CACHE_PATH: join(check, "cache"),
  TMPDIR: join(check, "tmp"),
};
async function verify(mode, content, reference) {
  const sketch = await saveArduinoSketch(join(check, mode + ".ino"), content, writeFile);
  const run = spawnSync(
    process.env.ARDUINO_CLI || "arduino-cli",
    [
      "compile",
      "--fqbn",
      "arduino:avr:nano",
      "--build-path",
      join(check, "build", mode),
      "--json",
      sketch,
    ],
    { encoding: "utf8", env, maxBuffer: 8 * 1024 * 1024 },
  );
  if (run.error) throw run.error;
  if (run.status !== 0) throw Error(run.stderr + run.stdout);
  const sections = JSON.parse(run.stdout).builder_result
    .executable_sections_size;
  const flash = sections.find((s) => s.name === "text").size;
  const sram = sections.find((s) => s.name === "data").size;
  console.log(`${mode}: Flash ${flash} / 30720 B, SRAM ${sram} / 2048 B`);
  if (flash !== reference.flash || sram !== reference.sram)
    throw Error(`${mode}: expected Flash ${reference.flash} B and SRAM ${reference.sram} B`);
}
try {
  await mkdir(env.TMPDIR, { recursive: true });
  const remapped = defaults();
  remapped.addresses = [0x42, 0x45];
  const jaw = remapped.servos.find((s) => s.id === "JL");
  jaw.ch = 14;
  jaw.min = 46;
  const gaze = remapped.servos.find((s) => s.id === "gaze_lr");
  gaze.board = 1;
  gaze.ch = 15;
  const loop = preset("Gaze loop", { gaze_lr: .75, gaze_ud: .5 }, 1000);
  loop.steps[0].gazePath = [
    { x: .75, y: .5 }, { x: .5, y: .75 }, { x: .25, y: .5 },
    { x: .5, y: .25 }, { x: .75, y: .5 },
  ];
  const gazeShow = insertClip({ ...newProject(), clips: [loop], follow: true }, loop, 13, 1200);
  const calibrated = defaults();
  calibrated.servos.forEach((servo, i) => {
    servo.reverse = !servo.reverse;
    servo.min = 30 + i;
    servo.max = 149 + i;
    const natural = servo.reverse ? 1 - rest[servo.dof] : rest[servo.dof];
    servo.home = natural === 0 ? servo.min : natural === 1 ? servo.max : 74 + i;
  });
  for (const [mode, show, hardware, options] of [
    ["standalone", project, profile, defaultArduinoOptions],
    ["calibrated", project, calibrated, defaultArduinoOptions],
    ["legacy", legacyDemonstration(), profile, defaultArduinoOptions],
    ["gaze_loop", gazeShow, remapped, { ...defaultArduinoOptions, sampleMs: 100 }],
    ["trigger_loop", project, remapped, { ...defaultArduinoOptions, startMode: "trigger", loop: true, sampleMs: 40 }],
    ["empty", newProject(), profile, defaultArduinoOptions],
  ]) {
    const timeline = encodeArduinoTimeline(show, hardware, options.sampleMs);
    const { estimate } = timeline;
    await verify(mode, generateStandaloneArduino(firmware, hardware, date, options, timeline), {
      flash: estimate.estimatedFlashBytes, sram: estimate.estimatedSramBytes,
    });
    console.log(`  PROGMEM ${estimate.progmemBytes} B; estimate matches compiled sections`);
  }
  await verify("realtime", generateRealtimeArduino(firmware, remapped, date), realtimeMemory);
} finally {
  await rm(check, { recursive: true, force: true });
}
