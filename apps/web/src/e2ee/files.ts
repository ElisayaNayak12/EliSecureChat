/**
 * End-to-end encrypted attachments. The file is encrypted before upload with its own AES-256-GCM key; that key, the
 * real name and the type travel inside the encrypted message: "::file:<base64 JSON>::caption".
 * The server stores bytes it can't identify.
 */
import { b64 } from "./envelope";

export type FileSecret = { key: string; iv: string; name: string; mime: string; size: number };

const RE = /^::file:([A-Za-z0-9+/=]{20,2000})::([\s\S]*)$/;
const AAD = new TextEncoder().encode("sc-file-v1");
const importKey = (raw: BufferSource, use: KeyUsage) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, [use]);

export async function encryptFile(bytes: Uint8Array<ArrayBuffer>, info: { name: string; mime: string }): Promise<{ sealed: ArrayBuffer; secret: FileSecret }> {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, await importKey(key, "encrypt"), bytes);
  return { sealed, secret: { key: b64.from(key), iv: b64.from(iv), name: info.name.slice(0, 200), mime: info.mime, size: bytes.length } };
}

export async function decryptFile(sealed: ArrayBuffer, secret: FileSecret): Promise<ArrayBuffer> {
  return crypto.subtle.decrypt({ name: "AES-GCM", iv: b64.to(secret.iv), additionalData: AAD }, await importKey(b64.to(secret.key), "decrypt"), sealed);
}

export function fileText(secret: FileSecret, caption: string) {
  return `::file:${b64.from(new TextEncoder().encode(JSON.stringify(secret)))}::${caption}`;
}

export function parseFile(text: string): { secret: FileSecret; caption: string } | null {
  const m = RE.exec(text);
  if (!m) return null;
  try {
    const s = JSON.parse(new TextDecoder().decode(b64.to(m[1]))) as FileSecret;
    if ([s.key, s.iv, s.name, s.mime].some((v) => typeof v !== "string") || typeof s.size !== "number") return null;
    return { secret: s, caption: m[2] };
  } catch {
    return null;
  }
}

/** Types a browser can show without being able to run anything. Everything else is only offered as a download. */
export const canShow = (mime: string) => /^(image\/(jpeg|png|webp|gif)|audio\/(webm|ogg|mpeg|mp4|wav)|video\/(mp4|webm))$/.test(mime.split(";")[0]);

/** Redraws photos before sending, which drops hidden data such as the GPS location and camera serial number. */
export async function withoutMetadata(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) return file;
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext("2d")!.drawImage(image, 0, 0);
  image.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, file.type, 0.9));
  // Never fall back to the original: that would send the location the person expects to be removed.
  if (!blob) throw new Error("This photo couldn't be prepared. Try a smaller one.");
  return new File([blob], file.name, { type: blob.type });
}
