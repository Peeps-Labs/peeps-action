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
import { dataRoutePage, nextEntry } from "../../reach/adapters/next";
import { surfaceMeetsFetched } from "../../reach/match";
import type { BuildInput, Fingerprint, ScriptIndex } from "../fingerprint/rules";
import type { AdmissionFlag, RouteBuild, RouteClosures, RouteFlag } from "./bound-types";
import { closureSetsOf } from "./closure-sets";

/** The own-host addresses one source file requests, as the reach scanner reads them. */
export interface RouteRequests {
  /** Literal paths, `:id` for a computed segment. */
  paths: string[];
  /** Where it navigates (a link, a form, the router, a redirect), apart from what it requests; absent is none. */
  navigations?: string[];
  /** Literal targets relative to the page (`../y`): each route holding the source resolves them against its own path. */
  relative?: string[];
  /** It also requests, or navigates to, an address the scanner can't read. */
  opaque: boolean;
}

export interface RouteBuildInput extends BuildInput {
  fingerprint: Fingerprint;
  /** By repo-relative source file. */
  requests?: ReadonlyMap<string, RouteRequests>;
  /** The same, read on demand, once per source: `server` says it runs on the server in some route. */
  requestsFor?: (source: string, server: boolean) => RouteRequests | undefined;
  /**
   * The app's `public/` files, each by the URL path Next serves it at and its repository path.
   * One no app route claims is a static route: no code runs, so its closure is the file alone (I6).
   * Absent is none known, and none placed.
   */
  publicFiles?: ReadonlyArray<{ path: string; file: string }>;
  /** Closure ids across every route, at most; past it, no closures (`closure_over_budget`). */
  budget?: number;
}

/** Ample for Peeps' 197 entries; a build past it is one the server can't close over in its deadline either. */
export const CLOSURE_BUDGET = 2_000_000;

/**
 * Next's own entries, not the app's routes: the Pages wrappers every page renders through. A
 * change to one is in no route's closure, so it runs everything, as an ambient change does.
 */
const NEXT_OWN = new Set(["/_app", "/_document"]);
/**
 * The handlers any request can end on (all_routes precision, ii): Next's not-found and
 * global-error pages and the Pages error page. Each is a route record, by its own path, so its
 * stores are read; a change to one reaches it like any route's.
 */
const HANDLERS: Record<string, string> = { "/_not-found/page": "/_not-found", "/_global-error/page": "/_global-error", "/_error": "/_error" };
/** A Pages Router `404`/`500`: Next's own when static (`.html`); one with data fetching (`.js`) is the app's page (review Fable A2 #3). */
const ERROR_PAGES = new Set(["/404", "/500"]);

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

/** Whether a path's last segment carries a file extension (`/sitemap/0.xml`, `/report.csv`). */
const hasExtension = (p: string): boolean => /\.[A-Za-z0-9]+$/.test(p.slice(p.lastIndexOf("/") + 1));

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
  /** Its manifest key: the Pages Router's URL, the App Router's path with its groups and slots. */
  key: string;
  router: "app" | "pages";
}

/**
 * Every manifest entry, each kept (review sol P1-2, opus #3a): parallel `@slot` entries and a
 * page beside its slots normalise to one route, and each one's closure is that route's too.
 */
