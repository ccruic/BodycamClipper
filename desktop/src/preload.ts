import { contextBridge, ipcRenderer, webUtils } from "electron";

// Shape must match frontend/src/lib/desktop.d.ts
contextBridge.exposeInMainWorld("desktop", {
  engineUrl: () => ipcRenderer.invoke("engine-url"),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  mediaUrl: (p: string) => `media://local/${encodeURIComponent(p)}`,
  openVideoDialog: () => ipcRenderer.invoke("open-video"),
  openManyDialog: () => ipcRenderer.invoke("open-many"),
  openCaseDialog: () => ipcRenderer.invoke("open-case"),
  openFolderDialog: (title: string) => ipcRenderer.invoke("open-folder", title),
  ask: (o: unknown) => ipcRenderer.invoke("ask", o),
  setRecent: (r: unknown) => ipcRenderer.invoke("set-recent", r),
  setTitle: (t: string) => ipcRenderer.invoke("set-title", t),
  launchCase: () => ipcRenderer.invoke("launch-case"),
  keepAwake: (on: boolean) => ipcRenderer.invoke("keep-awake", on),
  saveDialog: (opts: unknown) => ipcRenderer.invoke("save-dialog", opts),
  showItemInFolder: (p: string) => ipcRenderer.invoke("show-item", p),
  platform: process.platform,
  onMenu: (cb: (action: string) => void) => {
    const h = (_e: unknown, a: string) => cb(a);
    ipcRenderer.on("menu", h);
    return () => { ipcRenderer.off("menu", h); };
  },
});
