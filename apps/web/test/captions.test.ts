/** Messages from the other person's device during a call are validated before they are shown. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseProfile, parseTranslation } from "../src/call/captions";

test("parseTranslation enforces source, length, confidence range and engine", () => {
  const ok = parseTranslation({ source: "sign", text: " Hello ", final: true, confidence: 0.91234, language: "en-IN", engine: "personal-dtw", gloss: ["HELLO"] });
  assert.equal(ok?.text, "Hello");
  assert.equal(ok?.confidence, 0.912);
  assert.equal(parseTranslation({ source: "sign", text: "x", final: true, confidence: 1.5, language: "en", engine: "e" }), null);
  assert.equal(parseTranslation({ source: "magic", text: "x", final: true, confidence: null, language: "en", engine: "e" }), null);
  assert.equal(parseTranslation({ source: "typed", text: "x".repeat(501), final: true, confidence: null, language: "en", engine: "e" }), null);
});

test("parseProfile accepts known sign languages and modes only", () => {
  assert.deepEqual(parseProfile({ signLanguage: "asl", mode: "deaf-deaf", medical: true }), { signLanguage: "asl", mode: "deaf-deaf", medical: true });
  assert.deepEqual(parseProfile({ signLanguage: null }), { signLanguage: null });
  assert.equal(parseProfile({ signLanguage: "klingon" }), null);
  assert.equal(parseProfile({ signLanguage: "asl", mode: "party" }), null);
});
