import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { b64, concat, equal, fromUtf8, random, unb64, utf8 } from "./bytes.ts";

/*
 * A message body is encrypted once under a random key. Each recipient device then receives
 * that key, plus a hash of the exact ciphertext, through its own ratchet session. The hash
 * stops a group member (or the server) from swapping the body for another one.
 */

const PAD = 256;

const contentAd = (chatId: string, messageId: string, senderDevice: string) =>
  utf8(`EliSecure/content/v1|${chatId}|${messageId}|${senderDevice}`);

/** Pads to 256-byte steps so the server can't tell "ok" from a paragraph. */
function pad(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil((bytes.length + 1) / PAD) * PAD);
  out.set(bytes);
  out[bytes.length] = 0x80;
  return out;
}

function unpad(bytes: Uint8Array): Uint8Array {
  let end = bytes.length - 1;
  while (end >= 0 && bytes[end] === 0) end--;
  if (bytes[end] !== 0x80) throw new Error("Bad padding");
  return bytes.subarray(0, end);
}

export type ContentRef = { chatId: string; messageId: string; senderDevice: string };

export function sealContent(value: unknown, ref: ContentRef): { body: string; secret: Uint8Array } {
  const key = random(32);
  const nonce = random(24);
  const ad = contentAd(ref.chatId, ref.messageId, ref.senderDevice);
  const sealed = concat(nonce, xchacha20poly1305(key, nonce, ad).encrypt(pad(utf8(JSON.stringify(value)))));
  return { body: b64(sealed), secret: concat(key, sha256(sealed)) };
}

export function openContent(body: string, secret: Uint8Array, ref: ContentRef): unknown {
  const sealed = unb64(body);
  if (secret.length !== 64 || !equal(sha256(sealed), secret.subarray(32))) throw new Error("Message body was altered");
  const ad = contentAd(ref.chatId, ref.messageId, ref.senderDevice);
  const plain = xchacha20poly1305(secret.subarray(0, 32), sealed.subarray(0, 24), ad).decrypt(sealed.subarray(24));
  return JSON.parse(fromUtf8(unpad(plain)));
}

/** Files get a one-off key that travels inside the encrypted message. */
export function sealFile(bytes: Uint8Array): { sealed: Uint8Array; key: string } {
  const key = random(32);
  const nonce = random(24);
  return { sealed: concat(nonce, xchacha20poly1305(key, nonce, utf8("EliSecure/file/v1")).encrypt(bytes)), key: b64(key) };
}

export function openFile(sealed: Uint8Array, key: string): Uint8Array {
  return xchacha20poly1305(unb64(key), sealed.subarray(0, 24), utf8("EliSecure/file/v1")).decrypt(sealed.subarray(24));
}
