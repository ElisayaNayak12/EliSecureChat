import { randomUUID } from "crypto";
import { mkdirSync, rmSync } from "fs";
import { join } from "path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import { config } from "../common/config";
import type { Input } from "../common/schemas";
import { hashToken, newToken } from "../common/security";

export type Auth = { sessionId: string; userId: string; deviceId: string | null };
export type UserRow = {
  id: string;
  username: string;
  name: string;
  about: string;
  avatar: string;
  password: string;
  account_key: string;
  show_last_seen: number;
  last_seen: number;
  suspended: string | null;
  created: number;
};
export type ChatView = { id: string; type: "direct" | "group"; members: { id: string; admin: boolean }[]; created: number };
export type Delivery = {
  id: string;
  chatId: string;
  senderId: string;
  senderDevice: string;
  body: string;
  ts: number;
  env: unknown;
};

const DAY = 86_400_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL, about TEXT NOT NULL DEFAULT '',
  avatar TEXT NOT NULL DEFAULT '', password TEXT NOT NULL, account_key TEXT NOT NULL,
  show_last_seen INTEGER NOT NULL DEFAULT 1, last_seen INTEGER NOT NULL, suspended TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, label TEXT NOT NULL,
  sign TEXT NOT NULL, dh TEXT NOT NULL, cert TEXT NOT NULL, spk TEXT NOT NULL, kem TEXT NOT NULL,
  created INTEGER NOT NULL, last_seen INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS devices_user ON devices(user_id);
