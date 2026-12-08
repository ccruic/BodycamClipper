// Bridge exposed by desktop/src/preload.ts via contextBridge.
export {};

declare global {
  interface Window {
    desktop: {
      engineUrl(): Promise<string>;                  // e.g. http://127.0.0.1:53817
      getPathForFile(file: File): string;            // webUtils.getPathForFile
      mediaUrl(path: string): string;                // media://local/<encoded path> for <video src>
      openVideoDialog(): Promise<string | null>;
      openManyDialog(): Promise<string[]>;           // files and/or folders, for the Collection
      openCaseDialog(): Promise<string | null>;      // a .case file
      openFolderDialog(title: string): Promise<string | null>;
      ask(o: { message: string; detail?: string; buttons: string[]; cancelId?: number; defaultId?: number }): Promise<number>;
      setRecent(recent: { path: string; name: string }[]): Promise<void>;   // File → Open Recent
      setTitle(title: string): Promise<void>;
      launchCase?(): Promise<string | null>;   // a .case file the app was opened with (Explorer/Finder)
      keepAwake(on: boolean): Promise<boolean>;      // stop the computer sleeping (queue running)
      saveDialog(opts: { defaultName: string; filters: { name: string; extensions: string[] }[] }): Promise<string | null>;
      showItemInFolder(path: string): Promise<void>;
      platform: string;
      onMenu(cb: (action: MenuAction) => void): () => void;  // native menu -> renderer
    };
  }
  type MenuAction =
    | "file:open" | "file:import" | "options:open"
    | "case:new" | "case:open" | "case:save" | `case:recent:${string}`
    | "export:pdf" | "export:txt"
    | "export:clip-video";
}
