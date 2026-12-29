/**
 * Validation for WebRTC call signalling. Pure functions so they can be unit-tested without sockets.
 *
 * Offers and answers arrive as end-to-end encrypted envelopes signed by the caller's device. They contain the DTLS
 * fingerprints, so if this server could read or change them it could sit in the middle of a call. Captions and sign
 * translations travel inside the call itself (WebRTC data channel) and never reach the server.
 */

export type CallSignalData =
  | { type: "offer" | "answer"; sealed: string }
  | { type: "ice"; candidate: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null } };

const MAX_SEALED = 262_144;

export function parseSignal(data: unknown): CallSignalData | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  if (d.type === "offer" || d.type === "answer") {
    return typeof d.sealed === "string" && d.sealed.startsWith("e2e1:{") && d.sealed.length <= MAX_SEALED ? { type: d.type, sealed: d.sealed } : null;
  }
  if (d.type === "ice" && typeof d.candidate === "object" && d.candidate !== null) {
    const c = d.candidate as Record<string, unknown>;
    if (typeof c.candidate !== "string" || c.candidate.length > 2000) return null;
    return {
      type: "ice",
      candidate: {
        candidate: c.candidate,
        sdpMid: typeof c.sdpMid === "string" ? c.sdpMid : null,
        sdpMLineIndex: typeof c.sdpMLineIndex === "number" ? c.sdpMLineIndex : null,
      },
    };
  }
  return null;
}
