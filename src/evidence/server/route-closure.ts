/**
 * Each route's build closure (PQA-3201 A2, FINAL §3.1): what a change must touch to reach
 * it, read from the build. Pure: the files come through `read`, as `fingerprintBuild` takes
 * them, and the fingerprint already maps every built script to its sources.
 *
 * - **Closure**: the `file:`/`fn:` ids of its entry chunk (webpack's holds the page itself,
 *   and its `.nft.json` doesn't list it), of every server chunk its `.nft.json` names, of the
 *   client chunks its client reference manifest names, and the workspace sources its trace
 *   names. `node_modules` is the runtime's: the fingerprint's global ids answer for it.
 * - **Outputs**: the `out:` ids of its built `.html`, `.rsc` and `.meta` (`rules.ts` hashes
 *   them), a prerendered dynamic path's going to its source route.
 * - **Consumers**: the routes whose closure holds a source requesting an own-host address
 *   that meets it (the reach scanner's literal requests), and the routes that run a server
 *   action it runs. A source whose request the scanner can't read makes every route holding
 *   it `opaqueDispatch`.
 * - **Admission**: what the whole build does that a route's closure can't account for.
 *
 * Widening is the only direction of doubt: a source in more closures, or a route with more
 * consumers, makes more routes affected, never fewer.
 */
import path from "node:path/posix";
import { nextEntry } from "../../reach/adapters/next";
import { surfaceMeetsFetched } from "../../reach/match";
import type { BuildInput, Fingerprint, ScriptIndex } from "../fingerprint/rules";
import type { AdmissionFlag, RouteBuild, RouteClosures, RouteFlag } from "./bound-types";
import { closureSetsOf } from "./closure-sets";

/** The own-host addresses one source file requests, as the reach scanner reads them. */
export interface RouteRequests {
  /** Literal paths, `:id` for a computed segment. */
  paths: string[];
  /** It also requests an address the scanner can't read. */
  opaque: boolean;
}

export interface RouteBuildInput extends BuildInput {
  fingerprint: Fingerprint;
  /** By repo-relative source file. */
  requests?: ReadonlyMap<string, RouteRequests>;
  /** Closure ids across every route, at most; past it, no closures (`closure_over_budget`). */
  budget?: number;
}

/** Ample for Peeps' 197 entries; a build past it is one the server can't close over in its deadline either. */
export const CLOSURE_BUDGET = 2_000_000;

/**
 * Next's own entries, not the app's routes: the Pages wrappers every page renders through,
 * and the error pages any request can end on. A change to one is in no route's closure, so it
 * runs everything, as an ambient change does.
 */
const NEXT_OWN = new Set(["/_app", "/_document", "/_error", "/404", "/500", "/_not-found/page", "/_global-error/page"]);

/**
 * A manifest entry's route. Every entry is routable, so a `_` segment is the literal one a
 * `%5F` folder makes (`app/%5Fbench` serves `/_bench`), not a private folder.
 */
function patternOf(file: string): string | null {
  const direct = nextEntry(file, [""]);
  if (direct !== null) return direct;
  const literal = nextEntry(file.replace(/\/_/g, "/%5F"), [""]);
  return literal === null ? null : literal.replace(/%5F/g, "_");
}

