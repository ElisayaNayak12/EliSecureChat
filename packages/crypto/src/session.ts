import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import {
  type Bundle,
  type DeviceIdentity,
  type DeviceSecrets,
  type KeyPair,
  publicDevice,
  verifyDevice,
  verifyPreKey,
  x25519Pair,
} from "./account.ts";
import { b64, concat, unb64, utf8 } from "./bytes.ts";

/*
 * Device-to-device sessions.
 *  - Handshake follows Signal's PQXDH: X25519 agreements plus one ML-KEM-768 encapsulation,
 *    so recorded traffic stays closed unless BOTH are broken.
 *  - Messages follow Signal's Double Ratchet: every message has its own key.
 * Specs: signal.org/docs/specifications/pqxdh and /doubleratchet
 */

const MAX_SKIP = 1000;
const MAX_STORED_SKIPPED = 2000;

export type Handshake = {
  from: DeviceIdentity;
  account: string;
  ek: string;
  spk: number;
  kem: number;
  ct: string;
  otk?: number;
};
export type Header = { dh: string; pn: number; n: number };
export type Envelope = { sid: string; h: Header; c: string; x?: Handshake };

export type Session = {
  sid: string;
  ad: string;
  root: string;
  self: KeyPair;
  peer: string | null;
  sendChain: string | null;
  recvChain: string | null;
  ns: number;
  nr: number;
  pn: number;
  skipped: Record<string, string>;
  /** Attached to outgoing messages until the other side answers. */
  handshake?: Handshake;
};

export class SessionError extends Error {}

const dh = (sec: string, pub: string) => x25519.getSharedSecret(unb64(sec), unb64(pub));

function handshakeSecret(parts: Uint8Array[]): string {
  const ikm = concat(new Uint8Array(32).fill(0xff), ...parts);
  return b64(hkdf(sha256, ikm, new Uint8Array(32), utf8("EliSecure/PQXDH/X25519+ML-KEM-768/v1"), 32));
}

const identityBytes = (d: DeviceIdentity) => concat(unb64(d.sign), unb64(d.dh));
const sessionId = (ek: string, ct: string) => b64(sha256(concat(unb64(ek), unb64(ct))).subarray(0, 16));

function ratchetRoot(root: string, shared: Uint8Array): [root: string, chain: string] {
  const out = hkdf(sha256, shared, unb64(root), utf8("EliSecure/root/v1"), 64);
  return [b64(out.subarray(0, 32)), b64(out.subarray(32))];
}

function ratchetChain(chain: string): [chain: string, messageKey: string] {
  const key = unb64(chain);
  return [b64(hmac(sha256, key, Uint8Array.of(2))), b64(hmac(sha256, key, Uint8Array.of(1)))];
}

function cipher(messageKey: string, session: Session, h: Header) {
  const out = hkdf(sha256, unb64(messageKey), undefined, utf8("EliSecure/message/v1"), 56);
  const ad = concat(unb64(session.ad), utf8(`${session.sid}|${h.dh}|${h.pn}|${h.n}`));
  return xchacha20poly1305(out.subarray(0, 32), out.subarray(32), ad);
}

/** Starts a session with a device whose certificate must chain to `accountKey`. */
export function startSession(me: DeviceSecrets, them: Bundle, accountKey: string): Session {
  if (!verifyDevice(them, accountKey)) throw new SessionError("Device isn't certified by this account");
  if (!verifyPreKey("spk", them.spk, them.sign) || !verifyPreKey("kem", them.kem, them.sign)) {
    throw new SessionError("Device keys have an invalid signature");
  }
  const ephemeral = x25519Pair();
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(unb64(them.kem.pub));
  const parts = [dh(me.dh.sec, them.spk.pub), dh(ephemeral.sec, them.dh), dh(ephemeral.sec, them.spk.pub)];
  if (them.otk) parts.push(dh(ephemeral.sec, them.otk.pub));
  const secret = handshakeSecret([...parts, sharedSecret]);
  const from = publicDevice(me);
  const ct = b64(cipherText);
  const self = x25519Pair();
  const [root, sendChain] = ratchetRoot(secret, dh(self.sec, them.spk.pub));
  return {
    sid: sessionId(ephemeral.pub, ct),
    ad: b64(concat(identityBytes(from), identityBytes(them))),
    root,
    self,
    peer: them.spk.pub,
    sendChain,
    recvChain: null,
    ns: 0,
    nr: 0,
    pn: 0,
    skipped: {},
    handshake: {
      from,
      account: me.accountKey,
      ek: ephemeral.pub,
      spk: them.spk.id,
      kem: them.kem.id,
      ct,
      ...(them.otk ? { otk: them.otk.id } : {}),
    },
  };
}

