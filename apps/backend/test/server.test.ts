import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { io } from "socket.io-client";
import * as c from "@secure-chat/crypto";

const dataDir = mkdtempSync(join(tmpdir(), "eli-test-"));
Object.assign(process.env, { DATA_DIR: dataDir, NODE_ENV: "test", RATE_LIMIT: "off", ADMIN_PASSWORD: "admin-test-password" });

let base = "";
let app: { close(): Promise<void>; listen(port: number): Promise<unknown>; getHttpServer(): { address(): AddressInfo } };

before(async () => {
  const { createApp } = await import("../src/app");
  app = (await createApp()) as unknown as typeof app;
  await app.listen(0);
  base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
});
after(() => app.close());

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
async function ok(method: string, path: string, token?: string, body?: unknown) {
  const r = await call(method, path, token, body);
  assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

const enrolment = (device: c.DeviceSecrets) => ({
  device: { ...c.publicDevice(device), label: "Test" },
  keys: c.publicSignedKeys(device),
  otks: c.makeOneTimeKeys(device, 5),
});
let serial = 0;
async function signUp(prefix: string) {
  const username = `${prefix}_${++serial}`;
  const password = "correct horse battery";
  const recovery = c.newRecoveryKey();
  const account = c.accountFromRecovery(recovery);
  const device = c.createDevice(account, randomUUID());
  const { token, userId } = await ok("POST", "/auth/register", undefined, {
    username, name: prefix, password, accountKey: account.pub, ...enrolment(device),
  });
  return { username, password, recovery, account, device, token: token as string, id: userId as string };
}
type Person = Awaited<ReturnType<typeof signUp>>;

async function send(from: Person, to: Person, chatId: string, text: string) {
  const { accountKey, devices } = await ok("GET", `/users/${to.id}/keys`, from.token);
  assert.equal(accountKey, to.account.pub);
  const bundles = await ok("POST", `/users/${to.id}/claim`, from.token, { deviceIds: devices.map((d: { id: string }) => d.id) });
  const id = randomUUID();
  const { body, secret } = c.sealContent({ t: "msg", text }, { chatId, messageId: id, senderDevice: from.device.id });
  const keys = Object.fromEntries(
    bundles.map((b: c.Bundle) => [b.id, c.encrypt(c.startSession(from.device, b, accountKey), secret)]),
  );
  const result = await call("POST", "/messages", from.token, { id, chatId, body, keys });
  return { id, result };
}
function open(me: Person, m: { id: string; chatId: string; senderDevice: string; body: string; env: c.Envelope }) {
  const { plaintext } = c.decrypt(c.acceptSession(me.device, m.env.x!), m.env);
  return c.openContent(m.body, plaintext, { chatId: m.chatId, messageId: m.id, senderDevice: m.senderDevice });
}
const direct = (a: Person, b: Person) => ok("POST", "/chats", a.token, { type: "direct", userId: b.id });

test("a message goes from one device to another, and the server forgets it after delivery", async () => {
  const [alice, bob] = [await signUp("alice"), await signUp("bob")];
  const chat = await direct(alice, bob);
  const { result } = await send(alice, bob, chat.id, "my pin is 4412");
  assert.equal(result.status, 200);
  const pending = await ok("GET", "/messages/pending", bob.token);
  assert.equal(pending.length, 1);
  assert.deepEqual(open(bob, pending[0]), { t: "msg", text: "my pin is 4412" });
  await ok("POST", "/messages/ack", bob.token, { ids: [pending[0].id] });
  assert.deepEqual(await ok("GET", "/messages/pending", bob.token), []);
  const raw = readdirSync(dataDir).filter((f) => f.startsWith("eli.db")).map((f) => readFileSync(join(dataDir, f), "latin1")).join("");
  assert.ok(!raw.includes("my pin is 4412"));
  assert.ok(!raw.includes(alice.token), "raw tokens must not be stored");
  assert.ok(!raw.includes(alice.password));
});

test("every old hole is closed", async () => {
  const [alice, bob, eve] = [await signUp("alice"), await signUp("bob"), await signUp("eve")];
  const chat = await direct(alice, bob);
  await send(alice, bob, chat.id, "secret");
  for (const path of ["/chats", "/messages/pending", "/me", "/me/devices", `/users/${alice.id}/keys`, "/admin/users", "/admin/overview"]) {
    assert.equal((await call("GET", path)).status, 401, path);
  }
  assert.equal((await call("GET", "/admin/users", eve.token)).status, 401, "users aren't admins");
  assert.equal((await call("POST", "/auth/dev-login", undefined, { phone: "1", name: "xx" })).status, 404);
  assert.equal((await call("POST", "/auth/reset-password", undefined, {})).status, 404);
  assert.deepEqual((await ok("GET", "/chats", eve.token)).chats, []);
  assert.deepEqual(await ok("GET", "/messages/pending", eve.token), []);
  assert.equal((await send2(eve, bob, chat.id)).status, 404, "outsiders can't post into a chat");
  assert.equal((await call("GET", `/users/${alice.id}/keys`, eve.token)).status, 403, "strangers can't fetch keys");
  assert.equal((await call("GET", "/files/..%2F..%2Fpackage.json", eve.token)).status, 404);
  assert.equal((await call("GET", "/users/lookup?username=ali", eve.token)).status, 404, "no partial search");
});
async function send2(from: Person, _to: Person, chatId: string) {
  return call("POST", "/messages", from.token, { id: randomUUID(), chatId, body: "AAAA", keys: {} });
}

test("a password alone can't add a device; the recovery key can", async () => {
  const [alice, bob] = [await signUp("alice"), await signUp("bob")];
  await direct(alice, bob);
  const login = await ok("POST", "/auth/login", undefined, { username: alice.username, password: alice.password });
  assert.equal((await call("GET", "/chats", login.token)).status, 403);
  const forged = c.createDevice(c.accountFromRecovery(c.newRecoveryKey()), randomUUID());
  const bad = await call("POST", "/auth/enrol", login.token, enrolment(forged));
  assert.equal(bad.body.message, "DEVICE_NOT_CERTIFIED");
  const phone = c.createDevice(c.accountFromRecovery(alice.recovery), randomUUID());
  await ok("POST", "/auth/enrol", login.token, enrolment(phone));
  assert.equal((await ok("GET", "/chats", login.token)).chats.length, 1);
  assert.equal((await ok("GET", "/me/devices", alice.token)).length, 2);
});

test("senders must encrypt for exactly the current devices", async () => {
  const [alice, bob] = [await signUp("alice"), await signUp("bob")];
  const chat = await direct(alice, bob);
  const stale = await call("POST", "/messages", alice.token, { id: randomUUID(), chatId: chat.id, body: "AAAA", keys: {} });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.message, "DEVICES_CHANGED");
});

