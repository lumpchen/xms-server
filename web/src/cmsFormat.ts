import { getLang } from "./i18n";

const rtf = () => new Intl.RelativeTimeFormat(getLang() === "zh" ? "zh-CN" : "en", { numeric: "auto" });

/** Relative time from a unix timestamp in seconds (e.g. "2 hours ago"). */
export function timeAgo(ts: number): string {
  const diff = Math.round(ts - Date.now() / 1000);
  const abs = Math.abs(diff);
  if (abs < 60) return rtf().format(Math.round(diff), "second");
  if (abs < 3600) return rtf().format(Math.round(diff / 60), "minute");
  if (abs < 86400) return rtf().format(Math.round(diff / 3600), "hour");
  if (abs < 86400 * 30) return rtf().format(Math.round(diff / 86400), "day");
  if (abs < 86400 * 365) return rtf().format(Math.round(diff / (86400 * 30)), "month");
  return rtf().format(Math.round(diff / (86400 * 365)), "year");
}

const DOT_COLORS = ["#3b82f6", "#8b5cf6", "#f59e0b", "#10b981", "#ef4444", "#06b6d4", "#ec4899", "#84cc16"];

export function dotColor(index: number): string {
  return DOT_COLORS[((index % DOT_COLORS.length) + DOT_COLORS.length) % DOT_COLORS.length];
}

export function collectionColor(collections: { id: number }[], id: number | null | undefined): string {
  if (id == null) return "#94a3b8";
  const i = collections.findIndex((c) => c.id === id);
  return i >= 0 ? dotColor(i) : "#94a3b8";
}

export function tagColor(index: number): string {
  return DOT_COLORS[((index + 2) % DOT_COLORS.length + DOT_COLORS.length) % DOT_COLORS.length];
}

export function totalBytesLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

export function formatDate(ts: number): string {
  try {
    return new Date(ts * 1000).toLocaleDateString(getLang() === "zh" ? "zh-CN" : "en-US", { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return new Date(ts * 1000).toLocaleDateString();
  }
}
