/**
 * Normalize user-facing language labels consistently without losing intended
 * mixed-case display names, and derive case-insensitive lookup keys.
 */
export function normalizeLanguageLabel(raw: string): string {
  const collapsed = raw.trim().replace(/\s+/g, " ");
  if (collapsed.length === 0) {
    return collapsed;
  }

  const isAllLower = collapsed === collapsed.toLowerCase();
  const isAllUpper = collapsed === collapsed.toUpperCase();
  if (isAllLower || isAllUpper) {
    return collapsed
      .toLowerCase()
      .replace(/(^|\s)\p{L}/gu, (match) => match.toUpperCase());
  }

  return collapsed;
}

/** Case-insensitive canonical key matching SQLite's `lower(target_language)`. */
export function languageLookupKey(raw: string): string {
  return normalizeLanguageLabel(raw).toLowerCase();
}
