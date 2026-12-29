import { io, type Socket } from "socket.io-client";
import * as c from "@secure-chat/crypto";
import { Api, ApiError } from "./api";
import type { Account, CallSignal, Card, Chat, FileRef, Message, Payload, Person, Presence, SessionSet, Settings } from "./types";
import type { Changes, Vault } from "./vault";

type Delivery = {
  id: string;
  chatId: string;
  senderId: string;
  senderDevice: string;
  body: string;
  ts: number;
  env: c.Envelope;
};
type Received = Pick<Delivery, "id" | "chatId" | "senderId" | "ts">;
type ServerChat = { id: string; type: "direct" | "group"; members: { id: string; admin: boolean }[]; created: number };
type QueuedReceipt = { chatId: string; to: string; kind: "delivered" | "read"; ids: string[] };
type Me = Card & { showLastSeen: boolean; oneTimeKeys: number; blocked: string[]; accountKey: string };

const DAY = 86_400_000;
const MAX_SESSIONS = 4;

/** Owns all keys and messages. The UI reads its fields and re-renders when `version` changes. */
export class Engine {
  readonly me: Account;
  readonly device: c.DeviceSecrets;
  readonly people = new Map<string, Person>();
  readonly chats = new Map<string, Chat>();
  readonly messages = new Map<string, Message[]>();
  readonly typing = new Map<string, Map<string, number>>();
  connection: "connecting" | "online" | "offline" = "connecting";
  signedOut = false;
  version = 0;
  openChatId: string | null = null;
  onCall: ((from: string, chatId: string, signal: CallSignal) => void) | null = null;
  onMessage: ((chat: Chat, message: Message) => void) | null = null;

  readonly api: Api;
  private readonly sessions = new Map<string, SessionSet>();
  private readonly byId = new Map<string, Message>();
  private readonly fileUrls = new Map<string, Promise<string>>();
  /** Kept on disk until sent, so closing the app right after reading doesn't lose them. */
  private readonly receipts: Map<string, QueuedReceipt>;
  private readonly listeners = new Set<() => void>();
  private socket: Socket | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private ticker = 0;
  private receiptTimer = 0;
  private stopped = false;
  /** Your devices that already received your chat list. */
  private briefed: string[];
  /** Decrypted but not yet applied when the app last closed. A message can only be decrypted once, so these must not be lost. */
  private readonly inbox: { d: Received; payload: Payload }[] = [];

  private constructor(readonly vault: Vault, kv: Map<string, unknown>, messages: Message[]) {
    this.me = kv.get("account") as Account;
    this.device = kv.get("device") as c.DeviceSecrets;
    this.api = new Api(this.me.token);
    this.receipts = new Map((kv.get("receipts") as [string, QueuedReceipt][] | undefined) ?? []);
    this.briefed = (kv.get("briefed") as string[] | undefined) ?? [];
    for (const [key, value] of kv) {
      if (key.startsWith("person:")) this.people.set(key.slice(7), value as Person);
      if (key.startsWith("chat:")) this.chats.set(key.slice(5), value as Chat);
      if (key.startsWith("inbox:")) this.inbox.push(value as { d: Received; payload: Payload });
      if (key.startsWith("session:")) this.sessions.set(key.slice(8), value as SessionSet);
    }
    for (const m of messages.sort((a, b) => a.ts - b.ts)) this.place(m);
  }

