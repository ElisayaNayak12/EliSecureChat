/** Hybrid post-quantum envelopes, key pinning, full security codes, encrypted files and the private pattern. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { decryptEnvelope, deviceFingerprint, encryptEnvelope, exportPublic, generateDeviceKeys, kemKeyIsGenuine, safetyCode, type DeviceKeys, type PublicDevice } from "../src/e2ee/envelope";
import { decryptFile, encryptFile, fileText, parseFile } from "../src/e2ee/files";
import { kem } from "../src/e2ee/kem";
import { securityPattern } from "../src/e2ee/pattern";
import { checkPins, emptyPins, needsReview, SwappedKeysError } from "../src/e2ee/pins";

async function device(userId: string, id: string, pq = true): Promise<{ keys: DeviceKeys; pub: PublicDevice }> {
  const keys: DeviceKeys = { ...(await generateDeviceKeys(id)), ...(pq ? { kem: kem.generate() } : {}) };
  return { keys, pub: { deviceId: id, userId, ...(await exportPublic(keys)) } };
}

test("hybrid: browsers get a post-quantum slot, the phone app a classical one, and both can read", async () => {
  const [alice, bob, phone] = [await device("alice", "a"), await device("bob", "b"), await device("bob", "phone", false)];
  const env = await encryptEnvelope({ plaintext: "hi", chatId: "c", senderId: "alice", sender: alice.keys, recipients: [bob.pub, phone.pub], kem });
  assert.ok(env.keys.b.kem && !env.keys.phone.kem);
  for (const me of [bob.keys, phone.keys]) {
    assert.deepEqual(await decryptEnvelope({ envelope: env, chatId: "c", senderId: "alice", me, senderSigningKey: alice.pub.signingKey, kem }), { ok: true, text: "hi", verified: true });
  }
});

test("hybrid: the message stays closed without the ML-KEM secret, or if its ciphertext is changed or removed", async () => {
  const [alice, bob] = [await device("alice", "a"), await device("bob", "b")];
  const env = await encryptEnvelope({ plaintext: "hi", chatId: "c", senderId: "alice", sender: alice.keys, recipients: [bob.pub], kem });
  const open = (envelope: typeof env, me: DeviceKeys) => decryptEnvelope({ envelope, chatId: "c", senderId: "alice", me, senderSigningKey: alice.pub.signingKey, kem });
  // An attacker who broke P-256 has the agreement key but not the ML-KEM secret.
  assert.equal((await open(env, { ...bob.keys, kem: kem.generate() })).ok, false);
  const { kem: ct, ...classical } = env.keys.b;
  assert.equal((await open({ ...env, keys: { b: classical } }, bob.keys)).ok, false);
  assert.equal((await open({ ...env, keys: { b: { ...classical, kem: `${ct![0] === "A" ? "B" : "A"}${ct!.slice(1)}` } } }, bob.keys)).ok, false);
});

test("a post-quantum key only counts when the device signed it", async () => {
  const [bob, eve] = [await device("bob", "b"), await device("eve", "e")];
  assert.equal(await kemKeyIsGenuine(bob.pub), true);
  assert.equal(await kemKeyIsGenuine({ ...bob.pub, kemKey: eve.pub.kemKey, kemSig: eve.pub.kemSig }), false);
});

test("the security code changes when ANY key is swapped, including only the encryption key", async () => {
  const [alice, bob, eve] = [await device("alice", "a"), await device("bob", "b"), await device("eve", "e")];
  const code = (peer: PublicDevice) => safetyCode({ userId: "alice", devices: [deviceFingerprint(alice.pub)] }, { userId: "bob", devices: [deviceFingerprint(peer)] });
  const honest = await code(bob.pub);
  // Version 1 of the code missed exactly this: same signing key, attacker's encryption key.
  assert.notEqual(await code({ ...bob.pub, agreementKey: eve.pub.agreementKey }), honest);
  assert.notEqual(await code({ ...bob.pub, kemKey: eve.pub.kemKey }), honest);
});

test("pins: new devices are noticed, changed keys are refused, and verified people need a new check", async () => {
  const d = (deviceId: string, over: Partial<PublicDevice> = {}): PublicDevice => ({ userId: "bob", deviceId, agreementKey: "A" + deviceId, signingKey: "S" + deviceId, ...over });
  const first = checkPins(emptyPins(), [d("1")]);
  assert.deepEqual(first.newDevicesOf, [], "first contact is not a change");
  assert.throws(() => checkPins(first.next, [d("1", { agreementKey: "evil" })]), SwappedKeysError);
  assert.throws(() => checkPins(first.next, [d("1", { signingKey: "evil" })]), SwappedKeysError);
  const upgraded = checkPins(first.next, [d("1", { kemKey: "K" })]);
  assert.deepEqual(upgraded.newDevicesOf, []);
  assert.throws(() => checkPins(upgraded.next, [d("1")]), SwappedKeysError, "hiding the post-quantum key is a downgrade");
  const second = checkPins(upgraded.next, [d("1", { kemKey: "K" }), d("2")]);
  assert.deepEqual(second.newDevicesOf, ["bob"]);
  const state = { ...second.next, verified: { bob: ["1"] } };
  assert.equal(needsReview(state, "bob", ["1"]), false);
  assert.equal(needsReview(state, "bob", ["1", "2"]), true);
  assert.equal(needsReview(state, "carol", ["9"]), false);
});

test("files: round trip, tamper detection, and details hidden in the message", async () => {
  const data = new Uint8Array(new ArrayBuffer(50_000)).map((_, i) => i);
  const { sealed, secret } = await encryptFile(data, { name: "छुट्टी 🏖.jpg", mime: "image/jpeg" });
  assert.deepEqual(new Uint8Array(await decryptFile(sealed, secret)), data);
  assert.deepEqual(parseFile(fileText(secret, "Our\nholiday")), { secret, caption: "Our\nholiday" });
  assert.equal(parseFile("::file:not-json-at-all-but-long==::x"), null);
  assert.equal(parseFile("hello"), null);
  new Uint8Array(sealed)[100] ^= 1;
  await assert.rejects(decryptFile(sealed, secret));
});

test("private pattern: same code gives the same pattern, another code a different one", () => {
  const code = "12345 67890 12345 67890 12345 67890 12345 67890 12345 67890 12345 67890";
  assert.equal(securityPattern(code), securityPattern(code));
  assert.notEqual(securityPattern(code), securityPattern(code.replace("12345", "98765")));
});