test("password recovery needs the recovery key and a fresh challenge", async () => {
  const alice = await signUp("alice");
  const recover = async (account: c.KeyPair, reuse?: string) => {
    const nonce = reuse ?? (await ok("POST", "/auth/recover/start", undefined, { username: alice.username })).nonce;
    const signature = c.signRecovery(account, alice.username, nonce);
    return { nonce, r: await call("POST", "/auth/recover/finish", undefined, { username: alice.username, nonce, signature, password: "a brand new password" }) };
  };
  assert.equal((await recover(c.accountFromRecovery(c.newRecoveryKey()))).r.status, 401);
  const good = await recover(alice.account);
  assert.equal(good.r.status, 200);
  assert.equal((await recover(alice.account, good.nonce)).r.status, 401, "a challenge works once");
  assert.equal((await call("POST", "/auth/login", undefined, { username: alice.username, password: alice.password })).status, 401);
  await ok("POST", "/auth/login", undefined, { username: alice.username, password: "a brand new password" });
});

test("identity reset removes old devices", async () => {
  const alice = await signUp("alice");
  const login = await ok("POST", "/auth/login", undefined, { username: alice.username, password: alice.password });
  const fresh = c.accountFromRecovery(c.newRecoveryKey());
  await ok("POST", "/auth/reset-identity", login.token, { accountKey: fresh.pub, ...enrolment(c.createDevice(fresh, randomUUID())) });
  assert.equal((await call("GET", "/me", alice.token)).status, 401);
  assert.equal((await ok("GET", "/me", login.token)).accountKey, fresh.pub);
});

