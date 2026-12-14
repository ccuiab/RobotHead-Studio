import { contextBridge, ipcRenderer } from "electron";
import type { StudioAPI } from "../shared/bridge";
function listen<T>(channel: string, cb: (v: T) => void) {
  const fn = (_: Electron.IpcRendererEvent, v: T) => cb(v);
  ipcRenderer.on(channel, fn);
  return () => {
    ipcRenderer.removeListener(channel, fn);
  };
}
const api: StudioAPI = {
  ...(process.platform === "win32" && { showAppMenu: () => ipcRenderer.send("show-app-menu") }),
  openProject: () => ipcRenderer.invoke("project-open"),
  saveProject: (p, as, path) => ipcRenderer.invoke("project-save", p, as, path),
  reloadAudio: (p) => ipcRenderer.invoke("reload-audio", p),
  exportArduino: (name, content) =>
    ipcRenderer.invoke("export-arduino", name, content),
  pickAudio: () => ipcRenderer.invoke("audio"),
  profile: (a, p) => ipcRenderer.invoke("profile", a, p),
  discard: () => ipcRenderer.invoke("discard"),
  dirty: (v) => ipcRenderer.send("dirty", v),
  ports: () => ipcRenderer.invoke("ports"),
  connect: (p) => ipcRenderer.invoke("connect", p),
  ping: () => ipcRenderer.invoke("ping"),
  disconnect: () => ipcRenderer.invoke("disconnect"),
  boards: (cb) => listen("boards", cb),
  commanded: (cb) => listen("commanded", cb),
  calibration: (cb) => listen("calibration", cb),
  calibrate: (request) => ipcRenderer.invoke("calibrate", request),
  home: (revision) => ipcRenderer.invoke("home", revision),
  send: (l) => ipcRenderer.invoke("send", l),
  menu: (cb) => listen("menu", cb),
  log: (cb) => listen("log", cb),
  emergency: (cb) => listen<string>("emergency", (s) => cb(s === "locked")),
  portStatus: (cb) => listen("port-status", cb),
};
contextBridge.exposeInMainWorld("studio", api);
