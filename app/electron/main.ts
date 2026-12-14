import {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  net,
  protocol,
} from "electron";
import type { MenuItemConstructorOptions } from "electron";
import { SerialConnection } from "./serialManager";
import { absoluteAudioPath, audioCandidates, savedAudioPath } from "./audioPaths";
import { saveArduinoSketch, sketchName } from "./arduinoSketch";
import * as fs from "node:fs/promises";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { validateProject } from "../shared/model";
import { parseProjectJSON } from "../shared/migration";
import { addressCommand, loadProfileData, profileWarning, validProfile } from "../shared/hardware";
import { ProfileStore, rememberHardwareProfile } from "./profileStore";
import type { Action, AudioFile, CalibrationRequest } from "../shared/bridge";

const windows = process.platform === "win32";
const captionHeight = 48;
const smoke = process.argv.includes("--studio-smoke");
const preview = process.argv.includes("--studio-preview");
const smokeTools = smoke ? import("./smoke") : null;
let smokeFiles: Awaited<ReturnType<typeof import("./smoke").fixture>> | null = null;
if (smoke || preview || (process.env.ROBOTHEAD_DEV_DATA && !app.isPackaged)) {
  const data = preview && !smoke
    ? path.join(app.getPath("appData"), "RobotHead Studio Preview", app.getVersion())
    : process.env.ROBOTHEAD_DEV_DATA || mkdtempSync(path.join(tmpdir(), "robothead-smoke-"));
  app.setPath("userData", data);
  app.setPath("sessionData", path.join(app.getPath("userData"), "session"));
  app.setAppLogsPath(path.join(app.getPath("userData"), "logs"));
}
app.name = "RobotHead Studio";
protocol.registerSchemesAsPrivileged([
  {
    scheme: "studio",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);
let win: BrowserWindow,
  dirty = false;
const audioExt = ["mp3", "wav", "ogg", "m4a"];
const emit = (event: string, value: unknown) => {
  if (win && !win.isDestroyed()) win.webContents.send(event, value);
};
const serial = new SerialConnection(emit);
function menu() {
  const entry = (label: string, action: Action, accelerator?: string) => ({
    label,
    accelerator,
    click: () => emit("menu", action),
  });
  const items: MenuItemConstructorOptions[] = [
    {
      label: "File",
      submenu: [
        entry("New Project", "new", "CmdOrCtrl+N"),
        entry("Open Project…", "open", "CmdOrCtrl+O"),
        entry("Save", "save", "CmdOrCtrl+S"),
        entry("Save As…", "saveAs", "CmdOrCtrl+Shift+S"),
        entry("Export Arduino Sketch…", "exportArduino", "CmdOrCtrl+E"),
        entry("Import Audio…", "music", "CmdOrCtrl+I"),
      ],
    },
    {
      label: "Edit",
      submenu: [
        entry("Undo", "undo", "CmdOrCtrl+Z"),
        entry("Redo", "redo", "CmdOrCtrl+Shift+Z"),
        { type: "separator" },
        { role: "cut", label: "Cut" },
        { role: "copy", label: "Copy" },
        { role: "paste", label: "Paste" },
      ],
    },
    {
      label: "Hardware",
      submenu: [
        entry("Hardware Settings", "hardware"),
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "resetZoom", label: "Actual Size" },
        { role: "zoomIn", label: "Zoom In" },
        { role: "zoomOut", label: "Zoom Out" },
        { role: "togglefullscreen", label: "Toggle Full Screen" },
      ],
    },
  ];
  if (process.platform === "darwin")
    items.unshift({
      label: app.name,
      submenu: [
        { role: "about", label: "About RobotHead Studio" },
        { role: "hide", label: "Hide RobotHead Studio" },
        { role: "quit", label: "Quit RobotHead Studio" },
      ],
    });
  Menu.setApplicationMenu(Menu.buildFromTemplate(items));
}
async function pick(title: string, name: string, extensions: string[]) {
  if (smokeFiles)
    return extensions.includes("wav") ? smokeFiles.audio : smokeFiles.project;
  const r = await dialog.showOpenDialog(win, {
    title,
    properties: ["openFile"],
    filters: [{ name, extensions }],
  });
  return r.canceled ? null : r.filePaths[0];
}
async function audioFile(p: string): Promise<AudioFile> {
  if (!audioExt.includes(path.extname(p).slice(1).toLowerCase()))
    throw Error("Unsupported audio format.");
  return { path: p, bytes: new Uint8Array(await fs.readFile(p)) };
}
async function writeAtomic(p: string, content: string) {
  const tmp = p + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(tmp, content);
    await fs.rename(tmp, p);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
const saveJSON = (p: string, obj: unknown) =>
  writeAtomic(p, JSON.stringify(obj, null, 2));
function confirmDiscard() {
  return (
    dialog.showMessageBoxSync(win, {
      type: "question",
      buttons: ["Keep Editing", "Discard Changes"],
      defaultId: 0,
      cancelId: 0,
      message: "Discard unsaved changes to the project, actions, or hardware settings?",
    }) === 1
  );
}
function handlers() {
  if (windows) ipcMain.on("show-app-menu", ({sender}) => {
    if (sender === win.webContents)
      Menu.getApplicationMenu()?.popup({ window: win, x: 8, y: captionHeight });
  });
  const profiles = new ProfileStore(smokeFiles?.appliedProfile ?? path.join(app.getPath("userData"), "hardware_profile.json"), saveJSON);
  let updatingProfile = false;
  async function updateProfile<T>(operation: () => Promise<T>) {
    if (updatingProfile) throw Error("Wait for the profile update to finish.");
    updatingProfile = true;
    try {
      return await operation();
    } finally {
      updatingProfile = false;
    }
  }
  function confirmed() {
    if (updatingProfile) throw Error(profileWarning);
    return profiles.requireConfirmed();
  }
  ipcMain.handle("discard", () => {
    if (!smokeFiles) return confirmDiscard();
    smokeFiles.discardRequests++;
    return smokeFiles.allowDiscard;
  });
  ipcMain.on("dirty", (_, v) => {
    dirty = Boolean(v);
  });
  const projectPaths = new Set<string>();
  const audioPaths = new Set<string>();
  ipcMain.handle("project-open", async () => {
    const p = await pick("Open Project", "RobotHead Project", ["json"]);
    if (!p) return null;
    const project = parseProjectJSON(await fs.readFile(p, "utf8"));
    let audio: AudioFile | null = null;
    if (project.audioPath) {
      for (const hint of audioCandidates(p, project.audioPath)) {
        try {
          audio = await audioFile(hint);
          break;
        } catch {
          /* Offer manual relinking in the workspace. */
        }
      }
    }
    projectPaths.add(p);
    if (audio) audioPaths.add(audio.path);
    return {
      path: p,
      project: project.audioPath
        ? { ...project, audioPath: audio?.path ?? absoluteAudioPath(p, project.audioPath) }
        : project,
      audio,
    };
  });
  ipcMain.handle(
    "project-save",
    async (_, data, as, targetPath: string | null) => {
      const project = validateProject(data);
      if (targetPath && !projectPaths.has(targetPath))
        throw Error("Choose where to save the project.");
      const p =
        smokeFiles?.project ??
        (as || !targetPath
          ? (
              await dialog.showSaveDialog(win, {
                title: "Save Project",
                defaultPath: targetPath || project.name + ".json",
                filters: [{ name: "RobotHead Project", extensions: ["json"] }],
              })
            ).filePath
          : targetPath);
      if (!p) return null;
      await saveJSON(p, { ...project, audioPath: savedAudioPath(p, project.audioPath) });
      projectPaths.add(p);
      return p;
    },
  );
  ipcMain.handle(
    "export-arduino",
    async (_, suggestedName: string, content: string) => {
      const profile = confirmed();
      if (
        typeof content !== "string" ||
        !content.trim() ||
        Buffer.byteLength(content, "utf8") > 2 * 1024 * 1024
      )
        throw Error("Sketch is empty or exceeds 2 MB.");
      if (smokeFiles) return saveArduinoSketch(smokeFiles.sketch, content, writeAtomic);
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: "Export Arduino Sketch",
        defaultPath: sketchName(String(suggestedName)),
        filters: [{ name: "Arduino Sketch", extensions: ["ino"] }],
      });
      if (canceled || !filePath) return null;
      if (confirmed() !== profile) throw Error("Hardware profile changed. Export again.");
      return saveArduinoSketch(filePath, content, writeAtomic);
    },
  );
  ipcMain.handle("audio", async () => {
    const p = await pick("Import Audio", "Audio", audioExt);
    if (!p) return null;
    const file = await audioFile(p);
    audioPaths.add(file.path);
    return file;
  });
  ipcMain.handle("reload-audio", (_, p: string) => {
    if (!audioPaths.has(p)) throw Error("Select the audio file again.");
    return audioFile(p);
  });
  ipcMain.handle("profile", async (_, action, data) => {
    if (action === "load") return profiles.load();
    if (action === "import") {
      return updateProfile(async () => {
        const p = smokeFiles?.profile ?? await pick("Import Hardware Profile", "Hardware Profile", ["json"]);
        if (!p) return null;
        const result = await profiles.import(p);
        if (result.needsReview && serial.connected) {
          try { await serial.send(["STOP"]); }
          catch { await serial.disconnect(); }
        }
        return result;
      });
    }
    if (action === "remember") return updateProfile(() => rememberHardwareProfile(profiles, serial, data));
    if (action !== "export") throw Error("Unknown profile action.");
    const profile = validProfile(data);
    const p = smokeFiles?.profile ?? (await dialog.showSaveDialog(win, {
      title: "Export Hardware Profile",
      defaultPath: "hardware_profile.json",
      filters: [{ name: "Hardware Profile", extensions: ["json"] }],
    })).filePath;
    if (p) await saveJSON(p, profile);
    return p ? loadProfileData(profile) : null;
  });
  ipcMain.handle("ports", () => serial.ports());
  ipcMain.handle("ping", () => serial.ping());
  ipcMain.handle("connect", (_, device) => updateProfile(async () => {
    const data = await profiles.load();
    await serial.connect(device, addressCommand(profiles.applied ?? data.profile));
  }));
  ipcMain.handle("disconnect", () => serial.disconnect());
  ipcMain.handle("calibrate", (_, request: CalibrationRequest) => serial.calibrate(request, confirmed()));
  ipcMain.handle("home", (_, revision: number) => serial.home(revision, confirmed()));
  ipcMain.handle("send", (_, lines: string[]) => {
    if (!Array.isArray(lines) || !lines.length) throw Error("Invalid serial command.");
    if (lines.length === 1 && lines[0] === "STOP") return serial.stop();
    if (lines.length === 1 && lines[0] === "PING") return serial.send(lines);
    if (!lines.every(line => typeof line === "string" && /^[FJ],/.test(line))) throw Error("Invalid serial command.");
    return serial.send(lines, confirmed());
  });
}
async function createWindow() {
  win = new BrowserWindow({
    show: !smoke && !windows,
    ...(windows && {
      titleBarStyle: "hidden",
      titleBarOverlay: { color: "#20252b", symbolColor: "#e3e8ed", height: captionHeight },
    }),
    width: 1500,
    height: 960,
    minWidth: 1030,
    minHeight: 720,
    backgroundColor: "#171b21",
    title: preview ? app.name + " · Preview" : app.name,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  // Keep menu accelerators registered while the toolbar button owns menu access.
  if (windows) win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.on("close", (e) => {
    if (dirty && !smoke && !confirmDiscard()) e.preventDefault();
  });
  const errors: string[] = [];
  if (smoke) win.webContents.setAudioMuted(true);
  if (smoke)
    win.webContents.on("console-message", (_e, level, message) => {
      if (level === 3) errors.push(message);
    });
  await win.loadURL("studio://local/index.html");
  if (windows && !smoke) win.show();
  if (smoke) {
    const devices = await serial.ports();
    const hasCad = existsSync(path.join(app.getAppPath(), "dist/models/robot_head.glb"));
    for (let i = 0; hasCad && i < 150; i++) {
      if (
        await win.webContents.executeJavaScript(
          "document.documentElement.dataset.modelReady==='yes'",
        )
      )
        break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const ready = await win.webContents.executeJavaScript(
      "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r({model:document.documentElement.dataset.modelReady, title:document.title,canvas:!!document.querySelector('canvas'), bridge:typeof window.studio?.send}))))",
    );
    const png = await win.webContents.capturePage();
    await fs.writeFile(
      path.join(app.getPath("userData"), "smoke.png"),
      png.toPNG(),
    );
    const interactions = smokeTools && smokeFiles
      ? await (await smokeTools).exercise(win, smokeFiles, () => dirty, hasCad) : [];
    console.log(
      JSON.stringify({
        interactions,
        electron: process.versions.electron,
        abi: process.versions.modules,
        serialPorts: devices.length,
        ready,
        errors,
      }),
    );
    app.exit(
      (hasCad ? ready.model === "yes" && ready.canvas : !ready.canvas) &&
        ready.bridge === "function" &&
        !errors.length
        ? 0
        : 1,
    );
  }
}
app
  .whenReady()
  .then(async () => {
    const root = path.join(app.getAppPath(), "dist");
    protocol.handle("studio", (req) => {
      const url = new URL(req.url),
        p = path.resolve(root, "." + decodeURIComponent(url.pathname));
      if (url.host !== "local" || !p.startsWith(root + path.sep))
        return new Response(null, { status: 403 });
      return net.fetch(pathToFileURL(p).href);
    });
    if (smokeTools)
      smokeFiles = await (await smokeTools).fixture(
        path.join(app.getPath("userData"), "fixtures"),
      );
    handlers();
    menu();
    await createWindow();
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
app.on("window-all-closed", () => app.quit());
