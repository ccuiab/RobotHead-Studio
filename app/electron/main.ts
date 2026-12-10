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
import { SerialPort, ReadlineParser } from "serialport";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { fixture, exercise } from "./smoke";
import { randomUUID } from "node:crypto";
import { validateProject } from "../shared/model";
import { defaults, validProfile } from "../shared/hardware";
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
  projectPath = "",
  dirty = false,
  port: SerialPort | null = null;
let connecting = false,
  writing = false,
  emergency = false;
const audioExt = ["mp3", "wav", "ogg", "m4a"];
const emit = (event: string, value: string) => {
  if (win && !win.isDestroyed()) win.webContents.send(event, value);
};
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
async function saveJSON(p: string, obj: unknown) {
  const tmp = p + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(tmp, JSON.stringify(obj, null, 2));
    await fs.rename(tmp, p);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
function confirmDiscard() {
  return (
    dialog.showMessageBoxSync(win, {
      type: "question",
      buttons: ["继续编辑", "放弃更改"],
      defaultId: 0,
      cancelId: 0,
      message: "放弃尚未保存的工程更改？",
    }) === 1
  );
}
function handlers() {
  ipcMain.handle("discard", confirmDiscard);
  ipcMain.on("dirty", (_, v) => {
    dirty = Boolean(v);
  });
  ipcMain.handle("clear-path", () => {
    projectPath = "";
  });
  ipcMain.handle("project-open", async () => {
    const p = await pick("机器人动作工程", ["json"]);
    if (!p) return null;
    const project = validateProject(JSON.parse(await fs.readFile(p, "utf8")));
    let audio: AudioFile | null = null;
    if (project.audioPath) {
      for (const hint of [
        path.resolve(path.dirname(p), project.audioPath),
        path.join(path.dirname(p), path.win32.basename(project.audioPath)),
      ]) {
        try {
          audio = await audioFile(hint);
          break;
        } catch {
          /* Offer manual relinking in the workspace. */
        }
      }
    }
    projectPath = p;
    return { path: p, project, audio };
  });
  ipcMain.handle("project-save", async (_, data, as) => {
    const project = validateProject(data);
    const p =
      smokeFiles?.project ??
      (as || !projectPath
        ? (
            await dialog.showSaveDialog(win, {
              defaultPath: projectPath || project.name + ".json",
              filters: [{ name: "动作工程", extensions: ["json"] }],
            })
          ).filePath
        : projectPath);
    if (!p) return null;
    await saveJSON(p, project);
    projectPath = p;
    return p;
  });
  ipcMain.handle("audio", async () => {
    const p = await pick("音乐", audioExt);
    return p ? audioFile(p) : null;
  });
  const profilePath = path.join(
    app.getPath("userData"),
    "hardware_profile.json",
  );
  ipcMain.handle("profile", async (_, action, data) => {
    if (action === "load") {
      try {
        return validProfile(JSON.parse(await fs.readFile(profilePath, "utf8")));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return defaults();
        throw e;
      }
    }
    if (action === "import") {
      const p = await pick("接线档案", ["json"]);
      return p ? validProfile(JSON.parse(await fs.readFile(p, "utf8"))) : null;
    }
    const profile = validProfile(data);
    const p =
      action === "remember"
        ? profilePath
        : (
            await dialog.showSaveDialog(win, {
              defaultPath: "hardware_profile.json",
              filters: [{ name: "接线档案", extensions: ["json"] }],
            })
          ).filePath;
    if (p) await saveJSON(p, profile);
    return p ? profile : null;
  });
  ipcMain.handle("ports", async () =>
    (await SerialPort.list()).map((p) => p.path),
  );
  ipcMain.handle("connect", async (_, device: string, addresses: string) => {
    if (port || connecting) throw Error("已有串口连接");
    if (!/^ADDR,[0-9a-f]{1,2},[0-9a-f]{1,2}$/i.test(addresses))
      throw Error("地址格式错误");
    const next = new SerialPort({
      path: device,
      baudRate: 115200,
      autoOpen: false,
    });
    connecting = true;
    let identified = false;
    next.on("error", (e) => emit("log", "串口错误 · " + e.message));
    next.on("close", () => {
      if (port === next) {
        port = null;
        emit("port-status", "");
      }
    });
    next.pipe(new ReadlineParser({ delimiter: "\n" })).on("data", (s) => {
      const line = String(s).trim();
      if (/^PONG,B0:[01],B1:[01]$/.test(line)) identified = true;
      emit("log", "← " + line);
    });
    try {
      await new Promise<void>((ok, fail) =>
        next.open((e) => (e ? fail(e) : ok())),
      );
      port = next;
      emergency = false;
      // The Nano may reboot when DTR changes. Apply the profile after its first PONG.
      for (let attempt = 0; !identified && attempt < 15; attempt++) {
        if (port !== next || !next.isOpen) throw Error("串口已断开");
        await send(["PING"]);
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      if (!identified) throw Error("Nano 没有响应 PING，请检查串口和固件");
      await send([addresses, "PING"]);
      emit("port-status", device);
    } catch (error) {
      if (next.isOpen)
        await new Promise<void>((resolve) => next.close(() => resolve()));
      if (port === next) port = null;
      throw error;
    } finally {
      connecting = false;
    }
  });
  ipcMain.handle("disconnect", async () => {
    if (port?.isOpen) {
      const current = port;
      await new Promise<void>((ok, fail) =>
        current.close((e) => (e ? fail(e) : ok())),
      );
    }
  });
  ipcMain.handle("send", (_, lines: string[]) => send(lines));
}
async function send(lines: string[]) {
  const target = port;
  if (!target?.isOpen) throw Error("请先连接串口");
  if (
    !Array.isArray(lines) ||
    !lines.length ||
    lines.length > 24 ||
    lines.some(
      (l) =>
        typeof l !== "string" ||
        l.length > 140 ||
        !/^(PING|HOME|STOP|ADDR,[A-Fa-f\d]{1,2},[A-Fa-f\d]{1,2}|J,[01],\d{1,2},\d{1,3}|F,[01]:\d{1,2}=\d{1,3}(,\d{1,2}=\d{1,3})*)$/.test(
          l,
        ),
    )
  )
    throw Error("串口指令格式错误");
  if (lines[0] === "STOP") emergency = true;
  if (lines[0] === "HOME") emergency = false;
  const frame = lines.every((l) => l.startsWith("F,"));
  if (emergency && lines.some((l) => /^[JF],/.test(l)))
    throw Error("已急停，请先回中位");
  if (frame && writing) return;
  if (frame) writing = true;
  try {
    await new Promise<void>((ok, fail) =>
      target.write(lines.join("\n") + "\n", (e) => (e ? fail(e) : ok())),
    );
    emit("log", "→ " + lines.join("  "));
  } finally {
    if (frame) writing = false;
  }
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
    const devices = await SerialPort.list();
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
      "({model:document.documentElement.dataset.modelReady, title:document.title,canvas:!!document.querySelector('canvas'), bridge:typeof window.studio?.send})",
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
