/**
 * Regression tests for the v3 security review. Every test here failed on the code before the review.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { io, type Socket } from "socket.io-client";
import { InMemoryStore } from "../src/store/in-memory.store";
import { bootApp, call, type TestApp } from "./helpers";

let t: TestApp;
let alice = "", bob = "", carol = "", chat = "";
let aTok = "", bTok = "", cTok = "";
const SEALED = 'e2e1:{"v":1}';
const sockets: Socket[] = [];

before(async () => {
  t = await bootApp("hardening", { AUTH_RATE_LIMIT_PER_MIN: "15" });
  alice = t.createUser("Alice", "9600000001");
  bob = t.createUser("Bob", "9600000002");
  carol = t.createUser("Carol", "9600000003");
  [aTok, bTok, cTok] = [alice, bob, carol].map((u) => t.tokenFor(u));
  chat = t.store.createOneToOneChat(alice, bob).id;
});
after(async () => {
  for (const s of sockets) s.disconnect();
  await t.close();
});

async function connect(token: string): Promise<Socket> {
  const s = io(`${t.base}/chat`, { transports: ["websocket"], forceNew: true, reconnection: false, auth: { token } });
  sockets.push(s);
  await new Promise<void>((resolve, reject) => {
    s.once("connected", () => resolve());
    s.once("auth_error", (e) => reject(new Error(e.error)));
  });
  return s;
}
const disconnected = (s: Socket) =>
  new Promise<boolean>((resolve) => {
    if (!s.connected) return resolve(true);
    s.once("disconnect", () => resolve(true));
    setTimeout(() => resolve(false), 1500);
  });
const upload = async (token: string, name: string, type: string) => {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array([1, 2, 3])], { type }), name);
  return (await fetch(`${t.base}/uploads`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form })).json();
};
const send = (token: string, senderId: string, extra: Record<string, unknown> = {}) =>
  call(t.base, "POST", "/messages", { token, body: { chatId: chat, senderId, encryptedContent: SEALED, ...extra } });

test("signing a device out, suspending or deleting an account closes its live connection", async () => {
  const user = t.store.users.find((u) => u.id === carol)!;
  const issued = t.auth.issue(user, "stolen laptop");
  const stolen = await connect(issued.accessToken);
  const mine = await connect(cTok);
  t.auth.revoke(issued.sessionId, "SIGNED_OUT_REMOTELY");
  assert.equal(await disconnected(stolen), true, "revoked device must stop receiving messages");
  assert.equal(mine.connected, true, "other devices stay connected");
  t.store.suspendUser(carol, "test", "admin");
  assert.equal(await disconnected(mine), true, "suspended user must be disconnected");
  t.store.restoreUser(carol);
});

test("the server refuses messages that are not end-to-end encrypted", async () => {
  assert.equal((await send(aTok, alice, { encryptedContent: Buffer.from("plain text").toString("base64") })).status, 400);
  const s = await connect(aTok);
  assert.equal((await s.emitWithAck("send_message", { chatId: chat, senderId: alice, encryptedContent: "aGVsbG8=" })).error, "NOT_ENCRYPTED");
  const sent = await send(aTok, alice);
  assert.equal(sent.status, 201);
  assert.equal((await call(t.base, "PATCH", `/messages/${sent.body.id}`, { token: aTok, body: { encryptedContent: "aGVsbG8=" } })).status, 400);
});

test("online status is only sent to people who share a chat or saved you as a contact", async () => {
  const stranger = await connect(cTok);
  const friend = await connect(bTok);
  const seen: string[] = [];
  const friendSaw = new Promise<void>((resolve) => friend.on("presence_update", (p) => p.userId === alice && resolve()));
  stranger.on("presence_update", (p) => seen.push(p.userId));
  for (const s of sockets) if (s !== stranger && s !== friend) s.disconnect();
  await new Promise((r) => setTimeout(r, 100));
  await connect(aTok);
  await friendSaw;
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(seen.includes(alice), false, "a stranger must not learn when Alice is online");
});

test("one person can't erase a chat for both; that needs the other's approval", async () => {
  assert.equal((await call(t.base, "DELETE", `/chats/${chat}?userId=${alice}`, { token: aTok })).status, 403);
  assert.ok(t.store.chats.some((c) => c.id === chat));
});

test("changing the email needs the password (it receives password-reset codes) and unverifies it", async () => {
  const user = t.store.users.find((u) => u.id === alice)!;
  user.email = "alice@example.com";
  user.emailVerified = true;
  const patch = (body: unknown) => call(t.base, "PATCH", `/users/${alice}`, { token: aTok, body });
  assert.equal((await patch({ name: "Alice", email: "alice@example.com" })).status, 200, "unchanged email is fine");
  assert.equal((await patch({ email: "thief@example.com" })).status, 401);
  assert.equal((await patch({ email: "thief@example.com", currentPassword: "wrong-pass-1" })).status, 401);
  assert.equal(user.email, "alice@example.com");
  assert.equal((await patch({ email: "new@example.com", currentPassword: "password-123" })).status, 200);
  assert.equal(user.emailVerified, false);
});

test("a file can't be re-shared or used as a photo by someone who didn't upload it", async () => {
  const secret = await upload(aTok, "secret.png", "image/png");
  const path = secret.url.replace("/api", "");
  const get = () => fetch(`${t.base}${path}?access_token=${cTok}`).then((r) => r.status);
  assert.equal(await get(), 403);
  assert.equal((await call(t.base, "PATCH", `/users/${carol}`, { token: cTok, body: { avatarUrl: secret.url } })).status, 400);
  assert.equal((await call(t.base, "PATCH", `/users/${carol}`, { token: cTok, body: { avatarUrl: "https://tracker.example/x.png" } })).status, 400, "outside photos would reveal viewers' IP addresses");
  const own = t.store.createOneToOneChat(carol, bob).id;
  const steal = await call(t.base, "POST", "/messages", { token: cTok, body: { chatId: own, senderId: carol, encryptedContent: SEALED, attachmentUrl: secret.url } });
  assert.equal(steal.status, 400);
  assert.equal(await get(), 403);
});

test("encrypted files upload as opaque bytes and are only ever downloaded", async () => {
  const up = await upload(aTok, "file.enc", "application/octet-stream");
  assert.match(up.url, /\.enc$/);
  const res = await fetch(`${t.base}${up.url.replace("/api", "")}?access_token=${aTok}`);
  assert.equal(res.headers.get("content-type"), "application/octet-stream");
  assert.match(res.headers.get("content-disposition") ?? "", /^attachment/);
});

test("the strict sign-in limit can't be dodged with a trailing slash or capital letters", async () => {
  let blocked = false;
  for (let i = 0; i < 24 && !blocked; i++) {
    const path = ["/auth/sign-in/", "/AUTH/Sign-In", "/api/auth/sign-in/"][i % 3];
    blocked = (await call(t.base, "POST", path, { body: { phone: `98${String(i).padStart(8, "0")}`, password: "guess-1234" } })).status === 429;
  }
  assert.equal(blocked, true);
});

test("a one-to-one chat has exactly two people, and blocked people can't start one", async () => {
  const make = (memberIds: string[]) => call(t.base, "POST", "/chats", { token: cTok, body: { type: "ONE_TO_ONE", memberIds } });
  assert.equal((await make([carol, carol])).status, 400);
  assert.equal((await make([carol, alice, bob])).status, 400);
  await call(t.base, "POST", `/users/${alice}/blocks`, { token: aTok, body: { targetId: carol } });
  assert.equal((await make([carol, alice])).status, 403);
  await call(t.base, "DELETE", `/users/${alice}/blocks/${carol}`, { token: aTok });
});

test("the admin message list never contains message contents", async () => {
  t.store.messages.push({ ...t.store.messages[0], id: "legacy", encryptedContent: Buffer.from("old readable text").toString("base64") });
  const admin = t.store.createAdminSession();
  const list = await call(t.base, "GET", "/admin/messages", { headers: { "x-admin-token": admin } });
  assert.ok(list.body.length > 0);
  assert.ok(list.body.every((m: { encryptedContent?: string }) => !m.encryptedContent));
});

test("there is no well-known admin password", () => {
  assert.equal(t.store.verifyAdminCredentials("admin", "admin123"), false);
});

test("cleared history and contacts survive a restart; a damaged data file is kept, never overwritten", async () => {
  await call(t.base, "POST", `/chats/${chat}/clear-history`, { token: aTok, body: { userId: alice } });
  t.store.users.find((u) => u.id === alice)!.contactIds = [bob];
  t.store.persist();
  const restarted = new InMemoryStore();
  restarted.onModuleInit();
  assert.ok(restarted.chats.find((c) => c.id === chat)?.clearedAt?.[alice], "cleared messages must not come back");
  assert.deepEqual(restarted.users.find((u) => u.id === alice)?.contactIds, [bob]);

  const good = readFileSync(t.store.storeFilePath, "utf8");
  writeFileSync(t.store.storeFilePath, good.slice(0, good.length / 2));
  const broken = new InMemoryStore();
  assert.throws(() => broken.onModuleInit(), /damaged/i);
  assert.equal(readFileSync(t.store.storeFilePath, "utf8").length, Math.floor(good.length / 2));
  t.store.persist();
  assert.equal(readdirSync(t.dir).filter((f) => f.endsWith(".tmp")).length, 0);
});

test("TRUST_PROXY=1 from the deployment guide is accepted", async () => {
  const { trustProxySetting } = await import("../src/app-setup");
  assert.equal(trustProxySetting("1"), 1);
  assert.equal(trustProxySetting("true"), 1);
  assert.equal(trustProxySetting("loopback"), "loopback");
  assert.equal(trustProxySetting(undefined), false);
});
