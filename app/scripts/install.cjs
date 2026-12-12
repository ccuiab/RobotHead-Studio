// Works before node_modules exists. Resolve every package and download cache here.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const appDir = path.resolve(__dirname, "..");
const local = (name) => path.resolve(appDir, "../.cache", name);
for (const dir of ["tmp", "npm", "electron", "electron-builder", "node-gyp"])
  fs.mkdirSync(local(dir), { recursive: true });
const env = {
  ...process.env,
  npm_config_cache: local("npm"),
  ELECTRON_CACHE: local("electron"),
  electron_config_cache: local("electron"),
  ELECTRON_BUILDER_CACHE: local("electron-builder"),
  npm_config_devdir: local("node-gyp"),
  TMPDIR: local("tmp"),
  TMP: local("tmp"),
  TEMP: local("tmp"),
};
const windows = process.platform === "win32";
const installed = spawnSync(windows ? "npm.cmd" : "npm", ["ci"], {
  cwd: appDir,
  env,
  stdio: "inherit",
  shell: windows,
});
if (installed.status !== 0) process.exit(installed.status ?? 1);
// Some Node/macOS combinations exit extract-zip before path.txt is written.
// Restore exclusively from the checksum-verified archive acquired by @electron/get.
const moduleDir = path.join(appDir, "node_modules", "electron");
if (
  process.platform === "darwin" &&
  !fs.existsSync(path.join(moduleDir, "path.txt"))
) {
  const version = require(path.join(moduleDir, "package.json")).version;
  let arch = process.env.npm_config_arch || process.arch;
  if (arch === "x64" && process.env.npm_config_arch === undefined) {
    const translated = spawnSync("sysctl", ["-in", "sysctl.proc_translated"], {
      encoding: "utf8",
    });
    if (translated.stdout?.trim() === "1") arch = "arm64";
  }
  const name = "electron-v" + version + "-darwin-" + arch + ".zip";
  const dir = fs
    .readdirSync(local("electron"))
    .find((dir) => fs.existsSync(path.join(local("electron"), dir, name)));
  if (!dir) throw Error("Electron archive missing from the project cache");
  const zip = path.join(local("electron"), dir, name);
  const actual = require("node:crypto")
    .createHash("sha256")
    .update(fs.readFileSync(zip))
    .digest("hex");
  if (actual !== require(path.join(moduleDir, "checksums.json"))[name])
    throw Error("Electron checksum mismatch");
  const result = spawnSync(
    "ditto",
    ["-x", "-k", zip, path.join(moduleDir, "dist")],
    { env, stdio: "inherit" },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
  fs.writeFileSync(
    path.join(moduleDir, "path.txt"),
    "Electron.app/Contents/MacOS/Electron",
  );
}
