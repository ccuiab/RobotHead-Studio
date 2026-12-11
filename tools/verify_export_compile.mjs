import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appRequire = createRequire(join(root, "app/package.json"));
const { require: loadTS } = appRequire("tsx/cjs/api");
const { demonstration } = loadTS(
  "../app/shared/demonstration.ts",
  import.meta.url,
);
const { defaults } = loadTS("../app/shared/hardware.ts", import.meta.url);
const { newProject } = loadTS("../app/shared/model.ts", import.meta.url);
const {
  generateStandaloneArduino,
  generateRealtimeArduino,
  estimateArduinoExport,
  defaultArduinoOptions,
  realtimeMemory,
} = loadTS("../app/shared/arduinoExport.ts", import.meta.url);

const project = demonstration(),
  profile = defaults(),
  date = new Date().toISOString();
const firmware = await readFile(
  join(root, "firmware/robot_head_nano/robot_head_nano.ino"),
  "utf8",
);
const repo =
  basename(dirname(root)) === ".worktrees" ? resolve(root, "../..") : root;
const cache = join(repo, ".cache/arduino");
const check = join(root, ".cache/arduino/export-check");
const env = {
  ...process.env,
  ARDUINO_DIRECTORIES_DATA: join(cache, "data"),
  ARDUINO_DIRECTORIES_DOWNLOADS: join(cache, "downloads"),
  ARDUINO_DIRECTORIES_USER: join(cache, "user"),
  ARDUINO_BUILD_CACHE_PATH: join(check, "cache"),
  TMPDIR: join(check, "tmp"),
};
await mkdir(env.TMPDIR, { recursive: true });
async function verify(mode, content, reference) {
  const sketch = join(check, "sketches", mode);
  await mkdir(sketch, { recursive: true });
  await writeFile(join(sketch, mode + ".ino"), content);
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
for (const [mode, show, options] of [
  ["standalone", project, defaultArduinoOptions],
  ["trigger_loop", project, { ...defaultArduinoOptions, startMode: "trigger", loop: true, sampleMs: 40 }],
  ["empty", newProject(), defaultArduinoOptions],
]) {
  const estimate = estimateArduinoExport(show, profile, options);
  await verify(mode, generateStandaloneArduino(show, profile, options, date), {
    flash: estimate.estimatedFlashBytes, sram: estimate.estimatedSramBytes,
  });
  console.log(`  PROGMEM ${estimate.progmemBytes} B; estimate matches compiled sections`);
}
await verify("realtime", generateRealtimeArduino(project, profile, firmware, date), realtimeMemory);
