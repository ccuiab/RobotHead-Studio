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
const bin = build ? process.execPath : require("electron");
const args = build
  ? [require.resolve("electron-builder/cli.js"), "--" + task]
  : [".", ...(task === "smoke" ? ["--studio-smoke"] : [])];
const result = spawnSync(bin, args, {
  cwd: path.join(root, "app"),
  env,
  stdio: "inherit",
});
if (result.error) console.error(result.error);
process.exit(result.status ?? 1);
