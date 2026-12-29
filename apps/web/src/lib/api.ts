export const API_BASE = `${import.meta.env.VITE_API_URL ?? ""}/api`;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly reason?: string,
  ) {
    super(code);
  }
}

export class Api {
  constructor(private readonly token?: string) {}

  private async request(method: string, path: string, body?: BodyInit, json = false): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(API_BASE + path, {
        method,
        body,
        headers: {
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
          ...(json ? { "Content-Type": "application/json" } : {}),
        },
      });
    } catch {
      throw new ApiError(0, "OFFLINE");
    }
    if (res.ok) return res;
    const problem = (await res.json().catch(() => ({}))) as { message?: string; reason?: string };
    throw new ApiError(res.status, problem.message ?? (res.status >= 500 ? "OFFLINE" : "UNKNOWN"), problem.reason);
  }

  async json<T>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
    const res = await this.request(method, path, body === undefined ? undefined : JSON.stringify(body), body !== undefined);
    return (await res.json()) as T;
  }
  async upload(bytes: Uint8Array): Promise<string> {
    const res = await this.request("POST", "/files", bytes as BodyInit);
    return ((await res.json()) as { id: string }).id;
  }
  async download(id: string): Promise<Uint8Array> {
    const res = await this.request("GET", `/files/${encodeURIComponent(id)}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

const MESSAGES: Record<string, string> = {
  OFFLINE: "Can't reach the server. Check your connection and try again.",
  RATE_LIMITED: "Too many attempts. Wait a few minutes and try again.",
  USERNAME_TAKEN: "That username is taken. Try another.",
  WRONG_CREDENTIALS: "That username and password don't match.",
  WRONG_RECOVERY_KEY: "That recovery key doesn't belong to this username.",
  TOO_MANY_DEVICES: "You already have 6 devices. Remove one in Settings on another device first.",
  USER_NOT_FOUND: "No one here has that username. Check the spelling.",
  BLOCKED: "You can't message this person.",
  GROUP_FULL: "This group already has 64 people.",
  ADMINS_ONLY: "Only group admins can do that.",
  FILE_TOO_LARGE: "That file is over the 50 MB limit.",
  STORAGE_FULL: "You've reached your file limit. Older files clear after 30 days.",
  FILE_NOT_FOUND: "This file has expired from the server.",
  APPEAL_ALREADY_OPEN: "You've already sent a request. An admin will review it.",
  SIGN_IN_REQUIRED: "This device was signed out.",
  CHAT_NOT_FOUND: "You're no longer in this chat.",
};

export function explain(err: unknown): string {
  if (err instanceof ApiError) {
    if (MESSAGES[err.code]) return MESSAGES[err.code];
    if (err.code.startsWith("INVALID_INPUT")) return "Something in that form isn't valid. Check it and try again.";
    return "That didn't work. Try again.";
  }
  return err instanceof Error ? err.message : "That didn't work. Try again.";
}
