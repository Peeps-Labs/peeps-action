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
import { exportedClients, requestsIn } from "../reach/adapters/fetch";
import { Resolver } from "../reach/text-graph";
import { buildInputOf } from "./fingerprint/read-build";
import { sha16, type Fingerprint } from "./fingerprint/rules";
import { envNamesIn } from "./harness-env";
import { harnessSources } from "./harness-sources";
import { factor, type Enrichment } from "./enrich-wire";
import { routeClosures, type RouteRequests } from "./server/route-closure";
import { routeStatesFor } from "./server/state-guards";

export function enrichNextDir(
  nextDir: string,
  sourcePrefix: string,
  fingerprint: Fingerprint,
  repoRoot: string,
  suite?: { config: string | null; specs: string[]; globalSetups: string[] },
  listFiles?: () => string[],
): Enrichment {
  const started = Date.now();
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
  const names = new Set<string>();
  const wholeEnv: string[] = [];
  // Each closure source once, read on demand: its own requests, and its environment names when it runs on the server.
  const requestsFor = (source: string, server: boolean): RouteRequests | undefined => {
    if (!/\.(?:[cm]?[jt]sx?)$/.test(source) || source.startsWith("[")) return undefined;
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
          got = requestsIn(source, text, importedClients(source, text));
        } catch {
          // A source the parser can't take could request anything.
          got = { paths: [], opaque: true };
        }
        if (server) {
          const env = envNamesIn(text);
          for (const name of env.names) names.add(name);
          if (env.dynamic) wholeEnv.push(source);
        }
      }
      parsed.set(source, got);
    }
    return got ?? undefined;
  };
  const closures = routeClosures({ ...buildInputOf(nextDir, sourcePrefix), fingerprint, requestsFor });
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
      }
    : null;
  const states = tree ? routeStatesFor(closures, tree) : null;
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