function entries(input: BuildInput, unreadable: () => void): Entry[] {
  const out: Entry[] = [];
  for (const [manifest, router] of [
    ["server/app-paths-manifest.json", "app"],
    ["server/pages-manifest.json", "pages"],
  ] as const) {
    const { value, unreadable: bad } = json(input.read, manifest);
    if (bad || (value !== undefined && !isRecord(value))) unreadable();
    if (!isRecord(value)) continue;
    for (const [key, file] of Object.entries(value)) {
      if (typeof file !== "string") {
        unreadable();
        continue;
      }
      if (NEXT_OWN.has(key) || (ERROR_PAGES.has(key) && file.endsWith(".html"))) continue;
      // Next's own handler written as HTML (a static error page) runs no code of the app's.
      if (Object.hasOwn(HANDLERS, key)) {
        if (!file.endsWith(".html")) out.push({ id: `route:${HANDLERS[key]}`, pattern: HANDLERS[key]!, file: `server/${file}`, key, router });
        continue;
      }
      // A Pages Router page Next made static is `pages/about.html`: its URL key places it (review sol P2-8, opus #2).
      const pattern = router === "pages" && file.endsWith(".html") ? patternOf(`pages${key === "/" ? "/index" : key}.js`) : patternOf(file);
      out.push({ id: pattern ? `route:${pattern}` : `out:server/${file}`, pattern, file: `server/${file}`, key, router });
    }
  }
  return out;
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

/** Static chunk paths a text names: Turbopack's `/_next/static/…` and bare `static/…`, webpack's `7:static/…`. */
const CHUNK_PATHS = /"(?:\/_next\/)?(?:[^":/]+:)?(static\/[^"]+\.(?:js|css))"/g;
const chunkPaths = (text: string) => [...text.matchAll(CHUNK_PATHS)].map((m) => m[1]!);

/**
 * The client chunks a route's client reference manifest names, and every chunk those load
 * later (`import()`, `next/dynamic`): a chunk that names another static chunk can load it, so it
 * is in the closure too (review opus #3b). Relative to `.next`.
 */
function clientChunks(input: BuildInput, entry: Entry, buildManifest: Record<string, unknown>, linksOf: Map<string, string[]>): string[] {
  const seeds =
    entry.router === "pages"
      ? (Array.isArray(buildManifest[entry.key]) ? (buildManifest[entry.key] as unknown[]) : []).filter((f): f is string => typeof f === "string")
      : chunkPaths(input.read(entry.file.replace(/\.js$/, "_client-reference-manifest.js")) ?? "");
  const seen = new Set<string>();
  const stack = [...seeds];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith(".js")) continue;
    // Each chunk read once for the whole build, however many routes share it (review Fable A2 #10).
    let links = linksOf.get(file);
    if (!links) {
      const text = input.read(file);
      links = text === null ? [] : chunkPaths(text);
      linksOf.set(file, links);
    }
    stack.push(...links);
  }
  return [...seen];
}

/** The page a built output is, and the route that built it. */
function outputPath(file: string): string | null {
  const match = /^server\/(?:app|pages)\/(.+?)(?:\.segments\/.*)?\.(?:html|rsc|meta)$/.exec(file);
  if (!match) return null;
  const page = match[1]!;
  return page === "index" ? "/" : `/${page}`;
}

