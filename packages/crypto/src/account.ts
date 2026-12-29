import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { b64, concat, random, unb64, utf8 } from "./bytes.ts";

/*
 * Account key: an Ed25519 key derived from the recovery key. It certifies devices and
 * is the only thing contacts have to trust. It is never stored on a device, so neither
 * the server nor a stolen device can add another device to the account.
 */

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32
const RECOVERY_BYTES = 20; // 160 bits -> 32 characters

export type KeyPair = { pub: string; sec: string };
export type DeviceIdentity = { id: string; sign: string; dh: string; cert: string };
export type SignedPub = { id: number; pub: string; sig: string };
export type PreKeys = { spk: SignedPub; kem: SignedPub; otks: { id: number; pub: string }[] };
export type Bundle = DeviceIdentity & { spk: SignedPub; kem: SignedPub; otk?: { id: number; pub: string } };

export type DeviceSecrets = {
  id: string;
  sign: KeyPair;
  dh: KeyPair;
  cert: string;
  accountKey: string;
  /** Newest first. Old ones are kept briefly so messages in flight still open. */
  spks: (SignedPub & { sec: string })[];
  kems: (SignedPub & { sec: string })[];
  otks: Record<number, string>;
  nextId: number;
  rotatedAt: number;
};

export function newRecoveryKey(): string {
  const bytes = random(RECOVERY_BYTES);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(value >>> bits) & 31];
      value &= (1 << bits) - 1;
    }
  }
  return out.match(/.{4}/g)!.join("-");
}

function parseRecoveryKey(text: string): Uint8Array {
  const clean = text.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (clean.length !== 32) throw new Error("A recovery key has 32 letters and numbers.");
  const out = new Uint8Array(RECOVERY_BYTES);
  let bits = 0;
  let value = 0;
  let index = 0;
  for (const char of clean) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) throw new Error(`“${char}” can't appear in a recovery key.`);
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (value >>> bits) & 255;
      value &= (1 << bits) - 1;
    }
  }
  return out;
}

export function accountFromRecovery(recoveryKey: string): KeyPair {
  const seed = hkdf(sha256, parseRecoveryKey(recoveryKey), undefined, utf8("EliSecure/account/v1"), 32);
  return { pub: b64(ed25519.getPublicKey(seed)), sec: b64(seed) };
}

export const recoveryStatement = (username: string, nonce: string) => utf8(`EliSecure/recover/v1|${username}|${nonce}`);

export function signRecovery(account: KeyPair, username: string, nonce: string): string {
  return b64(ed25519.sign(recoveryStatement(username, nonce), unb64(account.sec)));
}

const certStatement = (id: string, sign: string, dh: string) => utf8(`EliSecure/device/v1|${id}|${sign}|${dh}`);
const preKeyStatement = (kind: "spk" | "kem", id: number, pub: string) => utf8(`EliSecure/${kind}/v1|${id}|${pub}`);

function verify(sig: string, message: Uint8Array, pub: string): boolean {
  try {
    return ed25519.verify(unb64(sig), message, unb64(pub), { zip215: false });
  } catch {
    return false;
  }
}

export const verifyDevice = (device: DeviceIdentity, accountKey: string): boolean =>
  verify(device.cert, certStatement(device.id, device.sign, device.dh), accountKey);

export const verifyPreKey = (kind: "spk" | "kem", key: SignedPub, signKey: string): boolean =>
  verify(key.sig, preKeyStatement(kind, key.id, key.pub), signKey);

export function x25519Pair(): KeyPair {
  const pair = x25519.keygen();
  return { pub: b64(pair.publicKey), sec: b64(pair.secretKey) };
}

export function createDevice(account: KeyPair, id: string, now = Date.now()): DeviceSecrets {
  const signPair = ed25519.keygen();
  const sign = { pub: b64(signPair.publicKey), sec: b64(signPair.secretKey) };
  const dh = x25519Pair();
  const device: DeviceSecrets = {
    id,
    sign,
    dh,
    cert: b64(ed25519.sign(certStatement(id, sign.pub, dh.pub), unb64(account.sec))),
    accountKey: account.pub,
    spks: [],
    kems: [],
    otks: {},
    nextId: 1,
    rotatedAt: 0,
  };
  rotateSignedKeys(device, now);
  return device;
}

/** Replaces the medium-term keys. The two previous generations stay usable for late messages. */
export function rotateSignedKeys(device: DeviceSecrets, now = Date.now()): void {
  const signSec = unb64(device.sign.sec);
  const spk = x25519Pair();
  const spkId = device.nextId++;
  device.spks.unshift({ id: spkId, ...spk, sig: b64(ed25519.sign(preKeyStatement("spk", spkId, spk.pub), signSec)) });
  const kem = ml_kem768.keygen();
  const kemId = device.nextId++;
  const kemPub = b64(kem.publicKey);
  device.kems.unshift({
    id: kemId,
    pub: kemPub,
    sec: b64(kem.secretKey),
    sig: b64(ed25519.sign(preKeyStatement("kem", kemId, kemPub), signSec)),
  });
  device.spks.length = Math.min(device.spks.length, 3);
  device.kems.length = Math.min(device.kems.length, 3);
  device.rotatedAt = now;
}

export function makeOneTimeKeys(device: DeviceSecrets, count: number): { id: number; pub: string }[] {
  return Array.from({ length: count }, () => {
    const pair = x25519Pair();
    const id = device.nextId++;
    device.otks[id] = pair.sec;
    return { id, pub: pair.pub };
  });
}

export const publicDevice = (d: DeviceSecrets): DeviceIdentity => ({ id: d.id, sign: d.sign.pub, dh: d.dh.pub, cert: d.cert });

export function publicSignedKeys(d: DeviceSecrets): { spk: SignedPub; kem: SignedPub } {
  const strip = ({ id, pub, sig }: SignedPub) => ({ id, pub, sig });
  return { spk: strip(d.spks[0]), kem: strip(d.kems[0]) };
}

function fingerprint(userId: string, accountKey: string): string {
  const key = unb64(accountKey);
  let hash = concat(utf8("EliSecure/safety/v1"), key, utf8(userId));
  for (let i = 0; i < 5200; i++) hash = sha512(concat(hash, key));
  let digits = "";
  for (let i = 0; i < 30; i += 5) {
    const n = hash[i] * 2 ** 32 + ((hash[i + 1] << 24) >>> 0) + (hash[i + 2] << 16) + (hash[i + 3] << 8) + hash[i + 4];
    digits += String(n % 100000).padStart(5, "0");
  }
  return digits;
}

/** 60 digits that are identical on both sides only if no one swapped a key in the middle. */
export function safetyNumber(a: { id: string; key: string }, b: { id: string; key: string }): string {
  return [fingerprint(a.id, a.key), fingerprint(b.id, b.key)].sort().join("");
}
