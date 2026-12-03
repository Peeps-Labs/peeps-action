/**
 * The v3 enrichment of a fingerprint (PQA-3201 A2): each route's closure, the trace-only
 * workspace sources the closures name, the environment names server code references, and the
 * suite's harness sources. It runs only when Peeps reads version 3 and this action writes it,
 * in its own scanner process with its own budget, after today's fingerprint is taken: a crash,
 * an out-of-memory or a timeout here costs version 3, never the fingerprint (review sol P1-6,
 * opus #1).
 *
 * Closures cross the process boundary factored (`closureSets`), as they upload, never one
 * plaintext list per route.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type ts from "typescript";
import { exportedClients, fetchedPath, requestsIn } from "../reach/adapters/fetch";
import { PROVEN_ORIGIN, Producers } from "../footprint/producer-trace";
import { Resolver } from "../reach/text-graph";
import { navigationsIn } from "../footprint/test-bound";
import { buildInputOf } from "./fingerprint/read-build";
import { sha16, type Fingerprint } from "./fingerprint/rules";
import { envNamesIn } from "./harness-env";
import { harnessSources } from "./harness-sources";
import { factor, type Enrichment } from "./enrich-wire";
import { routeClosures, type RouteRequests } from "./server/route-closure";
import type { RouteClosures } from "./server/bound-types";
import { routeStateOf, worstRouteState, type ActionRouteState } from "./server/state-guards";
import { routeEntries, StoreProgram, type SourceTree } from "./server/store-reach";

/** How long route states may take in the enrichment's 60 s, from its start: the rest stays for the answer. */
const STATES_DEADLINE_MS = 40_000;


/**
 * The build's route states, under the caller's deadline (BUILD-PLAN §10, A-final carry-over):
 * each route walked while there is time, every one after it every store and every guard; a
 * walk that throws, the same. Never none, which would drop the fingerprint to version 1: only
 * middleware or a proxy, which refuse route mode, read no state.
 */
export function routeStatesUnder(closures: RouteClosures, tree: SourceTree, late: () => boolean): ActionRouteState[] | null {
  if (closures.admission.some((flag) => flag === "middleware" || flag === "proxy")) return null;
  let program: StoreProgram;
  try {
    // The deadline is checked inside each route's walk too: one that runs past it is the worst state (review sol 8).
    program = new StoreProgram(tree, { late });
  } catch (error) {
    return closures.routes.map((r) => worstRouteState(r.id, `the route states couldn't start: ${String(error).slice(0, 120)}`));
  }
  // Each route's whole action state (its why and lateRegistration too, for the logs and A11's drained bit).
  return closures.routes.map((build) => {
    if (late()) return worstRouteState(build.id, "the route states' deadline passed");
    try {
      return routeStateOf(program, routeEntries(build));
    } catch (error) {
      return worstRouteState(build.id, `the walk failed: ${String(error).slice(0, 120)}`);
    }
  });
}

/**
 * The repository's own packages, by the names their `package.json` give: an import of one is
 * the repository's code, which the walk reads or, unresolved, counts as touching every store
 * (BUILD-PLAN §10, A-final carry-over). By default a relative, absolute or aliased path.
 */
