import { app, Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";

/** Native menu (macOS menu bar / Windows window menu). Each item sends a MenuAction to the
 *  renderer, which handles it exactly like the in-app menu bar. */
export interface Recent { path: string; name: string }

export function buildMenu(win: BrowserWindow, recent: Recent[] = []): Menu {
  const send = (action: string) => () => win.webContents.send("menu", action);
  const isMac = process.platform === "darwin";
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ label: app.name, submenu: [{ role: "about" }, { type: "separator" },
      { label: "Settings…", accelerator: "Cmd+,", click: send("options:open") }, { type: "separator" },
      { role: "hide" }, { role: "hideOthers" }, { type: "separator" }, { role: "quit" }] } as MenuItemConstructorOptions] : []),
    {
      label: "File",
      submenu: [
        { label: "New Case", accelerator: "CmdOrCtrl+N", click: send("case:new") },
        { label: "Open Case…", accelerator: "CmdOrCtrl+O", click: send("case:open") },
        {
          label: "Open Recent",
          enabled: recent.length > 0,
          submenu: recent.length ? recent.map((r) => ({ label: r.name, sublabel: r.path, click: send(`case:recent:${r.path}`) }))
            : [{ label: "No recent cases", enabled: false }],
        },
        { label: "Save Case", accelerator: "CmdOrCtrl+S", click: send("case:save") },
        { type: "separator" },
        { label: "Import Video…", accelerator: "CmdOrCtrl+Shift+O", click: send("file:import") },
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "Options",
      submenu: [{ label: isMac ? "Settings…" : "Options…", accelerator: "CmdOrCtrl+,", click: send("options:open") }],
    },
    {
      label: "Export",
      submenu: [
        { label: "Transcript as PDF…", accelerator: "CmdOrCtrl+E", click: send("export:pdf") },
        { label: "Transcript as Text (TXT)…", click: send("export:txt") },
        { type: "separator" },
        { label: "Clip Video…", accelerator: "CmdOrCtrl+Shift+E", click: send("export:clip-video") },
      ],
    },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ];
  return Menu.buildFromTemplate(template);
}
