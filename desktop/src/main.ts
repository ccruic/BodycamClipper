import { app, BrowserWindow, Menu, dialog, ipcMain, powerSaveBlocker, shell } from "electron";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { engineRunning, killNow, startEngine, stopEngine } from "./engine";
import { handleMedia, registerSchemes } from "./mediaProtocol";
import { buildMenu, type Recent } from "./menu";

const isDev = process.env.TE_DEV === "1";
registerSchemes();

let engine: Promise<string>;

// ── .case files opened from Explorer / Finder (double-click, or "Open with") ──
const caseArg = (argv: string[]) => argv.slice(1).find((a) => a.toLowerCase().endsWith(".case") && fs.existsSync(a)) ?? null;
let launchCase: string | null = caseArg(process.argv);     // picked up by the app once it has started
let ready = false;

function openCaseInApp(p: string) {
  const w = BrowserWindow.getAllWindows()[0];
  if (!w || !ready) { launchCase = p; return; }
  if (w.isMinimized()) w.restore();
  w.focus();
  w.webContents.send("menu", `case:recent:${p}`);
}

// The app was called "Transcript Editor" before. Where that settings folder exists (remembered Options),
// keep using it, so renaming the app loses nothing. New installs use "Bodycam Clipper".
const oldSettings = path.join(app.getPath("appData"), "Transcript Editor");
if (fs.existsSync(oldSettings)) app.setPath("userData", oldSettings);

// one copy of the app: opening a case while it's running goes to the running window
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on("second-instance", (_e, argv) => {
  const p = caseArg(argv);
  if (p) openCaseInApp(p);
  else { const w = BrowserWindow.getAllWindows()[0]; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } }
});
app.on("open-file", (e, p) => {               // macOS
  e.preventDefault();
  if (p.toLowerCase().endsWith(".case")) openCaseInApp(p);
});

// The gavel icon. Installed apps get it from the installer (desktop/build/icon.icns / .ico);
// when run from the project folder (start.sh), set it here so the Dock / taskbar show it too.
const devIcon = app.isPackaged ? undefined : path.join(__dirname, "../build/icon.png");

const VIDEO_EXT = ["mp4", "mov", "m4v", "mkv", "webm", "avi", "mp3", "wav", "m4a", "aac"];

async function createWindow() {
  const win = new BrowserWindow({
    width: 1600, height: 950, minWidth: 900, minHeight: 600,
    title: "Bodycam Clipper", backgroundColor: "#111111", icon: devIcon,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true },
  });
  Menu.setApplicationMenu(buildMenu(win));
  // Dropping a file must never navigate the window away from the app.
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  if (isDev) await win.loadURL(process.env.TE_RENDERER_URL ?? "http://localhost:5173");
  else await win.loadFile(path.join(__dirname, "../renderer/index.html"));
}

app.whenReady().then(async () => {
  if (devIcon && process.platform === "darwin") app.dock?.setIcon(devIcon);
  // The Mac app isn't notarized: once the user has allowed it to open, clear the "downloaded from
  // the internet" mark on the bundled engine too, so macOS doesn't block its Python and ffmpeg.
  if (app.isPackaged && process.platform === "darwin") {
    spawnSync("xattr", ["-dr", "com.apple.quarantine", process.resourcesPath], { timeout: 60_000 });
  }
  handleMedia();
  engine = startEngine();
  engine.catch((e) => console.error("[engine]", e));

  ipcMain.handle("engine-url", () => engine);
  ipcMain.handle("open-video", async () => {
    const r = await dialog.showOpenDialog({
      properties: ["openFile"], filters: [{ name: "Video or audio", extensions: VIDEO_EXT }],
    });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle("open-many", async () => {
    // files and folders together (macOS); folders are searched with their subfolders by the engine
    const r = await dialog.showOpenDialog({
      title: "Import Video",
      properties: ["openFile", "openDirectory", "multiSelections"],
      filters: [{ name: "Video or audio", extensions: VIDEO_EXT }],
    });
    return r.canceled ? [] : r.filePaths;
  });
  // keep the Mac from sleeping while the transcription queue runs
  let blocker: number | null = null;
  ipcMain.handle("keep-awake", (_e, on: boolean) => {
    if (on && blocker === null) blocker = powerSaveBlocker.start("prevent-app-suspension");
    if (!on && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
    return blocker !== null;
  });
  ipcMain.handle("save-dialog", async (_e, opts: { defaultName: string; filters: Electron.FileFilter[] }) => {
    const win = BrowserWindow.getFocusedWindow();
    const options = { defaultPath: opts.defaultName, filters: opts.filters };
    const r = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    return r.canceled ? null : r.filePath;
  });
  ipcMain.handle("show-item", (_e, p: string) => shell.showItemInFolder(p));
  ipcMain.handle("open-case", async () => {
    const win = BrowserWindow.getFocusedWindow();
    const options: Electron.OpenDialogOptions = { title: "Open Case", properties: ["openFile"], filters: [{ name: "Case", extensions: ["case"] }] };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle("open-folder", async (_e, title: string) => {
    const win = BrowserWindow.getFocusedWindow();
    const options: Electron.OpenDialogOptions = { title, properties: ["openDirectory"] };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return r.canceled ? null : r.filePaths[0];
  });
  // native question box: resolves to the index of the button clicked
  ipcMain.handle("ask", async (_e, o: { message: string; detail?: string; buttons: string[]; cancelId?: number; defaultId?: number }) => {
    const win = BrowserWindow.getFocusedWindow();
    const options: Electron.MessageBoxOptions = { type: "question", message: o.message, detail: o.detail, buttons: o.buttons,
      cancelId: o.cancelId, defaultId: o.defaultId ?? 0, noLink: true };
    const r = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    return r.response;
  });
  // the File menu's Open Recent list follows the engine's list of recent cases
  ipcMain.handle("set-recent", (e, recent: Recent[]) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win) Menu.setApplicationMenu(buildMenu(win, recent));
  });
  // window title shows the open case
  ipcMain.handle("launch-case", () => { const p = launchCase; launchCase = null; ready = true; return p; });
  ipcMain.handle("set-title", (e, title: string) => { BrowserWindow.fromWebContents(e.sender)?.setTitle(title); });

  await createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on("window-all-closed", () => app.quit());
// let the engine finish cleanly (it saves the open case) before the app exits
let stopping = false;
app.on("before-quit", (e) => {
  if (stopping || !engineRunning()) return;
  e.preventDefault();
  stopping = true;
  stopEngine().finally(() => app.quit());
});
process.on("exit", killNow);