export function workspaceLocal(files: readonly string[], read: (file: string) => string): (spec: string) => boolean {
  const names = new Set<string>();
  for (const file of files) {
    if (!/(?:^|\/)package\.json$/.test(file) || /(?:^|\/)node_modules\//.test(file)) continue;
    try {
      const name = (JSON.parse(read(file)) as { name?: unknown }).name;
      if (typeof name === "string" && name !== "") names.add(name);
    } catch {
      // A manifest that can't be read names nothing.
    }
  }
  return (spec) => {
    if (names.has(spec)) return true;
    for (const name of names) if (spec.startsWith(`${name}/`)) return true;
    return false;
  };
}

/**
 * A module id the bundler made, never a repository file: a dependency (Next's templates included,
 * `?page=…#…` copies too), Turbopack's client-reference proxy, a metadata route entry. Its
 * failed read says nothing about the app's requests, so it is no requester (review Fable A2
 * blocking 1). By shape, never by the repository listing alone: that skips `dist`, `build`,
 * `out` and `coverage`, where a real source would then go unscanned.
 */
export const isGeneratedModule = (source: string): boolean => /(?:^|\/)node_modules\/|[?#]|\/__nextjs-internal-proxy\.mjs$|--route-entry\.js$/.test(source);

export function enrichNextDir(
  nextDir: string,
  sourcePrefix: string,
  fingerprint: Fingerprint,
  repoRoot: string,
  suite?: { config: string | null; specs: string[]; globalSetups: string[] },
  walkFiles?: () => string[],
  /** The app's own hosts (`host[:port]`, `hostsOf`): a literal request to one is a request to this app (review Fable final, non-blocking 5). */
  ownHosts?: readonly string[],
): Enrichment {
  const own = new Set(ownHosts ?? []);
  const started = Date.now();
  // One walk of the repository for the consumers and the suite (review Fable A2 #10).
  let listed: string[] | undefined;
  const listFiles = walkFiles ? () => (listed ??= walkFiles()) : undefined;
  const fromRepo = (file: string) => readFileSync(path.join(repoRoot, ...file.split("/")), "utf8");
  const parsed = new Map<string, RouteRequests | null>();
  // Clients other modules made, by the names a source imports them under (review sol P1-1).
  let resolver: Resolver | null | undefined;
  const clientsOf = new Map<string, Set<string>>();
  const importedClients = (source: string, text: string): Set<string> => {
    if (resolver === undefined) resolver = listFiles ? new Resolver(new Set(listFiles()), fromRepo) : null;
    const out = new Set<string>();
    if (!resolver) return out;
    for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
      const target = resolver.resolve(source, m[2]!);
      if (!target) continue;
      let exported = clientsOf.get(target);
      if (!exported) {
        try {
          exported = exportedClients(fromRepo(target));
        } catch {
          exported = new Set();
        }
        clientsOf.set(target, exported);
      }
      for (const part of m[1]!.split(",")) {
        const [name, alias] = part.trim().split(/\s+as\s+/);
        if (name && exported.has(name)) out.add((alias ?? name).trim());
      }
    }
    return out;
  };
  // Addresses built by a function, read through the producer trace (BUILD-PLAN §10, Fable A2 blocking 3).
  let producers: Producers | undefined;
  // The trace for a navigation's built target too: none without the repository's listing.
  const producersNow = (): Producers | undefined => (listFiles ? (producers ??= new Producers({ files: listFiles(), read: fromRepo })) : undefined);
  const tracedPaths = (source: string, address: ts.Expression): string[] | null => {
    if (!listFiles) return null;
    producers ??= new Producers({ files: listFiles(), read: fromRepo });
    const values = producers.evaluate(address, producers.contextIn(source, address));
    if (values.length === 0 || !values.every((v) => v.kind === "str")) return null;
    const out: string[] = [];
    for (const v of values as Array<{ text: string }>) {
      // Only an own-host path: from `/`, or after a proven origin. A leading value that isn't one could be any host.
      const text = v.text.replace(PROVEN_ORIGIN, "");
      if (!text.startsWith("/")) return null;
      const fetched = fetchedPath(text);
      if (!fetched) return null;
      out.push(fetched.path);
    }
    return out;
  };
  const names = new Set<string>();
  const wholeEnv: string[] = [];
  // Each closure source once, read on demand: its own requests, and its environment names when it runs on the server.
  const requestsFor = (source: string, server: boolean): RouteRequests | undefined => {
    if (!/\.(?:[cm]?[jt]sx?)$/.test(source) || source.startsWith("[") || isGeneratedModule(source)) return undefined;
    let got = parsed.get(source);
    if (got === undefined) {
      let text: string | null = null;
      try {
        text = fromRepo(source);
      } catch {
        text = null;
      }
      // A closure source that can't be read could request anything (review sol P1-1).
      if (text === null) got = { paths: [], opaque: true };
      else {
        try {
          const requests = requestsIn(source, text, importedClients(source, text), (address) => tracedPaths(source, address), own);
          // Navigations by the test bound's reader, the one reader of them; a rewrite is a request (review sol P1, Opus B2).
          const nav = navigationsIn(source, text, producersNow(), own);
          got = { paths: [...new Set([...requests.paths, ...nav.rewrites])].sort(), navigations: nav.navigations, relative: nav.relative, opaque: requests.opaque || nav.opaque };
        } catch {
          // A source the parser can't take could request anything.
          got = { paths: [], opaque: true };
        }
        if (server) {
          const env = envNamesIn(text, source);
          for (const name of env.names) names.add(name);
          if (env.dynamic) wholeEnv.push(source);
        }
      }
      parsed.set(source, got);
    }
    return got ?? undefined;
  };
  // The app's public files, by the path Next serves each at; a name that reads as a pattern is left out.
  const publicDir = `${sourcePrefix && sourcePrefix !== "." ? `${sourcePrefix.replace(/\/+$/, "")}/` : ""}public/`;
  const publicFiles = listFiles
    ? listFiles()
        .filter((file) => file.startsWith(publicDir) && !/[:*[\]\\]/.test(file))
        .map((file) => ({ path: `/${file.slice(publicDir.length)}`, file }))
    : undefined;
  const closures = routeClosures({ ...buildInputOf(nextDir, sourcePrefix), fingerprint, requestsFor, ...(publicFiles ? { publicFiles } : {}) });
  const named = new Set([...fingerprint.entities.keys(), ...[...fingerprint.files.values()].map((f) => `file:${f}`)]);
  const traceOnly: Array<[string, string]> = [];
  for (const id of new Set(closures.routes.flatMap((r) => r.closure))) {
    if (!id.startsWith("file:") || named.has(id)) continue;
    try {
      traceOnly.push([id, sha16(readFileSync(path.join(repoRoot, ...id.slice("file:".length).split("/"))))]);
    } catch {
      // Unreadable: no entity, so the closure leaves it out and a change to it runs everything.
    }
  }
  const harness = suite && listFiles ? harnessSources({ files: listFiles(), read: fromRepo, ...suite }) : undefined;
  const ms = Date.now() - started;
  // Each route's stores and guards (A9, A10) over the repository's sources as the app resolves them;
  // none when middleware or a proxy refuses route mode.
  const statesStarted = Date.now();
  if (resolver === undefined) resolver = listFiles ? new Resolver(new Set(listFiles()), fromRepo) : null;
  const tree = resolver
    ? {
        read: (file: string) => {
          try {
            return fromRepo(file);
          } catch {
            return null;
          }
        },
        resolve: (from: string, spec: string) => resolver!.resolve(from, spec),
        // Every creator of a store's key, wherever it is: a first-use registration is proven fresh only then.
        files: () => listFiles!(),
        local: listFiles ? workspaceLocal(listFiles(), fromRepo) : undefined,
      }
    : null;
  const states = tree ? routeStatesUnder(closures, tree, () => Date.now() - started > STATES_DEADLINE_MS) : null;
  return {
    closures: factor(closures),
    traceOnly: traceOnly.sort(),
    envNames: [...names].sort(),
    wholeEnv: wholeEnv.sort(),
    ...(harness ? { harness } : {}),
    ms,
    ...(tree ? { states, statesMs: Date.now() - statesStarted } : {}),
  };
}
