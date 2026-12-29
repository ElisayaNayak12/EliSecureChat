import { useEffect, useState } from "react";
import type { Message } from "../types";
import { canShow, decryptFile, type FileSecret } from "./files";

const cache = new Map<string, Promise<string>>();

/** Downloads the sealed file, decrypts it here, and returns a local blob: address for it. */
function openFile(url: string, secret: FileSecret): Promise<string> {
  let opened = cache.get(secret.key);
  if (!opened) {
    opened = (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const plain = await decryptFile(await res.arrayBuffer(), secret);
      return URL.createObjectURL(new Blob([plain], { type: canShow(secret.mime) ? secret.mime : "application/octet-stream" }));
    })();
    opened.catch(() => cache.delete(secret.key));
    cache.set(secret.key, opened);
  }
  return opened;
}

/** Forgets every decrypted file (on sign-out). */
export function forgetOpenedFiles() {
  for (const url of cache.values()) void url.then((u) => URL.revokeObjectURL(u), () => undefined);
  cache.clear();
}

/** A photo, voice message or file. `secret` is missing on messages from before files were encrypted. */
export default function SecureMedia({ message: m, secret, resolveUrl }: { message: Message; secret?: FileSecret; resolveUrl: (url?: string) => string }) {
  const [opened, setOpened] = useState<{ url?: string; failed?: boolean }>({});
  const mime = (m.mimeType ?? "").split(";")[0];
  const auto = mime.startsWith("image/") || mime.startsWith("audio/");

  const open = async () => {
    if (!secret) return resolveUrl(m.attachmentUrl);
    try {
      const url = await openFile(resolveUrl(m.attachmentUrl), secret);
      setOpened({ url });
      return url;
    } catch {
      setOpened({ failed: true });
      return null;
    }
  };
  useEffect(() => {
    if (secret && auto) void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secret?.key]);

  const src = secret ? opened.url : resolveUrl(m.attachmentUrl);
  if (opened.failed) {
    return (
      <button type="button" className="attachment-problem" onClick={() => { setOpened({}); void open(); }}>
        This file couldn't be opened. Try again
      </button>
    );
  }
  if (mime.startsWith("audio/")) {
    return src ? <audio className="attachment-audio" controls preload="metadata" src={src} aria-label="Voice message" /> : <span className="attachment-opening">Decrypting…</span>;
  }
  if (mime.startsWith("image/")) {
    return src ? (
      <a href={src} target="_blank" rel="noreferrer" className="attachment-img-link">
        <img className="attachment-img-render" src={src} alt={m.fileName ?? "image"} />
      </a>
    ) : (
      <span className="attachment-opening attachment-opening-photo">Decrypting…</span>
    );
  }
  const save = async () => {
    const url = await open();
    if (!url) return;
    const a = document.createElement("a");
    a.href = url;
    a.download = m.fileName ?? "file";
    a.click();
  };
  return (
    <button type="button" className="attachment-file-download" onClick={() => void save()}>
      <span className="attachment-file-icon" aria-hidden="true">📁</span>
      <span className="attachment-file-details">
        <span className="attachment-file-name">{m.fileName ?? "Download File"}</span>
        {!!m.fileSize && <span className="attachment-file-size">{Math.ceil(m.fileSize / 1024)} KB</span>}
      </span>
    </button>
  );
}
