/**
 * A second reporter on the action's own `--list` run: each project's `dependencies` and
 * `teardown`, and the `use.baseURL` and `use.extraHTTPHeaders` the harness binds, which
 * Playwright's JSON report leaves out of `config.projects`. Server evidence
 * needs them to keep a setup or teardown project's files out of runs of their own
 * (PQA-3201 PR 3). Bundled to `dist/list-projects.js`; dependency-free.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import type { FullConfig, Reporter } from "@playwright/test/reporter";

/** Each header's value as its sha256: it binds the same, with no plaintext copy of a token on disk (review Fable A2 #8). */
function hashedHeaders(headers: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!headers) return undefined;
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, `sha256:${createHash("sha256").update(String(value)).digest("hex")}`]));
}

export default class ListProjects implements Reporter {
  onBegin(config: FullConfig): void {
    const file = process.env.PEEPS_PROJECTS_FILE;
    if (!file) return;
    // PQA-3201 A2: what the harness binds of each project's `use`, as resolved.
    const projects = config.projects.map((project) => ({
      name: project.name,
      dependencies: project.dependencies,
      teardown: project.teardown,
      use: { baseURL: project.use?.baseURL, extraHTTPHeaders: hashedHeaders(project.use?.extraHTTPHeaders) },
    }));
    writeFileSync(file, JSON.stringify(projects), { mode: 0o600 });
    // PQA-3201 A2: every global setup and teardown. The public config holds only the first of each;
    // Playwright runs the whole list it keeps internally. Absent there: unreadable, never the first alone.
    const internal = Object.getOwnPropertySymbols(config)
      .filter((symbol) => symbol.description === "configInternalSymbol")
      .map((symbol) => (config as unknown as Record<symbol, { globalSetups?: unknown; globalTeardowns?: unknown }>)[symbol])[0];
    const strings = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null);
    const setups = strings(internal?.globalSetups);
    const teardowns = strings(internal?.globalTeardowns);
    writeFileSync(`${file}.hooks.json`, JSON.stringify(setups && teardowns ? { setups, teardowns } : { unreadable: true }), { mode: 0o600 });
  }

  printsToStdio(): boolean {
    return false;
  }
}
