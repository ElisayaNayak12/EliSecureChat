/**
 * What the two people in a call send each other besides sound and picture: captions, sign translations and which sign
 * language each one uses. It travels in a WebRTC data channel, encrypted end to end like the call itself. The other
 * device's messages are checked here before anything is shown.
 */

export type TranslationSource = "speech" | "sign" | "typed";

/** A caption or translation one participant sends to the other during a call. */
export type TranslationPayload = {
  source: TranslationSource;
  text: string;
  final: boolean;
  /** 0..1 from the producing model, or null when not model-produced (typed text). */
  confidence: number | null;
  gloss?: string[];
  language: string;
  /** Which local engine produced it, e.g. "whisper-tiny.en" or "personal-dtw". Shown to the receiver. */
  engine: string;
  corrected?: boolean;
};

/** What a participant tells the other side when a call connects: which sign language they read (if any). */
/** What each side shares when a call connects (and again when they change it). */
export type CallMode = "standard" | "deaf-hearing" | "deaf-deaf";
export type CallProfile = { signLanguage: string | null; mode?: CallMode; medical?: boolean };

const SIGN_LANGUAGES = new Set(["isl", "asl", "bsl", "auslan"]);
const MODES = new Set<CallMode>(["standard", "deaf-hearing", "deaf-deaf"]);

export function parseProfile(data: unknown): CallProfile | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  const v = d.signLanguage;
  let signLanguage: string | null;
  if (v === null || v === undefined) signLanguage = null;
  else if (typeof v !== "string" || !SIGN_LANGUAGES.has(v)) return null;
  else signLanguage = v;
  const out: CallProfile = { signLanguage };
  if (d.mode !== undefined) {
    if (typeof d.mode !== "string" || !MODES.has(d.mode as CallMode)) return null;
    out.mode = d.mode as CallMode;
  }
  if (d.medical !== undefined) {
    if (typeof d.medical !== "boolean") return null;
    out.medical = d.medical;
  }
  return out;
}

export function parseTranslation(data: unknown): TranslationPayload | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  if (d.source !== "speech" && d.source !== "sign" && d.source !== "typed") return null;
  if (typeof d.text !== "string") return null;
  const text = d.text.trim();
  if (!text || text.length > 500) return null;
  if (typeof d.final !== "boolean") return null;
  let confidence: number | null = null;
  if (d.confidence !== null && d.confidence !== undefined) {
    if (typeof d.confidence !== "number" || !Number.isFinite(d.confidence) || d.confidence < 0 || d.confidence > 1) return null;
    confidence = Math.round(d.confidence * 1000) / 1000;
  }
  if (typeof d.language !== "string" || d.language.length > 20) return null;
  if (typeof d.engine !== "string" || !d.engine || d.engine.length > 60) return null;
  let gloss: string[] | undefined;
  if (d.gloss !== undefined) {
    if (!Array.isArray(d.gloss) || d.gloss.length > 20 || !d.gloss.every((g) => typeof g === "string" && g.length <= 60)) return null;
    gloss = d.gloss as string[];
  }
  return {
    source: d.source,
    text,
    final: d.final,
    confidence,
    gloss,
    language: d.language,
    engine: d.engine,
    corrected: d.corrected === true,
  };
}
