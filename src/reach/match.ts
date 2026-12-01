/**
 * Whether a route matcher meets a path a test touched. The matcher is applied to
 * the raw path, so `/peepsai/test-cases` meets `/:orgSlug/test-cases` without
 * anyone folding `peepsai`. A footprint's folded `:id` was an opaque segment and
 * could have been anything, so it meets a literal too.
 *
 * `*+` (PQA-3201 A3) is one or more whole segments with the rest of the matcher still to
 * meet after them: an interpolated value that may hold `/`. An escaped `%2F` stays inside its
 * segment. Peeps' `route-match.vectors.json`, copied into `test/fixtures/evidence/`, pins it
 * with Peeps' own matcher.
 */
export function surfaceMeetsPath(surface: string, path: string): boolean {
  const want = segments(surface);
  const have = segments(path);
  if (want.includes(MANY)) return manyMeet(want, have);
  for (let i = 0; i < want.length; i++) {
    const segment = want[i]!;
    if (segment === "**") return true;
    if (segment === "*") return i < have.length;
    if (i >= have.length) return false;
    if (segment.startsWith(":") || have[i] === ":id") continue;
    const wanted = readable(segment);
    const had = readable(have[i]!);
    // What can't be decoded could be anything, so it meets.
    if (wanted !== null && had !== null && wanted !== had) return false;
  }
  return want.length === have.length;
}

/** A footprint's path is percent-encoded and a route's isn't, and a `;parameter` isn't the path. */
function segments(path: string): string[] {
  return path
    .split("/")
    .map((segment) => segment.split(";")[0]!)
    .filter((segment) => segment !== "");
}

function readable(segment: string): string | null {
  try {
    return decodeURIComponent(segment).toLowerCase();
  } catch {
    return null;
  }
}

const MANY = "*+";

/** One segment of the matcher against one of the path, as the loop above reads them. */
function segmentMeets(segment: string, had: string): boolean {
  if (segment.startsWith(":") || had === ":id") return true;
  const wanted = readable(segment);
  const read = readable(had);
  return wanted === null || read === null || wanted === read;
}

/** `surfaceMeetsPath` for a matcher holding `*+`: each (matcher, path) position decided once. */
function manyMeet(want: readonly string[], have: readonly string[]): boolean {
  const memo = new Map<number, boolean>();
  const meet = (i: number, j: number): boolean => {
    const key = i * (have.length + 1) + j;
    const held = memo.get(key);
    if (held !== undefined) return held;
    let result: boolean;
    if (i === want.length) result = j === have.length;
    else {
      const segment = want[i]!;
      if (segment === "**") result = true;
      else if (segment === "*") result = j < have.length;
      else if (j >= have.length) result = false;
      // This segment, then either more of the value or the rest of the matcher.
      else if (segment === MANY) result = meet(i, j + 1) || meet(i + 1, j + 1);
      else result = segmentMeets(segment, have[j]!) && meet(i + 1, j + 1);
    }
    memo.set(key, result);
    return result;
  };
  return meet(0, 0);
}
