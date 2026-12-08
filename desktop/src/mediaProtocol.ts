/**
 * media://local/<encoded absolute path>  ->  streams the local file to <video> with HTTP Range
 * support (needed for seeking in long videos), without copying it anywhere.
 */
import { protocol } from "electron";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

const TYPES: Record<string, string> = {
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
  ".mkv": "video/x-matroska", ".avi": "video/x-msvideo", ".mp3": "audio/mpeg", ".m4a": "audio/mp4",
  ".wav": "audio/wav", ".aac": "audio/aac", ".ogg": "audio/ogg",
};

export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: "media", privileges: { stream: true, supportFetchAPI: true, bypassCSP: true, standard: true, secure: true } },
  ]);
}

export function handleMedia(): void {
  protocol.handle("media", async (req) => {
    const file = decodeURIComponent(new URL(req.url).pathname.slice(1));
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(file);
    } catch {
      return new Response("Not found", { status: 404 });
    }
    const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    const range = req.headers.get("range");
    const m = range && /bytes=(\d*)-(\d*)/.exec(range);
    if (!m) {
      const body = Readable.toWeb(fs.createReadStream(file)) as ReadableStream;
      return new Response(body, { status: 200, headers: {
        "Content-Type": type, "Content-Length": String(stat.size), "Accept-Ranges": "bytes" } });
    }
    let start = m[1] ? Number(m[1]) : stat.size - Number(m[2]);
    let end = m[1] && m[2] ? Number(m[2]) : stat.size - 1;
    start = Math.max(0, start);
    end = Math.min(end, stat.size - 1);
    if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${stat.size}` } });
    const body = Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream;
    return new Response(body, { status: 206, headers: {
      "Content-Type": type, "Content-Length": String(end - start + 1), "Accept-Ranges": "bytes",
      "Content-Range": `bytes ${start}-${end}/${stat.size}` } });
  });
}
