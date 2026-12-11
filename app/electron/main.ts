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
import { audioCandidates } from "./audioPaths";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { fixture, exercise } from "./smoke";
import { randomUUID } from "node:crypto";
import { linkLegacyInstances, validateProject } from "../shared/model";
import { addressCommand, commandedAngles, endpoint, loadProfileData, mappingChanged, profileWarning, validProfile } from "../shared/hardware";
import { ProfileStore } from "./profileStore";
import type { Action, AudioFile } from "../shared/bridge";

const smoke = process.argv.includes("--studio-smoke");
let smokeFiles: Awaited<ReturnType<typeof fixture>> | null = null;
if (process.env.ROBOTHEAD_DEV_DATA && (!app.isPackaged || smoke)) {
  app.setPath("userData", process.env.ROBOTHEAD_DEV_DATA);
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
      label: "文件",
      submenu: [
        entry("新建工程", "new", "CmdOrCtrl+N"),
        entry("打开工程…", "open", "CmdOrCtrl+O"),
        entry("保存", "save", "CmdOrCtrl+S"),
        entry("另存为…", "saveAs", "CmdOrCtrl+Shift+S"),
        entry("导出 Arduino 程序…", "exportArduino", "CmdOrCtrl+E"),
        entry("导入音乐…", "music", "CmdOrCtrl+I"),
      ],
    },
    {
      label: "编辑",
      submenu: [
        entry("撤销", "undo", "CmdOrCtrl+Z"),
        entry("重做", "redo", "CmdOrCtrl+Shift+Z"),
        { type: "separator" },
        { role: "cut", label: "剪切" },
        { role: "copy", label: "复制" },
        { role: "paste", label: "粘贴" },
      ],
    },
    {
      label: "硬件",
      submenu: [
        entry("串口与驱动板", "hardware"),
        entry("电机校准", "calibrate"),
      ],
    },
    {
      label: "视图",
      submenu: [
        { role: "resetZoom", label: "实际大小" },
        { role: "zoomIn", label: "放大" },
        { role: "zoomOut", label: "缩小" },
        { role: "togglefullscreen", label: "全屏" },
      ],
    },
  ];
  if (process.platform === "darwin")
    items.unshift({
      label: app.name,
      submenu: [
        { role: "about", label: "关于 RobotHead Studio" },
        { role: "hide", label: "隐藏" },
        { role: "quit", label: "退出" },
      ],
    });
  Menu.setApplicationMenu(Menu.buildFromTemplate(items));
}
async function pick(name: string, extensions: string[]) {
  if (smokeFiles)
    return extensions.includes("wav") ? smokeFiles.audio : smokeFiles.project;
  const r = await dialog.showOpenDialog(win, {
    properties: ["openFile"],
    filters: [{ name, extensions }],
  });
  return r.canceled ? null : r.filePaths[0];
}
async function audioFile(p: string): Promise<AudioFile> {
  if (!audioExt.includes(path.extname(p).slice(1).toLowerCase()))
    throw Error("音频格式不受支持");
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
      buttons: ["继续编辑", "放弃更改"],
      defaultId: 0,
      cancelId: 0,
      message: "放弃尚未保存的工程或动作修改？",
    }) === 1
  );
}
function handlers() {
  const profiles = new ProfileStore(path.join(app.getPath("userData"), "hardware_profile.json"), saveJSON);
  let updatingProfile = false;
  async function updateProfile<T>(operation: () => Promise<T>) {
    if (updatingProfile) throw Error("请等待当前档案操作完成");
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
  ipcMain.handle("discard", confirmDiscard);
  ipcMain.on("dirty", (_, v) => {
    dirty = Boolean(v);
  });
  const projectPaths = new Set<string>();
  const audioPaths = new Set<string>();
  ipcMain.handle("project-open", async () => {
    const p = await pick("机器人动作工程", ["json"]);
    if (!p) return null;
    const project = linkLegacyInstances(
      validateProject(JSON.parse(await fs.readFile(p, "utf8"))),
    );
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
    return { path: p, project, audio };
  });
  ipcMain.handle(
    "project-save",
    async (_, data, as, targetPath: string | null) => {
      const project = validateProject(data);
      if (targetPath && !projectPaths.has(targetPath))
        throw Error("请先选择工程保存位置");
      const p =
        smokeFiles?.project ??
        (as || !targetPath
          ? (
              await dialog.showSaveDialog(win, {
                defaultPath: targetPath || project.name + ".json",
                filters: [{ name: "动作工程", extensions: ["json"] }],
              })
            ).filePath
          : targetPath);
      if (!p) return null;
      await saveJSON(p, project);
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
        throw Error("程序内容为空或超过 2 MB");
      // Arduino sketch names must start with a letter or digit and fit in 63 characters.
      const stem =
        String(suggestedName)
          .replace(/\.ino$/i, "")
          .replace(/[^a-z0-9_-]+/gi, "_")
          .replace(/^[^a-z0-9]+|[_-]+$/gi, "")
          .slice(0, 63) || "robot_head";
      const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem);
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: "导出 Arduino 程序",
        defaultPath: (reserved ? "robot_" : "") + stem + ".ino",
        filters: [{ name: "Arduino 草图", extensions: ["ino"] }],
      });
      if (canceled || !filePath) return null;
      if (confirmed() !== profile) throw Error("接线档案已更改，请重新导出。");
      if (!filePath.toLowerCase().endsWith(".ino"))
        throw Error("请使用 .ino 文件扩展名");
      await writeAtomic(filePath, content);
      return filePath;
    },
  );
  ipcMain.handle("audio", async () => {
    const p = await pick("音乐", audioExt);
    if (!p) return null;
    const file = await audioFile(p);
    audioPaths.add(file.path);
    return file;
  });
  ipcMain.handle("reload-audio", (_, p: string) => {
    if (!audioPaths.has(p)) throw Error("请重新选择工程音乐");
    return audioFile(p);
  });
  ipcMain.handle("profile", async (_, action, data) => {
    if (action === "load") return profiles.load();
    if (action === "import") {
      return updateProfile(async () => {
        const p = await pick("接线档案", ["json"]);
        if (!p) return null;
        const result = await profiles.import(p);
        if (result.needsReview && serial.connected) {
          try { await serial.send(["STOP"]); }
          catch { await serial.disconnect(); }
        }
        return result;
      });
    }
    const profile = validProfile(data);
    if (action === "remember") {
      return updateProfile(async () => {
        const previous = profiles.applied;
        const remap = serial.connected && (!previous || mappingChanged(previous, profile));
        try {
          if (remap) {
            await serial.send(["STOP"]);
            if (!previous || addressCommand(previous) !== addressCommand(profile))
              await serial.send([addressCommand(profile)]);
          }
          return await profiles.remember(profile);
        } catch (error) {
          if (remap) await serial.disconnect();
          throw error;
        }
      });
    }
    if (action !== "export") throw Error("未知档案操作");
    const p = (await dialog.showSaveDialog(win, {
      defaultPath: "hardware_profile.json",
      filters: [{ name: "接线档案", extensions: ["json"] }],
    })).filePath;
    if (p) await saveJSON(p, profile);
    return p ? loadProfileData(profile) : null;
  });
  ipcMain.handle("ports", () => serial.ports());
  ipcMain.handle("connect", async (_, device) => {
    const data = await profiles.load();
    await serial.connect(device, addressCommand(profiles.applied ?? data.profile));
  });
  ipcMain.handle("disconnect", () => serial.disconnect());
  ipcMain.handle("bench", (_, enabled) => serial.setBench(enabled === true));
  ipcMain.handle("send", (_, lines: string[]) => {
    if (!(lines.length === 1 && ["STOP", "PING"].includes(lines[0]))) {
      const profile = confirmed();
      if (lines[0]?.startsWith("ADDR,")) throw Error("请通过应用配置更改地址");
      if (lines[0]?.startsWith("HOME")) {
        const mask = Number(lines[0].split(",")[1] ?? 3);
        const angles = commandedAngles(lines);
        if (profile.servos.some(s => (mask & (1 << s.board)) && !(endpoint(s) in angles)))
          throw Error("归位缺少已映射舵机");
      }
    }
    return serial.send(lines);
  });
}
async function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 960,
    minWidth: 1030,
    minHeight: 720,
    backgroundColor: "#171b21",
    title: app.name,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.on("close", (e) => {
    if (dirty && !smoke && !confirmDiscard()) e.preventDefault();
  });
  const errors: string[] = [];
  if (smoke)
    win.webContents.on("console-message", (_e, level, message) => {
      if (level === 3) errors.push(message);
    });
  await win.loadURL("studio://local/index.html");
  if (smoke) {
    const devices = await serial.ports();
    for (let i = 0; i < 150; i++) {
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
    const interactions = smokeFiles ? await exercise(win, smokeFiles) : [];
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
      ready.model === "yes" &&
        ready.bridge === "function" &&
        ready.canvas &&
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
    if (smoke)
      smokeFiles = await fixture(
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
