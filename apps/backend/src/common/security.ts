import { createHash, createPublicKey, randomBytes, scrypt, timingSafeEqual, verify } from "crypto";
import { HttpException } from "@nestjs/common";
import { config } from "./config";

const SCRYPT = { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((done, fail) =>
    scrypt(password.normalize("NFKC"), salt, 32, SCRYPT, (err, key) => (err ? fail(err) : done(key))),
  );

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("base64url")}.${(await derive(password, salt)).toString("base64url")}`;
}

const decoy = hashPassword(randomBytes(16).toString("hex"));

/** Takes the same time whether or not the account exists. */
export async function checkPassword(password: string, stored: string | undefined): Promise<boolean> {
  const [salt, hash] = (stored ?? (await decoy)).split(".");
  const derived = await derive(password, Buffer.from(salt, "base64url"));
  return timingSafeEqual(derived, Buffer.from(hash, "base64url")) && stored !== undefined;
}

export const newToken = () => randomBytes(32).toString("base64url");
/** Only hashes are stored, so a leaked database contains no usable logins. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("base64url");

export function verifyEd25519(sig: string, message: string, publicKey: string): boolean {
  try {
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
    return verify(null, Buffer.from(message), key, Buffer.from(sig, "base64url"));
  } catch {
    return false;
  }
}

const windows = new Map<string, { count: number; resetAt: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [key, w] of windows) if (w.resetAt < now) windows.delete(key);
}, 60_000).unref();

export function rateLimit(key: string, max: number, seconds: number): void {
  if (!config.rateLimits) return;
  const now = Date.now();
  const w = windows.get(key);
  if (!w || w.resetAt < now) {
    windows.set(key, { count: 1, resetAt: now + seconds * 1000 });
  } else if (++w.count > max) {
    throw new HttpException("RATE_LIMITED", 429);
  }
}
