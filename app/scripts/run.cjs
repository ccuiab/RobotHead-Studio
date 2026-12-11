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
  const tests = fs
    .readdirSync(path.join(root, "app/tests"))
    .filter((name) => name.endsWith(".test.ts"))
    .map((name) => path.join("tests", name));
  args = ["--import", "tsx", "--test", ...tests];
} else if (build) {
  args = [require.resolve("electron-builder/cli.js"), "--" + task];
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
process.exit(result.status ?? 1);