/** Opens a session from an incoming handshake. The caller consumes the one-time key after a successful decrypt. */
export function acceptSession(me: DeviceSecrets, x: Handshake): Session {
  if (!verifyDevice(x.from, x.account)) throw new SessionError("Sender's device isn't certified");
  const spk = me.spks.find((k) => k.id === x.spk);
  const kem = me.kems.find((k) => k.id === x.kem);
  if (!spk || !kem) throw new SessionError("Handshake uses keys that have expired");
  const parts = [dh(spk.sec, x.from.dh), dh(me.dh.sec, x.ek), dh(spk.sec, x.ek)];
  if (x.otk !== undefined) {
    const otk = me.otks[x.otk];
    if (!otk) throw new SessionError("Handshake reuses a one-time key");
    parts.push(dh(otk, x.ek));
  }
  const secret = handshakeSecret([...parts, ml_kem768.decapsulate(unb64(x.ct), unb64(kem.sec))]);
  return {
    sid: sessionId(x.ek, x.ct),
    ad: b64(concat(identityBytes(x.from), identityBytes(publicDevice(me)))),
    root: secret,
    self: { pub: spk.pub, sec: spk.sec },
    peer: null,
    sendChain: null,
    recvChain: null,
    ns: 0,
    nr: 0,
    pn: 0,
    skipped: {},
  };
}

/** Encrypts and advances `session` in place. Persist the session before sending the result. */
export function encrypt(session: Session, plaintext: Uint8Array): Envelope {
  if (!session.sendChain) throw new SessionError("Session can't send yet");
  const [next, messageKey] = ratchetChain(session.sendChain);
  const h: Header = { dh: session.self.pub, pn: session.pn, n: session.ns };
  const c = b64(cipher(messageKey, session, h).encrypt(plaintext));
  session.sendChain = next;
  session.ns += 1;
  return { sid: session.sid, h, c, ...(session.handshake ? { x: session.handshake } : {}) };
}

function skipTo(session: Session, until: number): void {
  if (until - session.nr > MAX_SKIP) throw new SessionError("Too many missing messages");
  if (!session.recvChain) return;
  while (session.nr < until) {
    const [next, messageKey] = ratchetChain(session.recvChain);
    session.skipped[`${session.peer}:${session.nr}`] = messageKey;
    session.recvChain = next;
    session.nr += 1;
  }
  const keys = Object.keys(session.skipped);
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_STORED_SKIPPED))) delete session.skipped[key];
}

/** Returns the plaintext and the advanced session. The input is untouched, so a forged message can't corrupt it. */
export function decrypt(current: Session, env: Envelope): { session: Session; plaintext: Uint8Array } {
  const { h } = env;
  if (env.sid !== current.sid) throw new SessionError("Message belongs to another session");
  if (!Number.isSafeInteger(h.n) || !Number.isSafeInteger(h.pn) || h.n < 0 || h.pn < 0) {
    throw new SessionError("Malformed header");
  }
  const session: Session = structuredClone(current);
  const skippedId = `${h.dh}:${h.n}`;
  let messageKey = session.skipped[skippedId];
  if (messageKey) {
    delete session.skipped[skippedId];
  } else {
    if (h.dh !== session.peer) {
      skipTo(session, h.pn);
      const [root, recvChain] = ratchetRoot(session.root, dh(session.self.sec, h.dh));
      session.pn = session.ns;
      session.ns = 0;
      session.nr = 0;
      session.peer = h.dh;
      session.recvChain = recvChain;
      session.self = x25519Pair();
      [session.root, session.sendChain] = ratchetRoot(root, dh(session.self.sec, h.dh));
    }
    if (h.n < session.nr) throw new SessionError("Message was already opened");
    skipTo(session, h.n);
    [session.recvChain, messageKey] = ratchetChain(session.recvChain!);
    session.nr += 1;
  }
  let plaintext: Uint8Array;
  try {
    plaintext = cipher(messageKey, session, h).decrypt(unb64(env.c));
  } catch {
    throw new SessionError("Message failed authentication");
  }
  delete session.handshake;
  return { session, plaintext };
}
