const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "../..");
const cache = (name) => path.join(root, ".cache", name);
const task = process.argv[2];
const env = {
  ...process.env,
  npm_config_cache: cache("npm"),
  ELECTRON_CACHE: cache("electron"),
  ELECTRON_BUILDER_CACHE: cache("electron-builder"),
  npm_config_devdir: cache("node-gyp"),
  electron_config_cache: cache("electron"),
  WINEPREFIX: cache("wine"),
  XDG_CACHE_HOME: cache("xdg"),
  CSC_IDENTITY_AUTO_DISCOVERY: "false",
  ROBOTHEAD_DEV_DATA: cache(task === "smoke" ? "studio-smoke" : "studio"),
  TMPDIR: cache("tmp"),
  TEMP: cache("tmp"),
  TMP: cache("tmp"),
};
delete env.ELECTRON_RUN_AS_NODE;
const build = task === "mac" || task === "win";
fs.mkdirSync(cache("tmp"), { recursive: true });
let bin = process.execPath;
let args;
if (task === "test") {
  const hasCad = fs.existsSync(path.join(root, "app/public/models/robot_head.glb"));
  const cadSuites = ["cad_servos.test.ts", "kinematics.test.ts", "part_manipulator.test.ts"];
  if (!hasCad) console.info("Optional assembly missing. Skipping CAD suites:", cadSuites.join(", "));
  const tests = fs
    .readdirSync(path.join(root, "app/tests"))
    .filter((name) => name.endsWith(".test.ts"))
    .filter((name) => hasCad || !cadSuites.includes(name))
    .map((name) => path.join("tests", name));
  args = ["--import", "tsx", "--test", ...tests];
} else if (build) {
  args = [require.resolve("electron-builder/cli.js"), "--" + task];
  // Keep the unpacked payload and NSIS intermediates out of the release folder.
  if (task === "win") args.push("--config.directories.output=" + cache("win-portable"));
} else {
  bin = require("electron");
  args = [".", ...(task === "smoke" ? ["--studio-smoke"] : [])];
}
const result = spawnSync(bin, args, {
  cwd: path.join(root, "app"),
  env,
  stdio: "inherit",
});
if (result.error) console.error(result.error);
if (task === "win" && result.status === 0) {
  const release = path.join(root, "app", "release");
  const name = "RobotHead Studio.exe";
  fs.mkdirSync(release, { recursive: true });
  fs.renameSync(path.join(cache("win-portable"), name), path.join(release, name));
}
process.exit(result.status ?? 1);