test("blocking stops messages; one-time keys are handed out once", async () => {
  const [alice, bob] = [await signUp("alice"), await signUp("bob")];
  const chat = await direct(alice, bob);
  const ids = { deviceIds: [bob.device.id] };
  const first = await ok("POST", `/users/${bob.id}/claim`, alice.token, ids);
  const second = await ok("POST", `/users/${bob.id}/claim`, alice.token, ids);
  assert.notEqual(first[0].otk.id, second[0].otk.id);
  await ok("POST", `/users/${alice.id}/block`, bob.token);
  assert.equal((await send(alice, bob, chat.id, "hi")).result.body.message, "BLOCKED");
});

test("groups: only admins manage members, and removed members lose access", async () => {
  const [a, b, x] = [await signUp("ann"), await signUp("ben"), await signUp("xi")];
  const group = await ok("POST", "/chats", a.token, { type: "group", memberIds: [b.id] });
  assert.equal((await call("POST", `/chats/${group.id}/members`, b.token, { userId: x.id })).status, 403);
  await ok("POST", `/chats/${group.id}/members`, a.token, { userId: x.id });
  assert.equal((await ok("GET", "/chats", x.token)).chats.length, 1);
  await ok("DELETE", `/chats/${group.id}/members/${x.id}`, a.token);
  assert.equal((await send2(x, a, group.id)).status, 404);
});

test("files are opaque and need a sign-in", async () => {
  const alice = await signUp("alice");
  const { sealed, key } = c.sealFile(c.utf8("file contents"));
  const up = await fetch(`${base}/api/files`, { method: "POST", headers: { authorization: `Bearer ${alice.token}` }, body: sealed as BodyInit });
  const { id } = await up.json();
  assert.equal((await fetch(`${base}/api/files/${id}`)).status, 401);
  const down = await fetch(`${base}/api/files/${id}`, { headers: { authorization: `Bearer ${alice.token}` } });
  assert.equal(down.headers.get("content-type"), "application/octet-stream");
  assert.equal(c.fromUtf8(c.openFile(new Uint8Array(await down.arrayBuffer()), key)), "file contents");
});

test("sockets: only a real session connects, delivery is live, suspension disconnects", async () => {
  const [alice, bob] = [await signUp("alice"), await signUp("bob")];
  const chat = await direct(alice, bob);
  const connect = (token: string) => io(base, { transports: ["websocket"], auth: { token }, reconnection: false });
  const once = (s: ReturnType<typeof connect>, event: string) =>
    new Promise<any>((done, fail) => {
      s.once(event, done);
      setTimeout(() => fail(new Error(`no ${event}`)), 4000).unref();
    });
  await once(connect("made-up"), "signed-out");
  const socket = connect(bob.token);
  await once(socket, "ready");
  const typing = once(socket, "typing");
  const aliceSocket = connect(alice.token);
  await once(aliceSocket, "ready");
  aliceSocket.emit("typing", { chatId: chat.id, on: true });
  assert.equal((await typing).userId, alice.id);
  const incoming = once(socket, "message");
  await send(alice, bob, chat.id, "live");
  assert.deepEqual(open(bob, await incoming), { t: "msg", text: "live" });

  const { token: admin } = await ok("POST", "/admin/login", undefined, { username: "admin", password: "admin-test-password" });
  const out = once(socket, "signed-out");
  await ok("POST", `/admin/users/${bob.id}/suspend`, admin, { reason: "Spam" });
  await out;
  assert.equal((await call("GET", "/me", bob.token)).status, 401);
  assert.equal((await call("POST", "/auth/login", undefined, { username: bob.username, password: bob.password })).body.message, "SUSPENDED");
  await ok("POST", "/auth/appeal", undefined, { username: bob.username, password: bob.password, reason: "This was a mistake, sorry" });
  const [appeal] = await ok("GET", "/admin/appeals", admin);
  await ok("POST", `/admin/appeals/${appeal.id}/approve`, admin);
  await ok("POST", "/auth/login", undefined, { username: bob.username, password: bob.password });
  aliceSocket.close();
});

test("deleting an account really deletes it", async () => {
  const [alice, bob] = [await signUp("alice"), await signUp("bob")];
  const chat = await direct(alice, bob);
  await send(alice, bob, chat.id, "bye");
  assert.equal((await call("POST", "/auth/delete-account", alice.token, { password: "wrong password" })).status, 401);
  await ok("POST", "/auth/delete-account", alice.token, { password: alice.password });
  assert.deepEqual((await ok("GET", "/chats", bob.token)).chats, []);
  assert.deepEqual(await ok("GET", "/messages/pending", bob.token), []);
});
