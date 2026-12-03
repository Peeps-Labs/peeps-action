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
  return { closures: factor(closures), traceOnly: traceOnly.sort(), envNames: [...names].sort(), wholeEnv: wholeEnv.sort(), ...(harness ? { harness } : {}), ms: Date.now() - started };
}
