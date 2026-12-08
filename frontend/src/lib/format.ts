const pad = (n: number) => String(Math.floor(n)).padStart(2, "0");

/** 75 -> "01:15", 3675 -> "1:01:15" */
export const fmtTs = (s: number) =>
  (s >= 3600 ? `${Math.floor(s / 3600)}:` : "") + `${pad((s % 3600) / 60)}:${pad(s % 60)}`;

/** Safe in file names on macOS and Windows (no ":"). */
export const fileTs = (s: number) => fmtTs(s).replace(/:/g, ".");

export const fileStem = (p: string) => p.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, "");

export const fmtEta = (s: number | null) =>
  s == null ? "" : s < 60 ? "less than a minute left" : `about ${Math.round(s / 60)} min left`;

/** 4512 -> "1 h 15 min", 300 -> "5 min", 40 -> "40 s" */
export const fmtDuration = (s: number) =>
  s < 60 ? `${Math.round(s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;

/** Queue time left: "about 25 min left", "about 2 h 10 min left" */
export const fmtLeft = (s: number | null) =>
  s == null ? "" : s < 60 ? "less than a minute left" : `about ${fmtDuration(s)} left`;