function json(read: BuildInput["read"], file: string): { value: unknown; unreadable: boolean } {
  const text = read(file);
  if (text === null) return { value: undefined, unreadable: false };
  try {
    return { value: JSON.parse(text) as unknown, unreadable: false };
  } catch {
    return { value: undefined, unreadable: true };
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown) => (Array.isArray(v) ? v.length > 0 : isRecord(v) ? Object.keys(v).length > 0 : false);

interface Entry {
  /** `route:<pattern>`, or an unplaced route's `out:` id, as `rules.ts` keys it. */
  id: string;
  /** Its pattern, null when unplaced. */
  pattern: string | null;
  /** Its built entry, relative to `.next`. */
  file: string;
}

function entries(input: BuildInput, unreadable: () => void): Entry[] {
  const out: Entry[] = [];
  for (const [manifest, dir] of [
    ["server/app-paths-manifest.json", "server/"],
    ["server/pages-manifest.json", "server/"],
  ] as const) {
    const { value, unreadable: bad } = json(input.read, manifest);
    if (bad) unreadable();
    if (!isRecord(value)) continue;
    for (const [key, file] of Object.entries(value)) {
      if (typeof file !== "string" || NEXT_OWN.has(key)) continue;
      const pattern = patternOf(file);
      out.push({ id: pattern ? `route:${pattern}` : `out:server/${file}`, pattern, file: `${dir}${file}` });
    }
  }
  // Two manifests can name one route (a page and its route handler can't both exist): the first stands.
  const seen = new Set<string>();
  return out.filter((e) => !seen.has(e.id) && (seen.add(e.id), true));
}

/**
 * A dependency bundled into a chunk: the runtime's, as a traced one is. Next's template copies
 * are the exception: each belongs to the route whose entry instantiates it (`rules.ts` rule 7).
 */
const DEPENDENCY = /(?:^|\/)node_modules\//;
const TEMPLATE = /(?:^|\/)node_modules\/next\/(?:src|dist(?:\/esm)?)\/build\/templates\//;

/** The keys of one built script or sheet, and the sources they are in. */
function keysOf(index: ScriptIndex | undefined, into: Set<string>): void {
  if (!index) return;
  for (const span of index.spans) {
    if (span.source && DEPENDENCY.test(span.source) && !TEMPLATE.test(span.source)) continue;
    if (span.key && (span.key.startsWith("fn:") || span.key.startsWith("file:"))) into.add(span.key);
    if (span.source) into.add(`file:${span.source}`);
  }
}

/** The client chunks a route's client reference manifest names, relative to `.next`. */
function clientChunks(input: BuildInput, entry: string): string[] {
  const text = input.read(entry.replace(/\.js$/, "_client-reference-manifest.js"));
  if (text === null) return [];
  // Turbopack writes `/_next/static/…` and bare `static/…`; webpack can prefix a chunk id (`7:static/…`).
  return [...new Set([...text.matchAll(/"(?:\/_next\/)?(?:[^":/]+:)?(static\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]!))];
}

/** The page a built output is, and the route that built it. */
function outputPath(file: string): string | null {
  const match = /^server\/(?:app|pages)\/(.+?)(?:\.segments\/.*)?\.(?:html|rsc|meta)$/.exec(file);
  if (!match) return null;
  const page = match[1]!;
  return page === "index" ? "/" : `/${page}`;
}