  static async load(vault: Vault): Promise<Engine> {
    const kv = await vault.loadKv();
    if (!kv.has("account") || !kv.has("device")) throw new Error("This device's data is incomplete.");
    return new Engine(vault, kv, await vault.loadMessages<Message>());
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  private changed() {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  // --- lifecycle

  start() {
    this.socket = io(import.meta.env.VITE_API_URL ?? "", { auth: { token: this.me.token }, transports: ["websocket"] });
    this.socket.on("ready", () => {
      this.connection = "online";
      this.changed();
      void this.sync();
    });
    const lost = () => {
      if (this.connection === "offline") return;
      this.connection = "offline";
      this.changed();
    };
    this.socket.on("disconnect", lost);
    this.socket.on("connect_error", lost);
    this.socket.on("message", (d: Delivery) => void this.receive([d]));
    this.socket.on("changed", () => void this.refreshChats().catch(() => {}));
    this.socket.on("devices", () => void this.briefNewDevices().catch(() => {}));
    this.socket.on("presence", (p: Presence & { userId: string }) => {
      const person = this.people.get(p.userId);
      if (!person) return;
      person.presence = { online: p.online, lastSeen: p.lastSeen };
      this.changed();
    });
    this.socket.on("typing", (p: { chatId: string; userId: string; on: boolean }) => {
      const set = this.typing.get(p.chatId) ?? new Map<string, number>();
      if (p.on) set.set(p.userId, Date.now() + 6000);
      else set.delete(p.userId);
      this.typing.set(p.chatId, set);
      this.changed();
    });
    this.socket.on("signed-out", () => {
      this.signedOut = true;
      this.stop();
      this.changed();
    });
    this.ticker = window.setInterval(() => this.tick(), 1000);
  }

  stop() {
    this.stopped = true;
    this.socket?.close();
    clearInterval(this.ticker);
    clearTimeout(this.receiptTimer);
  }

  private async sync() {
    try {
      for (const { d, payload } of this.inbox.splice(0)) await this.finish(d, payload);
      const me = await this.api.json<Me>("GET", "/me");
      if (me.accountKey !== this.device.accountKey) return;
      Object.assign(this.me, { name: me.name, about: me.about, avatar: me.avatar, showLastSeen: me.showLastSeen, blocked: me.blocked });
      await this.vault.commit({ kv: { account: this.me } });
      await this.refreshChats();
      for (;;) {
        const pending = await this.api.json<Delivery[]>("GET", "/messages/pending");
        if (pending.length === 0) break;
        await this.receive(pending);
        if (pending.length < 200) break;
      }
      void this.flushReceipts();
      await this.maintainKeys(me.oneTimeKeys);
      await this.briefNewDevices();
      for (const m of [...this.byId.values()]) if (m.status === "sending") void this.transmit(m);
    } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
    }
  }

  /** Tells a newly approved device which chats you've accepted, what groups are called, and whom you've verified. */
  private async briefNewDevices() {
    const devices = await this.lock(() => this.loadDevices(this.me.userId));
    const others = devices.map((d) => d.id).filter((id) => id !== this.device.id);
    const fresh = others.filter((id) => !this.briefed.includes(id));
    const known = [...this.chats.values()].filter((chat) => chat.accepted && !chat.gone);
    if (fresh.length === 0 || known.length === 0) return;
    this.briefed = others;
    for (const chat of known) {
      const { accepted, title, timer, muted, onTop, archived } = chat;
      const p = this.peer(chat);
      const peer = p?.key && !p.keyChanged ? { key: p.key, verified: p.verified } : undefined;
      await this.post(chat.id, { t: "sync", chat: { accepted, title, timer, muted, onTop, archived }, ...(peer ? { peer } : {}) }, { to: [] });
    }
    await this.vault.commit({ kv: { briefed: others } });
  }

  private maintainKeys(remaining: number) {
    return this.lock(async () => {
      const rotate = Date.now() - this.device.rotatedAt > 7 * DAY;
      if (!rotate && remaining >= 20) return;
      if (rotate) c.rotateSignedKeys(this.device);
      const otks = remaining < 20 ? c.makeOneTimeKeys(this.device, 50) : [];
      const ids = Object.keys(this.device.otks).map(Number).sort((a, b) => a - b);
      for (const id of ids.slice(0, Math.max(0, ids.length - 400))) delete this.device.otks[id];
      await this.vault.commit({ kv: { device: this.device } });
      await this.api.json("PUT", "/me/keys", { ...(rotate ? c.publicSignedKeys(this.device) : {}), otks });
    });
  }

  /** Runs key operations one at a time. Ratchet state must never be used by two tasks at once. */
  private lock<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => {});
    return run;
  }

  private tick() {
    const now = Date.now();
    let dirty = false;
    const expired = [...this.byId.values()].filter((m) => m.expireAt && m.expireAt <= now);
    if (expired.length) void this.removeMessages(expired);
    for (const set of this.typing.values()) {
      for (const [id, until] of set) if (until < now) dirty = set.delete(id) || dirty;
    }
    if (dirty) this.changed();
  }

  // --- local state helpers

  private place(m: Message) {
    const old = this.byId.get(m.id);
    this.byId.set(m.id, m);
    const list = (this.messages.get(m.chatId) ?? []).filter((x) => x !== old);
    let i = list.length;
    while (i > 0 && list[i - 1].ts > m.ts) i--;
    list.splice(i, 0, m);
    this.messages.set(m.chatId, list);
  }
  private async save(m: Message, extra: Changes = {}) {
    this.place(m);
    await this.vault.commit({ ...extra, messages: [m] });
    this.changed();
  }
  private async patch(m: Message, change: Partial<Message>) {
    const current = this.byId.get(m.id);
    if (current) await this.save({ ...current, ...change });
  }
  async updateChat(id: string, change: Partial<Chat>) {
    const chat = this.chats.get(id);
    if (!chat) return;
    const next = { ...chat, ...change };
    this.chats.set(id, next);
    this.changed();
    await this.vault.commit({ kv: { [`chat:${id}`]: next } });
  }
  private notice(chatId: string, text: string, kind: "info" | "key" = "info", ts = Date.now()) {
    return this.save({
      id: crypto.randomUUID(), chatId, from: "", ts, text, notice: kind,
      reactions: {}, status: "sent", delivered: [], read: [], seen: true,
    });
  }
  async removeMessages(list: Message[]) {
    for (const m of list) {
      this.byId.delete(m.id);
      this.messages.set(m.chatId, (this.messages.get(m.chatId) ?? []).filter((x) => x.id !== m.id));
      if (m.file) {
        void this.fileUrls.get(m.file.id)?.then((url) => URL.revokeObjectURL(url), () => {});
        this.fileUrls.delete(m.file.id);
      }
    }
    this.changed();
    await this.vault.commit({ deleteMessages: list.map((m) => m.id), deleteFiles: list.flatMap((m) => (m.file ? [m.file.id] : [])) });
  }
  message(id: string | null | undefined) {
    return id ? this.byId.get(id) : undefined;
  }
  name(userId: string) {
    return userId === this.me.userId ? "You" : (this.people.get(userId)?.name ?? "Someone");
  }
  peer(chat: Chat): Person | undefined {
    const id = chat.type === "direct" ? chat.members.find((m) => m.id !== this.me.userId)?.id : undefined;
    return id ? this.people.get(id) : undefined;
  }
  title(chat: Chat): string {
    if (chat.type === "direct") return this.peer(chat)?.name ?? "Deleted account";
    if (chat.title) return chat.title;
    return chat.members.filter((m) => m.id !== this.me.userId).map((m) => this.name(m.id).split(" ")[0]).join(", ") || "Group";
  }
  unread(chatId: string) {
    return (this.messages.get(chatId) ?? []).filter((m) => !m.seen && !m.notice).length;
  }

  // --- chats and people

  async refreshChats() {
    if (this.stopped) return;
    const { chats, people } = await this.api.json<{ chats: ServerChat[]; people: (Card & { presence: Presence })[] }>("GET", "/chats");
    const kv: Record<string, unknown> = {};
    for (const p of people) {
      const old = this.people.get(p.id);
      const next: Person = { ...(old ?? { key: null, verified: false, keyChanged: false, devices: null }), ...p };
      this.people.set(p.id, next);
      kv[`person:${p.id}`] = next;
    }
    const notices: [string, string][] = [];
    for (const s of chats) {
      const old = this.chats.get(s.id);
      if (old && old.type === "group") {
        // A server could quietly add someone to a group. Every membership change is therefore shown in the chat.
        const before = new Set(old.members.map((m) => m.id));
        const now = new Set(s.members.map((m) => m.id));
        for (const id of now) if (!before.has(id)) notices.push([s.id, `${this.name(id)} joined the group`]);
        for (const id of before) if (!now.has(id)) notices.push([s.id, `${this.name(id)} left the group`]);
      }
      const next: Chat = old
        ? { ...old, members: s.members, gone: false }
        : {
            ...s, title: "", timer: 0, pinned: null, muted: false, onTop: false, archived: false,
            accepted: false, hidden: false, gone: false, eraseAskedBy: null, draft: "",
          };
      this.chats.set(s.id, next);
      kv[`chat:${s.id}`] = next;
    }
    const live = new Set(chats.map((s) => s.id));
    for (const [id, chat] of this.chats) {
      if (live.has(id) || chat.gone) continue;
      const next = { ...chat, gone: true };
      this.chats.set(id, next);
      kv[`chat:${id}`] = next;
      if (this.messages.get(id)?.length) {
        notices.push([id, chat.type === "group" ? "You're no longer in this group" : "This account no longer exists"]);
      }
    }
    await this.vault.commit({ kv });
    for (const [id, text] of notices) await this.notice(id, text);
    this.changed();
  }

  lookup(username: string) {
    return this.api.json<Card>("GET", `/users/lookup?username=${encodeURIComponent(username.replace(/^@/, ""))}`);
  }
  async startDirect(userId: string): Promise<string> {
    const chat = await this.api.json<ServerChat>("POST", "/chats", { type: "direct", userId });
    await this.refreshChats();
    await this.updateChat(chat.id, { accepted: true, hidden: false });
    return chat.id;
  }
  async startGroup(title: string, memberIds: string[]): Promise<string> {
    const chat = await this.api.json<ServerChat>("POST", "/chats", { type: "group", memberIds });
    await this.refreshChats();
    await this.updateChat(chat.id, { accepted: true });
    await this.setTitle(chat.id, title);
    return chat.id;
  }
  async setTitle(chatId: string, title: string) {
    await this.post(chatId, { t: "title", title });
    await this.updateChat(chatId, { title });
  }
  async addMember(chatId: string, userId: string) {
    await this.api.json("POST", `/chats/${chatId}/members`, { userId });
    await this.refreshChats();
    // The server doesn't know the group's name or timer, so tell the newcomer directly.
    const chat = this.chats.get(chatId)!;
    if (chat.title) await this.post(chatId, { t: "title", title: chat.title });
    if (chat.timer) await this.post(chatId, { t: "timer", seconds: chat.timer });
  }
  async removeMember(chatId: string, userId: string) {
    await this.api.json("DELETE", `/chats/${chatId}/members/${userId}`);
    await this.refreshChats();
  }
  async setBlocked(userId: string, blocked: boolean) {
    await this.api.json(blocked ? "POST" : "DELETE", `/users/${userId}/block`);
    this.me.blocked = blocked ? [...new Set([...this.me.blocked, userId])] : this.me.blocked.filter((id) => id !== userId);
    await this.vault.commit({ kv: { account: this.me } });
    this.changed();
  }
  async updateProfile(change: Partial<Pick<Account, "name" | "about" | "avatar" | "showLastSeen">>) {
    await this.api.json("PATCH", "/me", change);
    Object.assign(this.me, change);
    await this.vault.commit({ kv: { account: this.me } });
    this.changed();
  }
  async updateSettings(change: Partial<Settings>) {
    this.me.settings = { ...this.me.settings, ...change };
    await this.vault.commit({ kv: { account: this.me } });
    this.changed();
  }

  // --- trust

  private async savePerson(p: Person) {
    this.people.set(p.id, p);
    await this.vault.commit({ kv: { [`person:${p.id}`]: p } });
    this.changed();
  }

  /** Trust on first use, then alert on any change. */
  private async trust(userId: string, accountKey: string) {
    const p = this.people.get(userId);
    if (!p || p.key === accountKey) return;
    if (p.key === null) {
      await this.savePerson({ ...p, key: accountKey });
      return;
    }
    const oldKey = p.key;
    await this.savePerson({ ...p, key: accountKey, verified: false, keyChanged: true, devices: null });
    const stale = [...this.sessions].filter(([, s]) => s.account === oldKey).map(([id]) => id);
    for (const id of stale) this.sessions.delete(id);
    await this.vault.commit({ deleteKv: stale.map((id) => `session:${id}`) });
    for (const chat of this.chats.values()) {
      if (chat.members.some((m) => m.id === userId) && (chat.type === "group" || this.messages.get(chat.id)?.length)) {
        await this.notice(chat.id, `${p.name}'s security key changed`, "key");
      }
    }
  }
  async acknowledgeKey(userId: string) {
    const p = this.people.get(userId);
    if (p) await this.savePerson({ ...p, keyChanged: false });
  }
  async setVerified(userId: string, verified: boolean) {
    const p = this.people.get(userId);
    if (p) await this.savePerson({ ...p, verified, keyChanged: verified ? false : p.keyChanged });
  }
  private safetyCache = new Map<string, string>();
  safetyNumber(p: Person): string | null {
    if (!p.key) return null;
    let value = this.safetyCache.get(p.key);
    if (!value) {
      value = c.safetyNumber({ id: this.me.userId, key: this.device.accountKey }, { id: p.id, key: p.key });
      this.safetyCache.set(p.key, value);
    }
    return value;
  }
  async ensureKey(userId: string) {
    if (!this.people.get(userId)?.key) await this.lock(() => this.loadDevices(userId));
  }

  private myDevices: c.DeviceIdentity[] | null = null;

  /** Fetches a person's devices and refuses any the person's own account key didn't certify. */
  private async loadDevices(userId: string): Promise<c.DeviceIdentity[]> {
    const { accountKey, devices } = await this.api.json<{ accountKey: string; devices: c.DeviceIdentity[] }>("GET", `/users/${userId}/keys`);
    const mine = userId === this.me.userId;
    if (mine && accountKey !== this.device.accountKey) throw new Error("Your account's security key changed on another device. Sign in again.");
    if (devices.some((d) => !c.verifyDevice(d, accountKey))) {
      throw new Error(`Not sent. The server listed a device for ${this.name(userId)} that they never approved.`);
    }
    if (mine) {
      this.myDevices = devices;
      return devices;
    }
    await this.trust(userId, accountKey);
    await this.savePerson({ ...this.people.get(userId)!, devices });
    return devices;
  }
  private async devicesOf(userId: string): Promise<c.DeviceIdentity[]> {
    const known = userId === this.me.userId ? this.myDevices : this.people.get(userId)?.devices;
    return known ?? this.loadDevices(userId);
  }

  // --- sending

  private async post(chatId: string, payload: Payload, opts: { id?: string; to?: string[]; ttl?: number } = {}): Promise<number> {
    const chat = this.chats.get(chatId);
    if (!chat || chat.gone) throw new Error("You're no longer in this chat.");
    const id = opts.id ?? crypto.randomUUID();
    const members = chat.members.map((m) => m.id).filter((u) => u === this.me.userId || !opts.to || opts.to.includes(u));
    for (let attempt = 0; ; attempt++) {
      const request = await this.lock(async () => {
        const targets: { user: string; device: string }[] = [];
        for (const user of members) {
          for (const d of await this.devicesOf(user)) if (d.id !== this.device.id) targets.push({ user, device: d.id });
        }
        const peer = this.peer(chat);
        if (peer?.keyChanged && members.includes(peer.id)) throw new Error(`${peer.name}'s security key changed. Review it before sending.`);
        for (const user of members) {
          const missing = targets.filter((t) => t.user === user && !this.sessions.get(t.device)?.list.length).map((t) => t.device);
          if (missing.length === 0) continue;
          const account = user === this.me.userId ? this.device.accountKey : this.people.get(user)!.key!;
          const bundles = await this.api.json<c.Bundle[]>("POST", `/users/${user}/claim`, { deviceIds: missing });
          for (const b of bundles) this.sessions.set(b.id, { account, list: [c.startSession(this.device, b, account)] });
        }
        const { body, secret } = c.sealContent(payload, { chatId, messageId: id, senderDevice: this.device.id });
        const keys: Record<string, c.Envelope> = {};
        const kv: Record<string, unknown> = {};
        for (const { device } of targets) {
          const set = this.sessions.get(device);
          if (!set?.list.length) continue; // device vanished; the server will answer DEVICES_CHANGED
          keys[device] = c.encrypt(set.list[0], secret);
          kv[`session:${device}`] = set;
        }
        // Saved before sending: a crash may lose a message, but can never reuse a key.
        await this.vault.commit({ kv });
        return { id, chatId, body, keys, ...(opts.to ? { to: opts.to } : {}), ...(opts.ttl ? { ttl: opts.ttl } : {}) };
      });
      try {
        return (await this.api.json<{ ts: number }>("POST", "/messages", request)).ts;
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== "DEVICES_CHANGED" || attempt >= 3) throw err;
        await this.refreshChats();
        await this.lock(async () => {
          for (const user of members) await this.loadDevices(user);
        });
      }
    }
  }

  async send(chatId: string, text: string, opts: { reply?: string; file?: FileRef } = {}) {
    const chat = this.chats.get(chatId)!;
    if (!chat.accepted || chat.hidden) await this.updateChat(chatId, { accepted: true, hidden: false });
    const message: Message = {
      id: crypto.randomUUID(), chatId, from: this.me.userId, ts: Date.now(), text,
      ...(opts.file ? { file: opts.file } : {}), ...(opts.reply ? { reply: opts.reply } : {}), ...(chat.timer ? { ttl: chat.timer } : {}),
      reactions: {}, status: "sending", delivered: [], read: [], seen: true,
    };
    await this.save(message);
    await this.transmit(message);
  }
  private readonly inTransit = new Set<string>();
  private async transmit(m: Message) {
    if (this.inTransit.has(m.id)) return;
    this.inTransit.add(m.id);
    try {
      const { text, file, reply, ttl } = m;
      const ts = await this.post(m.chatId, { t: "msg", text, ...(file ? { file } : {}), ...(reply ? { reply } : {}), ...(ttl ? { ttl } : {}) }, { id: m.id });
      await this.patch(m, { status: "sent", ts, ...(ttl ? { expireAt: ts + ttl * 1000 } : {}) });
    } catch (err) {
      const offline = err instanceof ApiError && (err.code === "OFFLINE" || err.code === "RATE_LIMITED");
      if (!offline) {
        await this.patch(m, { status: "failed" });
        throw err;
      }
      // Stays "sending"; sync() retries when the connection returns.
    } finally {
      this.inTransit.delete(m.id);
    }
  }
  async retry(m: Message) {
    await this.patch(m, { status: "sending" });
    await this.transmit(this.byId.get(m.id)!);
  }
  async sendFile(chatId: string, bytes: Uint8Array, info: Omit<FileRef, "id" | "key" | "size">, text = "", reply?: string) {
    const { sealed, key } = c.sealFile(bytes);
    const id = await this.api.upload(sealed);
    await this.vault.putFile(id, bytes);
    await this.send(chatId, text, { reply, file: { ...info, id, key, size: bytes.length } });
  }
  async edit(m: Message, text: string) {
    await this.post(m.chatId, { t: "edit", id: m.id, text });
    await this.patch(m, { text, edited: true });
  }
  async deleteForEveryone(m: Message) {
    await this.post(m.chatId, { t: "delete", id: m.id });
    await this.markDeleted(m);
  }
  private async markDeleted(m: Message) {
    if (m.file) await this.vault.commit({ deleteFiles: [m.file.id] });
    await this.patch(m, { deleted: true, text: "", file: undefined, reactions: {}, reply: undefined });
  }
  async react(m: Message, emoji: string) {
    const next = m.reactions[this.me.userId] === emoji ? null : emoji;
    await this.applyReaction(m, this.me.userId, next);
    await this.post(m.chatId, { t: "react", id: m.id, emoji: next });
  }
  private applyReaction(m: Message, userId: string, emoji: string | null) {
    const reactions = { ...(this.byId.get(m.id) ?? m).reactions };
    if (emoji) reactions[userId] = emoji;
    else delete reactions[userId];
    return this.patch(m, { reactions });
  }
  async pin(chatId: string, id: string | null) {
    await this.post(chatId, { t: "pin", id });
    await this.updateChat(chatId, { pinned: id });
  }
  async setTimer(chatId: string, seconds: number) {
    await this.post(chatId, { t: "timer", seconds });
    await this.updateChat(chatId, { timer: seconds });
    await this.notice(chatId, timerNotice("You", seconds));
  }
  async erase(chatId: string, op: "ask" | "yes" | "no") {
    await this.post(chatId, { t: "erase", op });
    if (op === "ask") await this.updateChat(chatId, { eraseAskedBy: this.me.userId });
    else await this.finishErase(chatId, op, "You");
  }
  private async finishErase(chatId: string, op: "yes" | "no", who: string) {
    await this.updateChat(chatId, { eraseAskedBy: null, ...(op === "yes" ? { pinned: null } : {}) });
    if (op === "yes") await this.clear(chatId);
    await this.notice(chatId, op === "yes" ? "This chat was erased for both of you" : `${who} kept the chat history`);
  }
  async clear(chatId: string) {
    await this.removeMessages([...(this.messages.get(chatId) ?? [])]);
  }
  async deleteChat(chatId: string) {
    const chat = this.chats.get(chatId)!;
    if (chat.type === "group" && !chat.gone) await this.removeMember(chatId, this.me.userId);
    await this.clear(chatId);
    await this.updateChat(chatId, { hidden: true, accepted: false, draft: "", pinned: null });
  }
  signal(chatId: string, signal: CallSignal, to: string[]) {
    return this.post(chatId, signal, { ttl: 45, to });
  }
  sendTyping(chatId: string, on: boolean) {
    if (this.me.settings.typing && this.chats.get(chatId)?.accepted) this.socket?.volatile.emit("typing", { chatId, on });
  }

  // --- receipts

  async markRead(chatId: string) {
    const chat = this.chats.get(chatId);
    const fresh = (this.messages.get(chatId) ?? []).filter((m) => !m.seen);
    if (!chat?.accepted || fresh.length === 0) return;
    const now = Date.now();
    const next = fresh.map((m) => ({ ...m, seen: true, ...(m.ttl ? { expireAt: now + m.ttl * 1000 } : {}) }));
    for (const m of next) this.place(m);
    this.changed();
    await this.vault.commit({ messages: next });
    for (const m of next) if (m.from !== this.me.userId) this.queueReceipt(chatId, m.from, "read", m.id);
  }
  private queueReceipt(chatId: string, to: string, kind: "delivered" | "read", id: string) {
    const key = `${chatId}:${to}:${kind}`;
    const entry = this.receipts.get(key) ?? { chatId, to, kind, ids: [] };
    entry.ids.push(id);
    this.receipts.set(key, entry);
    void this.saveReceipts();
    clearTimeout(this.receiptTimer);
    this.receiptTimer = window.setTimeout(() => void this.flushReceipts(), 250);
  }
  private saveReceipts() {
    return this.vault.commit({ kv: { receipts: [...this.receipts] } });
  }
  private async flushReceipts() {
    for (const [key, r] of [...this.receipts]) {
      const ids = r.ids.slice(0, 500);
      const chat = this.chats.get(r.chatId);
      if (chat?.accepted && !chat.gone && !this.people.get(r.to)?.keyChanged) {
        // With read receipts off, only your own other devices hear about it.
        const to = r.kind === "read" && !this.me.settings.readReceipts ? [] : [r.to];
        try {
          await this.post(r.chatId, { t: "receipt", kind: r.kind, ids }, { to });
        } catch (err) {
          if (err instanceof ApiError && (err.code === "OFFLINE" || err.code === "RATE_LIMITED")) continue; // retried by sync()
        }
      }
      // More may have been queued while this was sending.
      const rest = (this.receipts.get(key)?.ids ?? []).filter((id) => !ids.includes(id));
      if (rest.length) this.receipts.set(key, { ...r, ids: rest });
      else this.receipts.delete(key);
    }
    await this.saveReceipts();
  }

  // --- receiving

  private async receive(deliveries: Delivery[]) {
    if (deliveries.some((d) => !this.chats.has(d.chatId) || (d.senderId !== this.me.userId && !this.people.has(d.senderId)))) {
      await this.refreshChats().catch(() => {});
    }
    const done: string[] = [];
    for (const d of deliveries) {
      if (this.stopped) return;
      const payload = await this.lock(() => this.open(d));
      if (payload) await this.finish(d, payload);
      done.push(d.id);
    }
    if (done.length) await this.api.json("POST", "/messages/ack", { ids: done }).catch(() => {});
  }

  private async finish(d: Received, payload: Payload) {
    try {
      if (!this.byId.has(d.id)) await this.apply(d, payload);
    } catch (err) {
      console.error("Couldn't apply message", err);
    }
    await this.vault.commit({ deleteKv: [`inbox:${d.id}`] });
  }

  private async open(d: Delivery): Promise<Payload | null> {
    if (this.byId.has(d.id)) return null;
    const chat = this.chats.get(d.chatId);
    if (!chat || !chat.members.some((m) => m.id === d.senderId)) return null;
    const { env } = d;
    let set = this.sessions.get(d.senderDevice);
    let session = set?.list.find((s) => s.sid === env.sid);
    let usedOneTimeKey: number | undefined;
    try {
      if (!session) {
        if (!env.x || env.x.from.id !== d.senderDevice) throw new c.SessionError("Unknown session");
        session = c.acceptSession(this.device, env.x);
        usedOneTimeKey = env.x.otk;
      }
      const opened = c.decrypt(session, env);
      const payload = c.openContent(d.body, opened.plaintext, { chatId: d.chatId, messageId: d.id, senderDevice: d.senderDevice }) as Payload;
      if (env.x && !set?.list.some((s) => s.sid === env.sid)) {
        if (d.senderId === this.me.userId) {
          if (env.x.account !== this.device.accountKey) throw new c.SessionError("Not one of your devices");
        } else {
          await this.trust(d.senderId, env.x.account);
        }
        set = this.sessions.get(d.senderDevice);
        if (set?.account !== env.x.account) set = { account: env.x.account, list: [] };
      }
      // The device must belong to the account the server claims sent this.
      const expected = d.senderId === this.me.userId ? this.device.accountKey : this.people.get(d.senderId)?.key;
      if (!set || set.account !== expected) throw new c.SessionError("Sender doesn't match this session");
      if (usedOneTimeKey !== undefined) delete this.device.otks[usedOneTimeKey];
      const list = [opened.session, ...set.list.filter((s) => s.sid !== env.sid)].slice(0, MAX_SESSIONS);
      const next = { ...set, list };
      this.sessions.set(d.senderDevice, next);
      await this.vault.commit({
        kv: {
          [`session:${d.senderDevice}`]: next,
          [`inbox:${d.id}`]: { d: { id: d.id, chatId: d.chatId, senderId: d.senderId, ts: d.ts }, payload },
          ...(usedOneTimeKey !== undefined ? { device: this.device } : {}),
        },
      });
      return payload;
    } catch (err) {
      const replay = err instanceof c.SessionError && err.message === "Message was already opened";
      if (!replay) {
        console.warn("Couldn't decrypt a message:", err);
        await this.notice(d.chatId, `A message from ${this.name(d.senderId)} couldn't be decrypted. Ask them to send it again.`, "info", d.ts);
        // Start the next message with a fresh handshake.
        if (this.sessions.delete(d.senderDevice)) await this.vault.commit({ deleteKv: [`session:${d.senderDevice}`] });
      }
      return null;
    }
  }

  private async apply(d: Received, p: Payload) {
    const chat = this.chats.get(d.chatId)!;
    const mine = d.senderId === this.me.userId;
    /** Edits and deletions only count when they come from the message's author. */
    const authored = (id: string) => {
      const m = this.byId.get(id);
      return m && m.chatId === d.chatId && m.from === d.senderId ? m : undefined;
    };
    const inChat = (id: string) => {
      const m = this.byId.get(id);
      return m?.chatId === d.chatId ? m : undefined;
    };
    switch (p.t) {
      case "msg": {
        const message: Message = {
          id: d.id, chatId: d.chatId, from: d.senderId, ts: d.ts, text: String(p.text),
          ...(p.file ? { file: p.file } : {}), ...(p.reply ? { reply: p.reply } : {}), ...(p.ttl ? { ttl: p.ttl } : {}),
          ...(mine && p.ttl ? { expireAt: d.ts + p.ttl * 1000 } : {}),
          reactions: {}, status: "sent", delivered: [], read: [], seen: mine,
        };
        await this.save(message);
        const reopen = { ...(chat.hidden ? { hidden: false } : {}), ...(mine && !chat.accepted ? { accepted: true } : {}) };
        if (Object.keys(reopen).length) await this.updateChat(chat.id, reopen);
        this.typing.get(d.chatId)?.delete(d.senderId);
        if (!mine) {
          this.queueReceipt(d.chatId, d.senderId, "delivered", d.id);
          this.onMessage?.(this.chats.get(d.chatId)!, message);
          if (this.openChatId === d.chatId && document.visibilityState === "visible") await this.markRead(d.chatId);
        }
        return;
      }
      case "edit": {
        const m = authored(p.id);
        if (m && !m.deleted) await this.patch(m, { text: String(p.text), edited: true });
        return;
      }
      case "delete": {
        const m = authored(p.id);
        if (m) await this.markDeleted(m);
        return;
      }
      case "react": {
        const m = inChat(p.id);
        if (m && !m.deleted) await this.applyReaction(m, d.senderId, p.emoji ? String(p.emoji).slice(0, 16) : null);
        return;
      }
      case "receipt":
        for (const id of p.ids) {
          const m = inChat(id);
          if (!m) continue;
          if (mine) {
            if (p.kind === "read" && !m.seen) await this.patch(m, { seen: true, ...(m.ttl ? { expireAt: d.ts + m.ttl * 1000 } : {}) });
          } else if (m.from === this.me.userId) {
            const add = (list: string[]) => (list.includes(d.senderId) ? list : [...list, d.senderId]);
            await this.patch(m, { delivered: add(m.delivered), ...(p.kind === "read" ? { read: add(m.read) } : {}) });
          }
        }
        return;
      case "timer":
        if (chat.timer === p.seconds) return;
        await this.updateChat(chat.id, { timer: Math.max(0, Number(p.seconds) || 0) });
        await this.notice(chat.id, timerNotice(this.name(d.senderId), p.seconds), "info", d.ts);
        return;
      case "pin":
        await this.updateChat(chat.id, { pinned: p.id && inChat(p.id) ? p.id : null });
        return;
      case "title":
        if (chat.type !== "group" || !chat.members.find((m) => m.id === d.senderId)?.admin) return;
        await this.updateChat(chat.id, { title: String(p.title).slice(0, 60) });
        return;
      case "sync": {
        if (!mine) return;
        const { accepted, title, timer, muted, onTop, archived } = p.chat;
        await this.updateChat(chat.id, chat.accepted ? { title: chat.title || title } : { accepted, title, timer, muted, onTop, archived });
        const contact = this.peer(chat);
        if (contact && p.peer) {
          await this.trust(contact.id, p.peer.key);
          if (p.peer.verified && !this.people.get(contact.id)?.keyChanged) await this.setVerified(contact.id, true);
        }
        return;
      }
      case "erase":
        if (chat.type !== "direct") return;
        if (p.op === "ask") await this.updateChat(chat.id, { eraseAskedBy: d.senderId });
        // A "yes" only counts if the other side had asked for it.
        else if (chat.eraseAskedBy && chat.eraseAskedBy !== d.senderId) await this.finishErase(chat.id, p.op, this.name(d.senderId));
        return;
      case "call":
        if (chat.accepted || mine) this.onCall?.(d.senderId, d.chatId, p);
        return;
    }
  }

  // --- files

  fileUrl(file: FileRef): Promise<string> {
    let url = this.fileUrls.get(file.id);
    if (!url) {
      url = this.fileBytes(file).then((bytes) => {
        // Only types a browser can't execute are shown inline. Everything else is a plain download.
        const safe = /^(image\/(jpeg|png|webp|gif)|audio\/(webm|mp4|ogg|mpeg)|video\/(mp4|webm))/.test(file.mime);
        return URL.createObjectURL(new Blob([bytes as BlobPart], { type: safe ? file.mime : "application/octet-stream" }));
      });
      url.catch(() => this.fileUrls.delete(file.id));
      this.fileUrls.set(file.id, url);
    }
    return url;
  }
  private async fileBytes(file: FileRef): Promise<Uint8Array> {
    const local = await this.vault.getFile(file.id);
    if (local) return local;
    const bytes = c.openFile(await this.api.download(file.id), file.key);
    await this.vault.putFile(file.id, bytes);
    return bytes;
  }

  // --- account

  devices() {
    return this.api.json<{ id: string; label: string; created: number; lastSeen: number; current: boolean }[]>("GET", "/me/devices");
  }
  async removeDevice(id: string) {
    await this.api.json("DELETE", `/me/devices/${id}`);
    this.myDevices = null;
  }
  changePassword(current: string, next: string) {
    return this.api.json("POST", "/auth/password", { current, next });
  }
  async signOut() {
    await this.api.json("POST", "/auth/logout").catch(() => {});
    this.stop();
    await this.vault.wipe();
  }
  async deleteAccount(password: string) {
    await this.api.json("POST", "/auth/delete-account", { password });
    this.stop();
    await this.vault.wipe();
  }
}

export const TIMERS: [seconds: number, label: string][] = [
  [0, "Off"],
  [30, "30 seconds"],
  [300, "5 minutes"],
  [3600, "1 hour"],
  [86400, "1 day"],
  [604800, "1 week"],
];
const timerNotice = (who: string, seconds: number) =>
  seconds
    ? `${who} set messages to disappear ${TIMERS.find(([s]) => s === seconds)?.[1] ?? `${seconds} seconds`} after they're read`
    : `${who} turned off disappearing messages`;
