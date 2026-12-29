import type { InMemoryStore } from "../store/in-memory.store";

/** Encrypted envelopes for large groups can be big, but not unbounded. Post-quantum key slots add ~1.5 KB per device. */
export const MAX_CONTENT = 262_144;

/** The server only relays end-to-end encrypted envelopes. Anything else would be readable here, so it is refused. */
export function contentProblem(content: unknown): "INVALID_CONTENT" | "NOT_ENCRYPTED" | null {
  if (typeof content !== "string" || !content || content.length > MAX_CONTENT) return "INVALID_CONTENT";
  return content.startsWith("e2e1:{") ? null : "NOT_ENCRYPTED";
}

/** Sharing a file gives the whole chat access to it, so only the person who uploaded it may do that. */
export function ownsUpload(store: InMemoryStore, userId: string, url: unknown): boolean {
  const fileName = typeof url === "string" ? /^\/api\/uploads\/([\w.-]+)$/.exec(url)?.[1] : undefined;
  return !!fileName && store.uploads.some((u) => u.fileName === fileName && u.ownerId === userId);
}