export function routeClosures(input: RouteBuildInput): RouteClosures {
  const admitted = new Set<AdmissionFlag>();
  const unreadable = () => admitted.add("manifests_unreadable");
  const { fingerprint } = input;
  const files = new Set(input.files);
  const routes = entries(input, unreadable);

  const middleware = json(input.read, "server/middleware-manifest.json");
  if (middleware.unreadable) unreadable();
  if (isRecord(middleware.value)) {
    const handlers = isRecord(middleware.value.middleware) ? Object.values(middleware.value.middleware) : [];
    for (const handler of handlers) {
      const name = isRecord(handler) ? handler.name : undefined;
      if (name === "proxy" || (isRecord(handler) && Array.isArray(handler.files) && handler.files.some((f) => typeof f === "string" && /(?:^|\/)proxy\.js$/.test(f)))) admitted.add("proxy");
      else admitted.add("middleware");
    }
  }
  // Next 16 on Node (the default for `proxy.ts`) writes no middleware manifest entry: the
  // handler is `server/middleware.js`, loading its chunks. Verified on Peeps' own build
  // (next 16.4.3, Turbopack, `src/proxy.ts`). Whose code it runs says proxy or middleware;
  // either refuses route mode, and proxy also keeps today's union (decision 3).
  const nodeHandler = input.read("server/middleware.js");
  // Its functions config names it too, as `/_middleware` (Peeps' own build: runtime nodejs).
  const functionsConfig = json(input.read, "server/functions-config-manifest.json");
  if (functionsConfig.unreadable) unreadable();
  const configured = isRecord(functionsConfig.value) && isRecord(functionsConfig.value.functions) && "/_middleware" in functionsConfig.value.functions;
  if (configured && nodeHandler === null) admitted.add("middleware");
  if (nodeHandler !== null) {
    const sources = new Set<string>();
    const scripts = ["server/middleware.js", ...[...nodeHandler.matchAll(/\bR\.c\("([^"]+)"\)/g)].map((m) => m[1]!)];
    for (const file of scripts) for (const span of fingerprint.scripts.get(file)?.spans ?? []) if (span.source) sources.add(span.source);
    const prefix = input.sourcePrefix ? `${input.sourcePrefix}/` : "";
    const named = (name: string) => [...sources].some((source) => new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:src/)?${name}\\.(?:[cm]?[jt]sx?)$`).test(source));
    admitted.add(named("proxy") ? "proxy" : "middleware");
  }
  // What the build admits.
  const config = json(input.read, "required-server-files.json");
  if (config.unreadable) unreadable();
  const next = isRecord(config.value) && isRecord(config.value.config) ? config.value.config : {};
  const experimental = isRecord(next.experimental) ? next.experimental : {};
  if ([next.outputFileTracingIncludes, next.outputFileTracingExcludes, experimental.outputFileTracingIncludes, experimental.outputFileTracingExcludes].some(nonEmpty)) admitted.add("tracing_config");
  const routing = json(input.read, "routes-manifest.json");
  if (routing.unreadable) unreadable();
  if (isRecord(routing.value)) {
    const { basePath, rewrites, i18n } = routing.value;
    if ((typeof basePath === "string" && basePath !== "") || (Array.isArray(rewrites) ? rewrites.length > 0 : isRecord(rewrites) && Object.values(rewrites).some(nonEmpty)) || isRecord(i18n)) admitted.add("routing_config");
  }
  if (!files.has("server/app-paths-manifest.json") && !files.has("server/pages-manifest.json")) unreadable();

  // In ADMISSION_FLAGS' order, as the codec's bitmask reads back; read again at the end, once every trace is.
  const unplaced = routes.filter((e) => e.pattern === null).map((e) => e.file).sort();
  // A route Peeps can't place has no record; the build says so, on a head-only fingerprint too.
  if (unplaced.length > 0) admitted.add("route_unplaced");
  const admissionNow = () => (["middleware", "proxy", "tracing_config", "manifests_unreadable", "routing_config", "route_unplaced"] as const).filter((flag) => admitted.has(flag));
  // Middleware or a proxy runs before every route: route mode is refused, so no closure is
  // read or written (its cost stays out of the fingerprint's budget).
  if (admitted.has("middleware") || admitted.has("proxy")) return { routes: [], admission: admissionNow(), closureBudgetExceeded: false, unplaced };

  // Closures.
  const closures = new Map<string, Set<string>>();
  for (const entry of routes) {
    const closure = new Set<string>();
    keysOf(fingerprint.scripts.get(entry.file), closure);
    const trace = json(input.read, `${entry.file}.nft.json`);
    if (trace.unreadable) unreadable();
    const listed = isRecord(trace.value) && Array.isArray(trace.value.files) ? trace.value.files : [];
    for (const item of listed) {
      if (typeof item !== "string") continue;
      const file = path.normalize(path.join(path.dirname(entry.file), item));
      if (file.includes("node_modules/")) continue;
      if (!file.startsWith("../")) keysOf(fingerprint.scripts.get(file), closure);
      // Outside `.next`: workspace source. One `..` is the app's directory.
      else closure.add(`file:${path.normalize(path.join(input.sourcePrefix || ".", file.slice(3)))}`);
    }
    for (const file of clientChunks(input, entry.file)) {
      keysOf(fingerprint.scripts.get(file), closure);
      keysOf(fingerprint.sheets.get(file), closure);
    }
    closures.set(entry.id, closure);
  }
  // An edge route's chunks are the ones its function entry names, keyed by its app path (`/api/x/route`).
  const edgeFunctions = isRecord(middleware.value) && isRecord(middleware.value.functions) ? middleware.value.functions : {};
  for (const [page, fn] of Object.entries(edgeFunctions)) {
    const id = routes.find((e) => e.file === `server/app${page}.js`)?.id;
    const closure = id ? closures.get(id) : undefined;
    if (!closure || !isRecord(fn) || !Array.isArray(fn.files)) continue;
    for (const file of fn.files) if (typeof file === "string") keysOf(fingerprint.scripts.get(file), closure);
  }
  // Distinct ids plus each route's set references: what the fingerprint stores once closures are sets.
  const { sets, byRoute } = closureSetsOf([...closures.values()].map((c) => [...c]));
  const total = sets.reduce((n, set) => n + set.length, 0) + byRoute.reduce((n, refs) => n + refs.length, 0);
  const budgetExceeded = total > (input.budget ?? CLOSURE_BUDGET);

  // Outputs and prerendering.
  const prerender = json(input.read, "prerender-manifest.json");
  if (prerender.unreadable) unreadable();
  const prerendered = isRecord(prerender.value) && isRecord(prerender.value.routes) ? prerender.value.routes : {};
  const dynamic = isRecord(prerender.value) && isRecord(prerender.value.dynamicRoutes) ? prerender.value.dynamicRoutes : {};
  const byPattern = new Map(routes.filter((e) => e.pattern !== null).map((e) => [e.pattern!, e.id]));
  const routeOfPage = (page: string): string | undefined => {
    const src = isRecord(prerendered[page]) && typeof prerendered[page].srcRoute === "string" ? prerendered[page].srcRoute : page;
    const pattern = patternOf(`app${src === "/" ? "" : src}/page.js`);
    return pattern === null ? undefined : byPattern.get(pattern);
  };
  const outputs = new Map<string, Set<string>>();
  for (const file of input.files) {
    const page = outputPath(file);
    if (page === null || !fingerprint.entities.has(`out:${file}`)) continue;
    const owner = routeOfPage(page);
    if (owner === undefined) continue;
    let set = outputs.get(owner);
    if (!set) outputs.set(owner, (set = new Set()));
    set.add(`out:${file}`);
  }
  const prerenderedRoutes = new Set<string>();
  for (const page of [...Object.keys(prerendered), ...Object.keys(dynamic)]) {
    const owner = routeOfPage(page);
    if (owner !== undefined) prerenderedRoutes.add(owner);
  }

  // Consumers: own-host requests, then shared server actions.
  const consumers = new Map<string, Set<string>>(routes.map((e) => [e.id, new Set<string>()]));
  const opaque = new Set<string>();
  for (const [id, closure] of closures) {
    for (const key of closure) {
      if (!key.startsWith("file:")) continue;
      const requests = input.requests?.get(key.slice("file:".length));
      if (!requests) continue;
      if (requests.opaque) opaque.add(id);
      for (const target of routes) {
        if (target.id === id || target.pattern === null) continue;
        if (requests.paths.some((p) => surfaceMeetsFetched(target.pattern!, p))) consumers.get(target.id)!.add(id);
      }
    }
  }
  const actions = json(input.read, "server/server-reference-manifest.json");
  if (actions.unreadable) unreadable();
  if (isRecord(actions.value)) {
    for (const runtime of [actions.value.node, actions.value.edge]) {
      if (!isRecord(runtime)) continue;
      for (const action of Object.values(runtime)) {
        if (!isRecord(action) || !isRecord(action.workers)) continue;
        const workers = Object.keys(action.workers)
          .map((worker) => routes.find((e) => e.file === `server/${worker}.js`)?.id)
          .filter((id): id is string => id !== undefined);
        for (const a of workers) for (const b of workers) if (a !== b) consumers.get(a)!.add(b);
      }
    }
  }

  const admission = admissionNow();
  if (budgetExceeded) return { routes: [], admission, closureBudgetExceeded: true, unplaced };
  const sorted = (set: Set<string> | undefined) => [...(set ?? [])].sort();
  const flagsOf = (id: string): RouteFlag[] => [...(opaque.has(id) ? ["opaque_dispatch" as const] : []), ...(prerenderedRoutes.has(id) ? ["prerendered" as const] : [])];
  // A route Peeps can't place is no `route:` entity: the recording names it by its qualification cause instead.
  const out: RouteBuild[] = routes.filter((e) => e.pattern !== null).map((e) => ({
    id: e.id,
    closure: sorted(closures.get(e.id)),
    outputs: sorted(outputs.get(e.id)),
    consumers: sorted(consumers.get(e.id)),
    flags: flagsOf(e.id),
  }));
  out.sort((a, b) => Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)));
  return { routes: out, admission, closureBudgetExceeded: false, unplaced };
}
