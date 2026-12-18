/**
 * Clean a user-supplied vocabulary term for display:
 * Unicode NFC normalization, trimmed ends, and collapsed internal whitespace,
 * while preserving original casing, accents, diacritics, and punctuation.
 */
export function cleanVocabularyTerm(raw: string): string {
  return raw.normalize("NFC").trim().replace(/\s+/g, " ");
}

/**
 * Compute the canonical server-side duplicate-detection key for a vocabulary term.
 * Preserves accents and diacritics (e.g. "avó" !== "avô", "cafe" !== "café") while
 * folding case, whitespace, and canonically equivalent Unicode forms.
 */
export function normalizeVocabularyTerm(raw: string): string {
  return cleanVocabularyTerm(raw).toLowerCase();
}

/** Escape SQL LIKE wildcard characters so user search queries match literally. */
export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
}
