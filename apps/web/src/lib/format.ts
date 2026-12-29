import type { Message, Presence } from "./types";

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

export const clock = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function day(ts: number): string {
  const d = new Date(ts);
  if (sameDay(d, new Date())) return "Today";
  if (sameDay(d, daysAgo(1))) return "Yesterday";
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", ...(thisYear ? {} : { year: "numeric" }) });
}

export function listTime(ts: number): string {
  const d = new Date(ts);
  if (sameDay(d, new Date())) return clock(ts);
  if (sameDay(d, daysAgo(1))) return "Yesterday";
  if (d > daysAgo(6)) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function presenceText(p?: Presence): string {
  if (!p || (!p.online && !p.lastSeen)) return "";
  if (p.online) return "Online";
  const minutes = Math.floor((Date.now() - p.lastSeen!) / 60_000);
  if (minutes < 1) return "Last seen just now";
  if (minutes < 60) return `Last seen ${minutes} min ago`;
  return `Last seen ${listTime(p.lastSeen!)}`;
}

export function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export const duration = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

export function preview(m: Message | undefined): string {
  if (!m) return "";
  if (m.deleted) return "Message deleted";
  if (m.text) return m.text;
  if (m.file?.voice) return "Voice message";
  if (m.file?.mime.startsWith("image/")) return "Photo";
  if (m.file?.mime.startsWith("video/")) return "Video";
  return m.file?.name ?? "";
}
