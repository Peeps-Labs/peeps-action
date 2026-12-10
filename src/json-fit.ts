/**
 * Cutting text to what Peeps accepts. Peeps refuses a tool result over 512 KB
 * whole, and JSON is what it counts: XML's quotes cost two bytes each, a
 * control character six, and anything outside ASCII two to four.
 */

/** A value's size as JSON sends it. */
export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

/**
 * The length of the longest slice of `text` from `offset`, at most `maxChars`
 * characters, whose JSON is at most `maxBytes`. Found by halving, and never
 * longer than `maxBytes` characters, since every character costs at least one
 * byte. It never ends between a surrogate pair's halves.
 */
export function jsonFitLength(text: string, offset: number, maxChars: number, maxBytes: number): number {
  let lo = 0;
  let hi = Math.min(text.length - offset, maxChars, maxBytes);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (jsonBytes(text.slice(offset, offset + mid)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  const last = text.charCodeAt(offset + lo - 1);
  return lo > 0 && last >= 0xd800 && last <= 0xdbff ? lo - 1 : lo;
}
