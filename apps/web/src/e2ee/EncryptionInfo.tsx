import { useEffect, useState } from "react";
import { e2ee } from "./e2ee";
import { securityPattern } from "./pattern";

type Props = { chatId: string | null; peerId?: string; peerName?: string };

/** Encryption status, security code and verification for a 1:1 chat. */
export default function EncryptionInfo({ chatId, peerId, peerName }: Props) {
  const [code, setCode] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const notice = chatId ? e2ee.keyChangeNotices.get(chatId) : undefined;
  const trust = chatId && peerId ? e2ee.trustOf(chatId, peerId) : null;
  const name = peerName ?? "the other person";

  useEffect(() => {
    setCode(null);
    setErr(null);
  }, [chatId, peerId]);

  const run = async (work: () => Promise<unknown>) => {
    try {
      setErr(null);
      await work();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="e2ee-info">
      <span className="info-value">
        {e2ee.ready ? "🔒 End-to-end encrypted. Only the people in this chat can read messages, photos and files, or listen to calls." : "Encryption is starting on this device…"}
      </span>
      {e2ee.alarm && <span className="e2ee-notice e2ee-alarm" role="alert">{e2ee.alarm}</span>}
      {trust === "review" && <span className="e2ee-notice">{name} has a new device since you verified them. Compare codes again.</span>}
      {trust === "verified" && <span className="e2ee-verified">✓ You verified {name}</span>}
      {notice && trust !== "review" && <span className="e2ee-notice">{notice}</span>}
      {chatId && peerId && e2ee.ready && (
        <>
          {!code ? (
            <button className="btn btn-secondary btn-xs" onClick={() => void run(async () => setCode(await e2ee.safetyCodeFor(chatId, peerId)))}>Verify security code</button>
          ) : (
            <div className="e2ee-code" aria-label="Security code" style={{ backgroundImage: securityPattern(code) }}>
              <code>{code}</code>
              <span>Compare this code with {name}'s screen, in person or on a call. If every digit matches, nobody is intercepting your messages.</span>
              {trust !== "verified" && <button className="btn btn-primary btn-xs" onClick={() => void run(() => e2ee.setVerified(chatId, peerId, true))}>The codes match</button>}
            </div>
          )}
          {trust && <button className="btn btn-secondary btn-xs" onClick={() => void run(() => e2ee.setVerified(chatId, peerId, false))}>Remove verification</button>}
          {err && <span className="e2ee-notice">{err}</span>}
        </>
      )}
    </div>
  );
}
