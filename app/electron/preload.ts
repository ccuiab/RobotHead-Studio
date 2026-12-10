import { contextBridge, ipcRenderer } from "electron";
import type { StudioAPI } from "../shared/bridge";
function listen<T>(channel: string, cb: (v: T) => void) {
  const fn = (_: Electron.IpcRendererEvent, v: T) => cb(v);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
}
const api: StudioAPI = {
  openProject: () => ipcRenderer.invoke("project-open"),
  saveProject: (p, as) => ipcRenderer.invoke("project-save", p, as),
  clearPath: () => ipcRenderer.invoke("clear-path"),
  pickAudio: () => ipcRenderer.invoke("audio"),
  profile: (a, p) => ipcRenderer.invoke("profile", a, p),
  discard: () => ipcRenderer.invoke("discard"),
  dirty: (v) => ipcRenderer.send("dirty", v),
  ports: () => ipcRenderer.invoke("ports"),
  connect: (p, a) => ipcRenderer.invoke("connect", p, a),
  disconnect: () => ipcRenderer.invoke("disconnect"),
  send: (l) => ipcRenderer.invoke("send", l),
  menu: (cb) => listen("menu", cb),
  log: (cb) => listen("log", cb),
  portStatus: (cb) => listen("port-status", cb),
};
contextBridge.exposeInMainWorld("studio", api);