/** A relative target against a route's path, as a browser resolves it: `../y` from `/a/b` is `/y`; query and fragment dropped. */
export function resolveRelative(base: string, relative: string): string {
  const target = relative.split(/[?#]/)[0]!;
  const segments = base.split("/").filter(Boolean).slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") segments.pop();
    else segments.push(part);
  }
  return `/${segments.join("/")}`;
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
  // handler is `server/middleware.js`, loading its chunks (`R.c(…)`). Verified on Peeps' own
  // build (next 16.4.3, Turbopack, `src/proxy.ts`); `test/fixtures/next16-proxy` holds its real
  // files. Whose code it runs says proxy or middleware; either refuses route mode, and proxy
  // also keeps today's union (decision 3).
  const nodeHandler = input.read("server/middleware.js");
  // A complete Next 16.4.3 build also names it in its functions config, as `/_middleware`
  // with runtime nodejs; a partial build may not have that file.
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
  // What every complete build writes: without them a refusal could hide (review opus #5).
  for (const required of ["routes-manifest.json", "required-server-files.json", "prerender-manifest.json"]) if (!files.has(required)) unreadable();

  // In ADMISSION_FLAGS' order, as the codec's bitmask reads back; read again at the end, once every trace is.
  const unplaced = routes.filter((e) => e.pattern === null).map((e) => e.file).sort();
  // A route Peeps can't place has no record; the build says so, on a head-only fingerprint too.
  if (unplaced.length > 0) admitted.add("route_unplaced");
  const admissionNow = () => (["middleware", "proxy", "tracing_config", "manifests_unreadable", "routing_config", "route_unplaced", "closure_over_budget"] as const).filter((flag) => admitted.has(flag));
  // Middleware or a proxy runs before every route: route mode is refused, so no closure is
  // read or written (its cost stays out of the fingerprint's budget).
  if (admitted.has("middleware") || admitted.has("proxy")) return { routes: [], admission: admissionNow(), closureBudgetExceeded: false, unplaced };

  // Closures: every entry of a route adds to it. A route's server sources are its entry
  // chunk, its trace's server chunks and traced workspace sources; its client chunks are the rest.
  const closures = new Map<string, Set<string>>();
  const chunkLinks = new Map<string, string[]>();
  const serverSources = new Set<string>();
  const edgeFunctions = isRecord(middleware.value) && isRecord(middleware.value.functions) ? middleware.value.functions : {};
  const buildManifestJson = json(input.read, "build-manifest.json");
  if (buildManifestJson.unreadable) unreadable();
  const buildPages = isRecord(buildManifestJson.value) && isRecord(buildManifestJson.value.pages) ? buildManifestJson.value.pages : {};
  for (const entry of routes) {
    let closure = closures.get(entry.id);
    if (!closure) closures.set(entry.id, (closure = new Set()));
    const server = new Set<string>();
    const html = entry.file.endsWith(".html");
    const edge = Object.keys(edgeFunctions).some((page) => entry.file === `server/app${page}.js` || entry.file === `server/pages${page}.js`);
    if (!html) {
      // Incomplete build metadata refuses, never an admitted empty closure (review sol P1-3).
      if (!fingerprint.scripts.has(entry.file) && !edge) unreadable();
      keysOf(fingerprint.scripts.get(entry.file), server);
      const trace = json(input.read, `${entry.file}.nft.json`);
      const listed = isRecord(trace.value) && Array.isArray(trace.value.files) ? trace.value.files : null;
      if (trace.unreadable || (listed === null && !edge)) unreadable();
      for (const item of listed ?? []) {
        if (typeof item !== "string") {
          unreadable();
          continue;
        }
        const file = path.normalize(path.join(path.dirname(entry.file), item));
        if (file.includes("node_modules/")) continue;
        if (!file.startsWith("../")) keysOf(fingerprint.scripts.get(file), server);
        // Outside `.next`, which sits in the app's directory: a workspace source, by its repository path (review Fable A2 #4).
        else {
          const source = path.posix.normalize(path.posix.join(input.sourcePrefix || ".", ".next", file));
          if (!source.startsWith("../") && source !== "..") server.add(`file:${source}`);
        }
      }
    }
    for (const key of server) {
      closure.add(key);
      if (key.startsWith("file:")) serverSources.add(key.slice("file:".length));
    }
    for (const file of clientChunks(input, entry, buildPages, chunkLinks)) {
      keysOf(fingerprint.scripts.get(file), closure);
      keysOf(fingerprint.sheets.get(file), closure);
    }
  }
  // An edge route's chunks are the ones its function entry names, keyed by its app path (`/api/x/route`).
  for (const [page, fn] of Object.entries(edgeFunctions)) {
    const entry = routes.find((e) => e.file === `server/app${page}.js` || e.file === `server/pages${page}.js`);
    const closure = entry ? closures.get(entry.id) : undefined;
    if (!closure || !isRecord(fn) || !Array.isArray(fn.files)) continue;
    for (const file of fn.files) {
      if (typeof file !== "string") continue;
      const server = new Set<string>();
      keysOf(fingerprint.scripts.get(file), server);
      for (const key of server) {
        closure.add(key);
        if (key.startsWith("file:")) serverSources.add(key.slice("file:".length));
      }
    }
  }
  // Public files (I6, the bench's /robots.txt): Next serves one no route claims as it is, with no
  // app code, so it is a route whose closure is the file: no stores, no guards, no edges. Middleware
  // or a proxy would run first, and returned above with no closures at all.
  const appPatterns = [...new Set(routes.flatMap((e) => (e.pattern === null ? [] : [e.pattern])))];
  const staticRoutes: string[] = [];
  for (const { path: served, file } of input.publicFiles ?? []) {
    const id = `route:${served}`;
    if (closures.has(id) || appPatterns.some((pattern) => surfaceMeetsFetched(pattern, served))) continue;
    closures.set(id, new Set([`file:${file}`]));
    staticRoutes.push(id);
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

  // Consumers: own-host requests, then shared server actions. Each source's requests are read
  // once, and each requested path matched once against the routes (review sol P1-6).
  const consumers = new Map<string, Set<string>>(routes.map((e) => [e.id, new Set<string>()]));
  // Each route's navigations, to the routes they reach: their own edge kind (orchestrator ruling 1).
  const navigates = new Map<string, Set<string>>(routes.map((e) => [e.id, new Set<string>()]));
  const opaque = new Set<string>();
  const requestsOf = (source: string) => input.requestsFor?.(source, serverSources.has(source)) ?? input.requests?.get(source);
  const placed = [...new Map(routes.filter((e) => e.pattern !== null).map((e) => [e.id, e.pattern!])).entries()];
  const patternOfId = new Map(placed);
  const targetsOf = new Map<string, string[]>();
  const targets = (p: string) => {
    let hit = targetsOf.get(p);
    if (!hit) targetsOf.set(p, (hit = placed.filter(([, pattern]) => surfaceMeetsFetched(pattern, p)).map(([id]) => id)));
    return hit;
  };
  // A path no route serves (review Fable final B2): a public file or Next's own `/_next/*` is
  // served with no app code, so nothing; anything else Next answers with its not-found handler
  // (App `/_not-found`; Pages `/404` with code, else `/_error`), so the edge goes to that record
  // when the build has it. With none, the route's dispatch is opaque rather than the target vanishing.
  const recordIds = new Set(placed.map(([id]) => id));
  const notFound = ["route:/_not-found", "route:/404", "route:/_error"].find((id) => recordIds.has(id)) ?? null;
  const served = (p: string) => p.startsWith("/_next/") || staticRoutes.some((id) => surfaceMeetsFetched(id.slice("route:".length), p));
  const reach = (id: string, requested: string, edge: (target: string) => void) => {
    // A `/_next/data/<buildId>/<path>.json` request runs that page's data handler: a request to the page; one whose page can't be read could be any page's.
    const data = dataRoutePage(requested);
    if (data === null) return void opaque.add(id);
    const p = data ?? requested;
    const hit = targets(p);
    if (hit.length > 0) for (const target of hit) edge(target);
    else if (!served(p)) {
      // A last segment with a file extension may be a metadata route the records lack (a sitemap's generated
      // `/sitemap/0.xml`): no 404 to assume, so opaque (Fable re-check B4).
      if (notFound !== null && !hasExtension(p)) edge(notFound);
      else opaque.add(id);
    }
  };
  for (const [id, closure] of closures) {
    for (const key of closure) {
      if (!key.startsWith("file:")) continue;
      const requests = requestsOf(key.slice("file:".length));
      if (!requests) continue;
      if (requests.opaque) opaque.add(id);
      for (const p of requests.paths) reach(id, p, (target) => target !== id && consumers.get(target)!.add(id));
      for (const p of requests.navigations ?? []) reach(id, p, (target) => target !== id && navigates.get(id)!.add(target));
      if ((requests.relative ?? []).length > 0) {
        const base = patternOfId.get(id);
        // A route with no path of its own can't resolve a relative target: it could be any.
        if (base === undefined) opaque.add(id);
        else for (const relative of requests.relative ?? []) reach(id, resolveRelative(base, relative), (target) => target !== id && navigates.get(id)!.add(target));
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

  // Over budget: no records, and the build says why (admission bit 7, BUILD-PLAN §10), so the
  // selector refuses as `closure_over_budget` instead of reading a version 1 fingerprint.
  if (budgetExceeded) admitted.add("closure_over_budget");
  const admission = admissionNow();
  if (budgetExceeded) return { routes: [], admission, closureBudgetExceeded: true, unplaced };
  const sorted = (set: Set<string> | undefined) => [...(set ?? [])].sort();
  const flagsOf = (id: string): RouteFlag[] => [...(opaque.has(id) ? ["opaque_dispatch" as const] : []), ...(prerenderedRoutes.has(id) ? ["prerendered" as const] : [])];
  // A route Peeps can't place is no `route:` entity: the recording names it by its qualification cause instead.
  const out: RouteBuild[] = [...new Set([...routes.flatMap((e) => (e.pattern === null ? [] : [e.id])), ...staticRoutes])].map((id) => ({
    id,
    closure: sorted(closures.get(id)),
    outputs: sorted(outputs.get(id)),
    consumers: sorted(consumers.get(id)),
    navigates: sorted(navigates.get(id)),
    flags: flagsOf(id),
  }));
  out.sort((a, b) => Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)));
  return { routes: out, admission, closureBudgetExceeded: false, unplaced };
}