CREATE TABLE IF NOT EXISTS otks (
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, id INTEGER NOT NULL, pub TEXT NOT NULL,
  PRIMARY KEY (device_id, id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT REFERENCES devices(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, type TEXT NOT NULL, pair TEXT UNIQUE, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS members (
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, admin INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chat_id, user_id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS members_user ON members(user_id);
CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, sender_id TEXT NOT NULL,
  sender_device TEXT NOT NULL, body TEXT NOT NULL, ts INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_expires ON messages(expires);
CREATE TABLE IF NOT EXISTS envelopes (
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, env TEXT NOT NULL,
  PRIMARY KEY (device_id, message_id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS envelopes_message ON envelopes(message_id);
CREATE TABLE IF NOT EXISTS blobs (id TEXT PRIMARY KEY, owner TEXT NOT NULL, size INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS blocks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY (user_id, blocked_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS appeals (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', created INTEGER NOT NULL, resolved INTEGER);
`;

@Injectable()
export class Store implements OnModuleDestroy {
  readonly blobDir = join(config.dataDir, "blobs");
  private readonly db: DatabaseSync;
  private readonly recoveries = new Map<string, { username: string; expires: number }>();
  private readonly adminSessions = new Map<string, number>();
  private readonly sweeper: NodeJS.Timeout;

  constructor() {
    mkdirSync(this.blobDir, { recursive: true });
    this.db = new DatabaseSync(join(config.dataDir, "eli.db"));
    // secure_delete overwrites deleted ciphertext on disk instead of leaving it in free pages.
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=3000;");
    this.db.exec(SCHEMA);
    this.sweep();
    this.sweeper = setInterval(() => this.sweep(), 60_000);
  }

  onModuleDestroy() {
    clearInterval(this.sweeper);
    this.db.close();
  }

  private all<T>(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).all(...args) as T[];
  }
  private get<T>(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).get(...args) as T | undefined;
  }
  private run(sql: string, ...args: SQLInputValue[]) {
    return Number(this.db.prepare(sql).run(...args).changes);
  }
  private tx<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private sweep() {
    const now = Date.now();
    this.run("DELETE FROM messages WHERE expires < ?", now);
    this.run("DELETE FROM sessions WHERE expires < ?", now);
    for (const { id } of this.all<{ id: string }>("SELECT id FROM blobs WHERE expires < ?", now)) this.deleteBlob(id);
    for (const [nonce, r] of this.recoveries) if (r.expires < now) this.recoveries.delete(nonce);
    for (const [token, expires] of this.adminSessions) if (expires < now) this.adminSessions.delete(token);
  }

  // --- users

  user(id: string) {
    return this.get<UserRow>("SELECT * FROM users WHERE id=?", id);
  }
  userByName(username: string) {
    return this.get<UserRow>("SELECT * FROM users WHERE username=?", username);
  }
  createUser(input: Input<"register">, password: string): Auth & { token: string } {
    return this.tx(() => {
      const id = randomUUID();
      const now = Date.now();
      this.run(
        "INSERT INTO users (id,username,name,password,account_key,last_seen,created) VALUES (?,?,?,?,?,?,?)",
        id, input.username, input.name, password, input.accountKey, now, now,
      );
      this.insertDevice(id, input);
      return this.createSession(id, input.device.id);
    });
  }
  updateProfile(id: string, p: Input<"profile">) {
    const user = this.user(id)!;
    this.run(
      "UPDATE users SET name=?, about=?, avatar=?, show_last_seen=? WHERE id=?",
      p.name ?? user.name, p.about ?? user.about, p.avatar ?? user.avatar,
      p.showLastSeen === undefined ? user.show_last_seen : Number(p.showLastSeen), id,
    );
  }
  setPassword(id: string, password: string) {
    this.tx(() => {
      this.run("UPDATE users SET password=? WHERE id=?", password, id);
      // Anyone who knew the old password but never certified a device is signed out.
      this.run("DELETE FROM sessions WHERE user_id=? AND device_id IS NULL", id);
    });
  }
  deleteUser(id: string) {
    this.tx(() => {
      for (const b of this.all<{ id: string }>("SELECT id FROM blobs WHERE owner=?", id)) this.deleteBlob(b.id);
      this.run("DELETE FROM messages WHERE sender_id=?", id);
      this.run("DELETE FROM chats WHERE type='direct' AND id IN (SELECT chat_id FROM members WHERE user_id=?)", id);
      for (const g of this.all<{ chat_id: string }>("SELECT chat_id FROM members WHERE user_id=?", id)) this.removeMemberRow(g.chat_id, id);
      this.run("DELETE FROM users WHERE id=?", id);
      this.dropDelivered();
    });
  }
  touch(auth: Auth) {
    const now = Date.now();
    this.run("UPDATE users SET last_seen=? WHERE id=?", now, auth.userId);
    if (auth.deviceId) this.run("UPDATE devices SET last_seen=? WHERE id=?", now, auth.deviceId);
  }

  // --- sessions

  createSession(userId: string, deviceId: string | null): Auth & { token: string } {
    const token = newToken();
    const sessionId = randomUUID();
    const ttl = deviceId ? config.sessionDays * DAY : 3600_000;
    this.run(
      "INSERT INTO sessions (id,token,user_id,device_id,expires) VALUES (?,?,?,?,?)",
      sessionId, hashToken(token), userId, deviceId, Date.now() + ttl,
    );
    return { token, sessionId, userId, deviceId };
  }
  session(token: string): Auth | null {
    const row = this.get<{ id: string; user_id: string; device_id: string | null; expires: number }>(
      `SELECT s.id, s.user_id, s.device_id, s.expires FROM sessions s JOIN users u ON u.id=s.user_id
       WHERE s.token=? AND s.expires>? AND u.suspended IS NULL`,
      hashToken(token), Date.now(),
    );
    if (!row) return null;
    const full = Date.now() + config.sessionDays * DAY;
    if (row.device_id && row.expires < full - DAY) this.run("UPDATE sessions SET expires=? WHERE id=?", full, row.id);
    return { sessionId: row.id, userId: row.user_id, deviceId: row.device_id };
  }
  endSession(auth: Auth) {
    if (auth.deviceId) this.removeDevice(auth.userId, auth.deviceId);
    this.run("DELETE FROM sessions WHERE id=?", auth.sessionId);
  }

  startRecovery(username: string) {
    const nonce = newToken();
    this.recoveries.set(nonce, { username, expires: Date.now() + 5 * 60_000 });
    return nonce;
  }
  takeRecovery(nonce: string, username: string): boolean {
    const entry = this.recoveries.get(nonce);
    this.recoveries.delete(nonce);
    return !!entry && entry.username === username && entry.expires > Date.now();
  }

  createAdminSession() {
    const token = newToken();
    this.adminSessions.set(hashToken(token), Date.now() + 8 * 3600_000);
    return token;
  }
  adminSession(token: string) {
    return (this.adminSessions.get(hashToken(token)) ?? 0) > Date.now();
  }
  endAdminSession(token: string) {
    this.adminSessions.delete(hashToken(token));
  }

  // --- devices and keys

  private insertDevice(userId: string, e: Input<"enrol">) {
    const now = Date.now();
    this.run(
      "INSERT INTO devices (id,user_id,label,sign,dh,cert,spk,kem,created,last_seen) VALUES (?,?,?,?,?,?,?,?,?,?)",
      e.device.id, userId, e.device.label, e.device.sign, e.device.dh, e.device.cert,
      JSON.stringify(e.keys.spk), JSON.stringify(e.keys.kem), now, now,
    );
    this.addOneTimeKeys(e.device.id, e.otks);
  }
  private attachDevice(auth: Auth, deviceId: string) {
    this.run(
      "UPDATE sessions SET device_id=?, expires=? WHERE id=?",
      deviceId, Date.now() + config.sessionDays * DAY, auth.sessionId,
    );
  }
  enrolDevice(auth: Auth, e: Input<"enrol">) {
    this.tx(() => {
      this.insertDevice(auth.userId, e);
      this.attachDevice(auth, e.device.id);
    });
  }
  /** The owner lost their recovery key: drop every old device and start a new identity. Contacts' apps warn them. */
  resetIdentity(auth: Auth, e: Input<"resetIdentity">): string[] {
    return this.tx(() => {
      const old = this.devices(auth.userId).map((d) => d.id);
      this.run("DELETE FROM devices WHERE user_id=?", auth.userId);
      this.run("DELETE FROM sessions WHERE user_id=? AND id<>?", auth.userId, auth.sessionId);
      this.run("UPDATE users SET account_key=? WHERE id=?", e.accountKey, auth.userId);
      this.insertDevice(auth.userId, e);
      this.attachDevice(auth, e.device.id);
      this.dropDelivered();
      return old;
    });
  }
  deviceExists(id: string) {
    return !!this.get("SELECT 1 FROM devices WHERE id=?", id);
  }
  devices(userId: string) {
    return this.all<{ id: string; label: string; sign: string; dh: string; cert: string; created: number; last_seen: number }>(
      "SELECT id,label,sign,dh,cert,created,last_seen FROM devices WHERE user_id=? ORDER BY created", userId,
    );
  }
  removeDevice(userId: string, id: string) {
    const removed = this.run("DELETE FROM devices WHERE id=? AND user_id=?", id, userId) > 0;
    if (removed) this.dropDelivered();
    return removed;
  }
  addOneTimeKeys(deviceId: string, keys: { id: number; pub: string }[]) {
    for (const k of keys) this.run("INSERT OR IGNORE INTO otks (device_id,id,pub) VALUES (?,?,?)", deviceId, k.id, k.pub);
  }
  oneTimeKeyCount(deviceId: string) {
    return this.get<{ n: number }>("SELECT count(*) n FROM otks WHERE device_id=?", deviceId)!.n;
  }
  setSignedKeys(deviceId: string, k: Input<"keys">) {
    if (k.spk) this.run("UPDATE devices SET spk=? WHERE id=?", JSON.stringify(k.spk), deviceId);
    if (k.kem) this.run("UPDATE devices SET kem=? WHERE id=?", JSON.stringify(k.kem), deviceId);
  }
  /** Each one-time key is handed out once and deleted in the same step. */
  claimBundles(userId: string, deviceIds: string[]) {
    return this.tx(() =>
      deviceIds.flatMap((id) => {
        const d = this.get<{ sign: string; dh: string; cert: string; spk: string; kem: string }>(
          "SELECT sign,dh,cert,spk,kem FROM devices WHERE id=? AND user_id=?", id, userId,
        );
        if (!d) return [];
        const otk = this.get<{ id: number; pub: string }>("SELECT id,pub FROM otks WHERE device_id=? ORDER BY id LIMIT 1", id);
        if (otk) this.run("DELETE FROM otks WHERE device_id=? AND id=?", id, otk.id);
        return [{ id, sign: d.sign, dh: d.dh, cert: d.cert, spk: JSON.parse(d.spk), kem: JSON.parse(d.kem), ...(otk ? { otk } : {}) }];
      }),
    );
  }

  // --- chats

  chat(id: string): ChatView | null {
    const chat = this.get<{ id: string; type: "direct" | "group"; created: number }>("SELECT id,type,created FROM chats WHERE id=?", id);
    if (!chat) return null;
    const members = this.all<{ user_id: string; admin: number }>("SELECT user_id,admin FROM members WHERE chat_id=?", id);
    return { ...chat, members: members.map((m) => ({ id: m.user_id, admin: !!m.admin })) };
  }
  chatFor(id: string, userId: string) {
    const chat = this.chat(id);
    return chat?.members.some((m) => m.id === userId) ? chat : null;
  }
  chatsOf(userId: string) {
    return this.all<{ chat_id: string }>("SELECT chat_id FROM members WHERE user_id=?", userId).map((r) => this.chat(r.chat_id)!);
  }
  directChat(a: string, b: string) {
    const pair = [a, b].sort().join(":");
    const existing = this.get<{ id: string }>("SELECT id FROM chats WHERE pair=?", pair);
    return this.chat(existing?.id ?? this.insertChat("direct", [a, b], null, pair))!;
  }
  groupChat(owner: string, memberIds: string[]) {
    return this.chat(this.insertChat("group", [owner, ...memberIds], owner, null))!;
  }
  private insertChat(type: "direct" | "group", members: string[], admin: string | null, pair: string | null) {
    return this.tx(() => {
      const id = randomUUID();
      this.run("INSERT INTO chats (id,type,pair,created) VALUES (?,?,?,?)", id, type, pair, Date.now());
      for (const m of new Set(members)) this.run("INSERT INTO members (chat_id,user_id,admin) VALUES (?,?,?)", id, m, Number(m === admin));
      return id;
    });
  }
  addMember(chatId: string, userId: string) {
    this.run("INSERT OR IGNORE INTO members (chat_id,user_id) VALUES (?,?)", chatId, userId);
  }
  removeMember(chatId: string, userId: string) {
    this.tx(() => this.removeMemberRow(chatId, userId));
  }
  private removeMemberRow(chatId: string, userId: string) {
    this.run("DELETE FROM members WHERE chat_id=? AND user_id=?", chatId, userId);
    const rest = this.chat(chatId)!.members;
    if (rest.length === 0) this.run("DELETE FROM chats WHERE id=?", chatId);
    else if (!rest.some((m) => m.admin)) this.run("UPDATE members SET admin=1 WHERE chat_id=? AND user_id=?", chatId, rest[0].id);
  }
  /** People who share a chat: the only ones allowed to see presence or fetch keys. */
  peersOf(userId: string) {
    return this.all<{ id: string }>(
      "SELECT DISTINCT o.user_id id FROM members m JOIN members o ON o.chat_id=m.chat_id WHERE m.user_id=? AND o.user_id<>?", userId, userId,
    ).map((r) => r.id);
  }
  setBlock(userId: string, other: string, blocked: boolean) {
    if (blocked) this.run("INSERT OR IGNORE INTO blocks (user_id,blocked_id) VALUES (?,?)", userId, other);
    else this.run("DELETE FROM blocks WHERE user_id=? AND blocked_id=?", userId, other);
  }
  hasBlocked(userId: string, other: string) {
    return !!this.get("SELECT 1 FROM blocks WHERE user_id=? AND blocked_id=?", userId, other);
  }
  blockedBy(userId: string) {
    return this.all<{ blocked_id: string }>("SELECT blocked_id FROM blocks WHERE user_id=?", userId).map((r) => r.blocked_id);
  }

  // --- message relay

  messageTime(id: string, senderDevice: string) {
    return this.get<{ ts: number }>("SELECT ts FROM messages WHERE id=? AND sender_device=?", id, senderDevice)?.ts;
  }
  enqueue(auth: Auth & { deviceId: string }, m: Input<"send">): Delivery[] {
    const deviceIds = Object.keys(m.keys);
    if (deviceIds.length === 0) return [];
    return this.tx(() => {
      const ts = Date.now();
      this.run(
        "INSERT INTO messages (id,chat_id,sender_id,sender_device,body,ts,expires) VALUES (?,?,?,?,?,?,?)",
        m.id, m.chatId, auth.userId, auth.deviceId, m.body, ts, ts + (m.ttl ? m.ttl * 1000 : config.retentionDays * DAY),
      );
      return deviceIds.map((deviceId) => {
        const env = m.keys[deviceId];
        this.run("INSERT INTO envelopes (device_id,message_id,env) VALUES (?,?,?)", deviceId, m.id, JSON.stringify(env));
        return { id: m.id, chatId: m.chatId, senderId: auth.userId, senderDevice: auth.deviceId, body: m.body, ts, env };
      });
    });
  }
  pending(deviceId: string): Delivery[] {
    return this.all<{ id: string; chat_id: string; sender_id: string; sender_device: string; body: string; ts: number; env: string }>(
      `SELECT m.id,m.chat_id,m.sender_id,m.sender_device,m.body,m.ts,e.env
       FROM envelopes e JOIN messages m ON m.id=e.message_id
       WHERE e.device_id=? AND m.expires>? ORDER BY m.seq LIMIT 200`, deviceId, Date.now(),
    ).map((r) => ({
      id: r.id, chatId: r.chat_id, senderId: r.sender_id, senderDevice: r.sender_device, body: r.body, ts: r.ts, env: JSON.parse(r.env),
    }));
  }
  /** Delivered: remove this device's envelope, and the message itself once nobody else is waiting for it. */
  ack(deviceId: string, ids: string[]) {
    this.tx(() => {
      for (const id of ids) {
        this.run("DELETE FROM envelopes WHERE device_id=? AND message_id=?", deviceId, id);
        this.run("DELETE FROM messages WHERE id=? AND NOT EXISTS (SELECT 1 FROM envelopes WHERE message_id=?)", id, id);
      }
    });
  }
  private dropDelivered() {
    this.run("DELETE FROM messages WHERE NOT EXISTS (SELECT 1 FROM envelopes e WHERE e.message_id=messages.id)");
  }

  // --- encrypted files

  addBlob(id: string, owner: string, size: number) {
    this.run("INSERT INTO blobs (id,owner,size,expires) VALUES (?,?,?,?)", id, owner, size, Date.now() + config.retentionDays * DAY);
  }
  blob(id: string) {
    return this.get<{ id: string; size: number }>("SELECT id,size FROM blobs WHERE id=? AND expires>?", id, Date.now());
  }
  blobUsage(owner: string) {
    return this.get<{ n: number }>("SELECT coalesce(sum(size),0) n FROM blobs WHERE owner=?", owner)!.n;
  }
  private deleteBlob(id: string) {
    rmSync(join(this.blobDir, id), { force: true });
    this.run("DELETE FROM blobs WHERE id=?", id);
  }

  // --- admin (accounts and counts only: there is no readable content to show)

  overview() {
    const count = (sql: string) => this.get<{ n: number }>(sql)!.n;
    return {
      users: count("SELECT count(*) n FROM users"),
      suspended: count("SELECT count(*) n FROM users WHERE suspended IS NOT NULL"),
      devices: count("SELECT count(*) n FROM devices"),
      chats: count("SELECT count(*) n FROM chats"),
      waiting: count("SELECT count(*) n FROM messages"),
      files: count("SELECT count(*) n FROM blobs"),
      fileBytes: count("SELECT coalesce(sum(size),0) n FROM blobs"),
      appeals: count("SELECT count(*) n FROM appeals WHERE status='open'"),
    };
  }
  adminUsers() {
    return this.all(
      `SELECT id,username,name,suspended,created,last_seen lastSeen,(SELECT count(*) FROM devices d WHERE d.user_id=users.id) devices
       FROM users ORDER BY created DESC LIMIT 1000`,
    );
  }
  suspend(id: string, reason: string | null) {
    return this.run("UPDATE users SET suspended=? WHERE id=?", reason, id) > 0;
  }
  addAppeal(userId: string, reason: string) {
    if (this.get("SELECT 1 FROM appeals WHERE user_id=? AND status='open'", userId)) return false;
    this.run("INSERT INTO appeals (id,user_id,reason,created) VALUES (?,?,?,?)", randomUUID(), userId, reason, Date.now());
    return true;
  }
  appeals() {
    return this.all(
      `SELECT a.id,a.reason,a.status,a.created,u.username,u.name,u.suspended FROM appeals a JOIN users u ON u.id=a.user_id
       ORDER BY a.status='open' DESC, a.created DESC LIMIT 200`,
    );
  }
  resolveAppeal(id: string, approve: boolean) {
    const appeal = this.get<{ user_id: string }>("SELECT user_id FROM appeals WHERE id=? AND status='open'", id);
    if (!appeal) return false;
    this.run("UPDATE appeals SET status=?, resolved=? WHERE id=?", approve ? "approved" : "declined", Date.now(), id);
    if (approve) this.suspend(appeal.user_id, null);
    return true;
  }
}
