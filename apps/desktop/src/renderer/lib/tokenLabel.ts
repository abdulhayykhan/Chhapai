/**
 * Token labels from the API already include the leading "#" (e.g. "#047").
 * Normalize for display so the UI never shows a double hash ("##047"),
 * while still handling legacy labels without the prefix.
 */
export function formatTokenLabel(tokenLabel: string): string {
  const trimmed = String(tokenLabel ?? "").trim().replace(/^#+/, "");
  return trimmed ? `#${trimmed}` : "#";
}
