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

/** A matcher segment as the intersection reads it (Peeps' `route-match.ts`, copied). */
type Piece = { kind: "literal"; value: string } | { kind: "one" } | { kind: "any" };

/**
 * A matcher as one-segment pieces and runs of zero or more (`any`), cut where `*` or `**` ends
 * it. Next's `[x]`, `[...x]` and `[[...x]]` read as their markers, since a changed route is
 * named that way. A segment that can't be decoded is one segment of anything.
 */
function pieces(matcher: string): Piece[] {
  const out: Piece[] = [];
  for (const raw of segments(matcher)) {
    if (raw === "**" || /^\[\[\.\.\.[^\]]+\]\]$/.test(raw)) {
      out.push({ kind: "any" });
      return out;
    }
    if (raw === "*" || /^\[\.\.\.[^\]]+\]$/.test(raw)) {
      out.push({ kind: "one" }, { kind: "any" });
      return out;
    }
    if (raw === MANY) out.push({ kind: "one" }, { kind: "any" });
    else if (raw.startsWith(":") || /^\[[^\]]+\]$/.test(raw)) out.push({ kind: "one" });
    else {
      const value = readable(raw);
      out.push(value === null ? { kind: "one" } : { kind: "literal", value });
    }
  }
  return out;
}

/**
 * Whether two matchers meet a common path (PQA-3201 A3, Peeps' `patternsIntersect`): a
 * changed route such as `/c/[id]` against a fetched path folded to `/c/*+`. True when some
 * concrete path meets both. `route-match.vectors.json` pins it with Peeps' own.
 */
export function patternsIntersect(a: string, b: string): boolean {
  const left = pieces(a);
  const right = pieces(b);
  const memo = new Map<number, boolean>();
  const meet = (i: number, j: number): boolean => {
    const key = i * (right.length + 1) + j;
    const held = memo.get(key);
    if (held !== undefined) return held;
    const x = left[i];
    const y = right[j];
    let result: boolean;
    if (!x && !y) result = true;
    // Zero segments, or one more that the other side's piece takes.
    else if (x?.kind === "any") result = meet(i + 1, j) || (y !== undefined && meet(i, j + 1));
    else if (y?.kind === "any") result = meet(i, j + 1) || (x !== undefined && meet(i + 1, j));
    else if (!x || !y) result = false;
    else result = (x.kind === "one" || y.kind === "one" || x.value === (y as { value: string }).value) && meet(i + 1, j + 1);
    memo.set(key, result);
    return result;
  };
  return meet(0, 0);
}

/**
 * Whether a surface meets a path the code fetches (PQA-3201 A3). A fetched path's
 * interpolated segment is `*+`, one or more segments of anything, so the two are matchers
 * that must intersect; a fully literal path meets as `surfaceMeetsPath` says.
 */
export function surfaceMeetsFetched(surface: string, fetched: string): boolean {
  return segments(fetched).includes(MANY) ? patternsIntersect(surface, fetched) : surfaceMeetsPath(surface, fetched);
}
