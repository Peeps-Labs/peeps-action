/**
 * The build's static assets as a path (PQA-3201 A4, A12): `/_next/static/…`, under the app's
 * basePath when it has one. Next serves them from the build without running the app's code, so
 * attribution places them on no route and isolation's teardown check leaves them out: one
 * predicate, so the two can't drift. `/_next/image` is not one: it fetches its url.
 */
export function isBuildStatic(path: string, basePath?: string | null): boolean {
  const base = basePath && basePath !== "/" ? basePath.replace(/\/+$/, "") : "";
  const bare = base && path.startsWith(`${base}/`) ? path.slice(base.length) : base ? null : path;
  return bare !== null && bare.startsWith("/_next/static/") && bare.length > "/_next/static/".length;
}
