/**
 * Starts and supervises the Python engine (backend/).
 *   development: <python> -m app.main --port <free port>, run from ../backend
 *                python = $TE_PYTHON, else ../backend/.venv, else ~/Desktop/bench/.venv-bench, else python3
 *   installed:   <resources>/python/python(.exe) -m app.main, run from <resources>/backend, with the
 *                AI models in <resources>/models and ffmpeg in <resources>/ffmpeg (see build/README.md)
 * Environment is passed through, so HF_TOKEN and TE_* overrides (e.g. fake engines) work.
 * The engine gets our process id and shuts itself down if the app disappears.
 */
import { app } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

let proc: ChildProcess | null = null;
let lastOutput: string[] = [];
let engineUrl: string | null = null;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

export function backendDir(): string {
  return process.env.TE_BACKEND_DIR ?? path.resolve(__dirname, "../../backend");
}

function findPython(): string {
  const candidates = [
    process.env.TE_PYTHON,
    path.join(backendDir(), ".venv/bin/python"),
    path.join(backendDir(), ".venv/Scripts/python.exe"),
    path.join(os.homedir(), "Desktop/bench/.venv-bench/bin/python"),
  ];
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  return process.platform === "win32" ? "python" : "python3";
}

const win = process.platform === "win32";

/** The engine bundled in an installed app: its own Python, the engine code, models and ffmpeg. */
function bundled(): { python: string; env: Record<string, string>; cwd: string } | null {
  const res = process.env.TE_RESOURCES ?? (app.isPackaged ? process.resourcesPath : "");
  if (!res) return null;
  const python = win ? path.join(res, "python", "python.exe") : path.join(res, "python", "bin", "python3");
  if (!fs.existsSync(python)) return null;
  const exe = (n: string) => path.join(res, "ffmpeg", win ? `${n}.exe` : n);
  return {
    python, cwd: path.join(res, "backend"),
    env: {
      TE_MODELS_DIR: path.join(res, "models"), TE_FFMPEG: exe("ffmpeg"), TE_FFPROBE: exe("ffprobe"),
      HF_HUB_OFFLINE: "1",            // the models are bundled: never download anything
      PYTHONNOUSERSITE: "1",          // ignore any Python packages installed on this PC
      PYTHONDONTWRITEBYTECODE: "1",
    },
  };
}

function command(port: number): { cmd: string; args: string[]; cwd: string; env: Record<string, string> } {
  const args = ["-m", "app.main", "--port", String(port), "--parent-pid", String(process.pid)];
  const b = bundled();
  if (b) return { cmd: b.python, args, cwd: b.cwd, env: b.env };
  return { cmd: findPython(), args, cwd: backendDir(), env: {} };
}

async function waitHealthy(url: string, timeoutMs: number): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (proc?.exitCode != null) throw new Error(`Engine exited (code ${proc.exitCode}).\n${lastOutput.join("")}`);
    try {
      const r = await fetch(`${url}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Engine did not start within ${timeoutMs / 1000}s.\n${lastOutput.join("")}`);
}

export async function startEngine(): Promise<string> {
  if (process.env.TE_ENGINE_URL) return process.env.TE_ENGINE_URL; // use an engine you started yourself
  const port = await freePort();
  const { cmd, args, cwd, env } = command(port);
  proc = spawn(cmd, args, { cwd, env: { ...process.env, ...env, PYTHONUNBUFFERED: "1" }, stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true });            // no console window on Windows
  const keep = (b: Buffer) => {
    const s = b.toString();
    process.stdout.write(`[engine] ${s}`);
    lastOutput = [...lastOutput, s].slice(-40);
  };
  proc.stdout?.on("data", keep);
  proc.stderr?.on("data", keep);
  proc.on("error", (e) => lastOutput.push(`Could not start ${cmd}: ${e.message}\n`));
  const url = `http://127.0.0.1:${port}`;
  engineUrl = url;
  // first start after installing can be slow (antivirus scans the AI libraries)
  await waitHealthy(url, app.isPackaged ? 300_000 : 60_000);
  return url;
}

export function engineRunning(): boolean {
  return !!proc && proc.exitCode == null;
}

/** Ask the engine to finish cleanly (it saves the open case and stops its workers), then make sure
 *  it's gone: on Windows killing a process leaves its children running, so kill the whole tree. */
export async function stopEngine(): Promise<void> {
  if (!proc || proc.exitCode != null) return;
  const p = proc;
  const exited = new Promise<void>((r) => p.once("exit", () => r()));
  try {
    if (engineUrl) await fetch(`${engineUrl}/api/shutdown`, { method: "POST", signal: AbortSignal.timeout(2000) });
  } catch { /* not answering: fall through to killing it */ }
  const timeout = new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 6000).unref());
  if ((await Promise.race([exited, timeout])) !== "timeout") return;
  killNow();
}

/** Last resort (also used on process exit, which can't wait). */
export function killNow(): void {
  if (!proc || proc.exitCode != null || proc.pid == null) return;
  if (win) spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { windowsHide: true });
  else proc.kill("SIGKILL");
}
