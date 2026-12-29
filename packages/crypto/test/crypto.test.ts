import assert from "node:assert/strict";
import { test } from "node:test";
import * as c from "../src/index.ts";

function person(id: string) {
  const recovery = c.newRecoveryKey();
  const account = c.accountFromRecovery(recovery);
  const device = c.createDevice(account, `${id}-device`);
  return { recovery, account, device };
}
function bundle(d: c.DeviceSecrets, withOneTime = true): c.Bundle {
  return { ...c.publicDevice(d), ...c.publicSignedKeys(d), ...(withOneTime ? { otk: c.makeOneTimeKeys(d, 1)[0] } : {}) };
}
function pair(withOneTime = true) {
  const a = person("a");
  const b = person("b");
  const sa = c.startSession(a.device, bundle(b.device, withOneTime), b.account.pub);
  const first = c.encrypt(sa, c.utf8("hello"));
  const opened = c.decrypt(c.acceptSession(b.device, first.x!), first);
  assert.equal(c.fromUtf8(opened.plaintext), "hello");
  return { a, b, sa, sb: opened.session, first };
}

test("recovery key round-trips and tolerates sloppy typing", () => {
  const key = c.newRecoveryKey();
  assert.match(key, /^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/);
  assert.equal(c.accountFromRecovery(key).pub, c.accountFromRecovery(key.toLowerCase().replace(/-/g, " ").replace(/0/g, "o")).pub);
  assert.throws(() => c.accountFromRecovery("ABCD"));
});

test("handshake works with and without a one-time key", () => {
  pair(true);
  pair(false);
});

test("long two-way conversation with random loss and reordering", () => {
  let { sa, sb } = pair();
  const inFlight: { to: "a" | "b"; env: c.Envelope; text: string }[] = [];
  let opened = 0;
  for (let i = 0; i < 400; i++) {
    const to = Math.random() < 0.5 ? "a" : "b";
    const text = `m${i} नमस्ते 👋`;
    inFlight.push({ to, text, env: c.encrypt(to === "b" ? sa : sb, c.utf8(text)) });
    while (inFlight.length > 6) {
      const [m] = inFlight.splice(Math.floor(Math.random() * inFlight.length), 1);
      if (Math.random() < 0.1) continue; // lost
      const r = c.decrypt(m.to === "a" ? sa : sb, m.env);
      assert.equal(c.fromUtf8(r.plaintext), m.text);
      if (m.to === "a") sa = r.session;
      else sb = r.session;
      opened++;
    }
  }
  assert.ok(opened > 300);
});

test("a replayed message is rejected", () => {
  const { sa, sb, first } = pair();
  assert.throws(() => c.decrypt(sb, first), c.SessionError);
  const env = c.encrypt(sa, c.utf8("once"));
  assert.throws(() => c.decrypt(c.decrypt(sb, env).session, env), c.SessionError);
});

test("a replayed handshake is rejected once its one-time key is used", () => {
  const { b, first } = pair();
  delete b.device.otks[first.x!.otk!];
  assert.throws(() => c.acceptSession(b.device, first.x!), /one-time/);
});

test("tampering fails and leaves the session usable", () => {
  const { sa, sb } = pair();
  const env = c.encrypt(sa, c.utf8("pay 10"));
  const bytes = c.unb64(env.c);
  bytes[3] ^= 1;
  assert.throws(() => c.decrypt(sb, { ...env, c: c.b64(bytes) }), /authentication/);
  assert.throws(() => c.decrypt(sb, { ...env, h: { ...env.h, pn: 5 } }), /authentication/);
  assert.equal(c.fromUtf8(c.decrypt(sb, env).plaintext), "pay 10");
});

test("forward secrecy: a stolen session can't open earlier messages", () => {
  const { sa, sb } = pair();
  const old = c.encrypt(sa, c.utf8("old secret"));
  const stolen = structuredClone(c.decrypt(sb, old).session);
  assert.throws(() => c.decrypt(stolen, old));
});

test("post-compromise security: a stolen session is locked out after a round trip", () => {
  let { sa, sb } = pair();
  const stolen = structuredClone(sb);
  sa = c.decrypt(sa, c.encrypt(sb, c.utf8("reply"))).session;
  const s2 = c.decrypt(sb, c.encrypt(sa, c.utf8("again")));
  sb = s2.session;
  sa = c.decrypt(sa, c.encrypt(sb, c.utf8("fresh keys"))).session;
  const later = c.encrypt(sa, c.utf8("safe again"));
  assert.throws(() => c.decrypt(stolen, later));
  assert.equal(c.fromUtf8(c.decrypt(sb, later).plaintext), "safe again");
});

test("a server can't inject its own device or prekeys", () => {
  const a = person("a");
  const b = person("b");
  const evil = person("evil");
  assert.throws(() => c.startSession(a.device, bundle(evil.device), b.account.pub), /certified/);
  const mixed = { ...bundle(b.device), spk: c.publicSignedKeys(evil.device).spk };
  assert.throws(() => c.startSession(a.device, mixed, b.account.pub), /signature/);
});

test("content: padding hides length; body, chat and id are bound", () => {
  const ref = { chatId: "c1", messageId: "m1", senderDevice: "d1" };
  const short = c.sealContent({ text: "ok" }, ref);
  const longer = c.sealContent({ text: "x".repeat(150) }, ref);
  assert.equal(short.body.length, longer.body.length);
  assert.deepEqual(c.openContent(short.body, short.secret, ref), { text: "ok" });
  assert.throws(() => c.openContent(short.body, short.secret, { ...ref, chatId: "c2" }));
  // Knowing the content key isn't enough to forge a different body for the same envelope.
  assert.throws(() => c.openContent(longer.body, short.secret, ref), /altered/);
});

test("files round-trip and detect tampering", () => {
  const data = new Uint8Array(100_000).map((_, i) => i);
  const { sealed, key } = c.sealFile(data);
  assert.ok(c.equal(c.openFile(sealed, key), data));
  sealed[5000] ^= 1;
  assert.throws(() => c.openFile(sealed, key));
});

test("safety number matches on both sides and changes with the key", () => {
  const a = { id: "u1", key: person("a").account.pub };
  const b = { id: "u2", key: person("b").account.pub };
  assert.match(c.safetyNumber(a, b), /^\d{60}$/);
  assert.equal(c.safetyNumber(a, b), c.safetyNumber(b, a));
  assert.notEqual(c.safetyNumber(a, b), c.safetyNumber(a, { id: "u2", key: person("x").account.pub }));
});

test("key rotation keeps late handshakes working for two generations", () => {
  const a = person("a");
  const b = person("b");
  const env = c.encrypt(c.startSession(a.device, bundle(b.device), b.account.pub), c.utf8("late"));
  c.rotateSignedKeys(b.device);
  c.rotateSignedKeys(b.device);
  assert.equal(c.fromUtf8(c.decrypt(c.acceptSession(b.device, env.x!), env).plaintext), "late");
  c.rotateSignedKeys(b.device);
  assert.throws(() => c.acceptSession(b.device, env.x!), /expired/);
});
