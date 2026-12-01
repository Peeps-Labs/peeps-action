/**
 * The harness a fingerprint binds (PQA-3201 A2, BUILD-PLAN §2.1): how this job runs its
 * tests, as seven digests Peeps compares base to head, naming the first that differs
 * (`harness_unbound`). Each digest is an HMAC under the project key, never a plain hash: a
 * short secret in the environment would be guessable. Pure: `job.ts` gathers the inputs.
 *
 * - **app_start**: the `app-start` and `app-ready-url` inputs.
 * - **environment**: each `(name, value)` of `harnessEnvNames`, an unset name as unset.
 * - **fixtures**: the bytes of the modules that call `base.extend`, and global setup and teardown.
 * - **project**: each selected Playwright project's name, its `use.baseURL` and
 *   `use.extraHTTPHeaders`, and its dependencies.
 * - **matrix**: the leg (`GITHUB_JOB`) and whatever matrix values the job can see.
 * - **workers**, **retries**: as the `--list --reporter=json` config resolved them.
 *
 * A component whose input the job doesn't have is left out, never `unknown`: Peeps leaves it
 * out of the comparison on both sides. `null` is only for an input present but unreadable.
 */
import { keyedId } from "./hash";
import { HARNESS_COMPONENTS, type HarnessComponent, type HarnessDigest } from "./server/bound-types";

export interface HarnessProject {
  name: string;
  dependencies?: string[];
  use?: { baseURL?: string; extraHTTPHeaders?: Record<string, string> };
}

export interface HarnessInput {
  appStart: { start: string; readyUrl: string } | null;
  /** The names `harnessEnvNames` gives, and the job's environment to read their values from. */
  env: { names: string[]; values: Readonly<Record<string, string | undefined>> } | "unreadable";
  /** Repo-relative path and content of each fixture, global setup and teardown module. */
  fixtures: Array<{ file: string; bytes: string }> | "unreadable";
  projects?: HarnessProject[];
  matrix: { leg: string; values: Record<string, unknown> | null };
  workers?: number;
  retries?: Array<{ project: string; retries: number }>;
}

/** CI's and Peeps' own variables: they differ between any two jobs and say nothing of the harness. */
const NOT_HARNESS = /^(?:GITHUB_|RUNNER_|ACTIONS_|PEEPS_)|^CI$/;

/** The environment names the harness binds: the action's own `extraEnv` and the names the sources reference statically. */
export function harnessEnvNames(extraEnv: readonly string[], referenced: readonly string[]): string[] {
  return [...new Set([...extraEnv, ...referenced])].filter((name) => !NOT_HARNESS.test(name)).sort();
}

const NAME = "[A-Za-z_][A-Za-z0-9_]*";
const DOTTED = new RegExp(`\\bprocess\\.env\\.(${NAME})`, "g");
const BRACKETED = new RegExp(`\\bprocess\\.env\\[\\s*(["'\`])(${NAME})\\1\\s*\\]`, "g");
const COMPUTED = /\bprocess\.env\[(?!\s*["'`][A-Za-z_][A-Za-z0-9_]*["'`]\s*\])/;
const DESTRUCTURED = /\{([^{}]*)\}\s*=\s*process\.env\b/g;

/**
 * The environment names a source references as `process.env.NAME`, `process.env["NAME"]` or
 * `const { NAME } = process.env`. A computed `process.env[x]` can't name one: `dynamic`, for
 * the caller to log; it contributes nothing.
 */
export function envNamesIn(text: string): { names: string[]; dynamic: boolean } {
  const names = new Set<string>();
  for (const match of text.matchAll(DOTTED)) names.add(match[1]!);
  for (const match of text.matchAll(BRACKETED)) names.add(match[2]!);
  for (const match of text.matchAll(DESTRUCTURED)) {
    for (const part of match[1]!.split(",")) {
      const name = /^\s*(?:\.\.\.)?\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(part)?.[1];
      if (name && !part.trim().startsWith("...")) names.add(name);
    }
  }
  return { names: [...names].sort(), dynamic: COMPUTED.test(text) };
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Sorted keys at every level, so equal values give equal text whatever order they came in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    return `{${entries.sort(([a], [b]) => byText(a, b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function harnessDigests(key: Buffer, input: HarnessInput): HarnessDigest[] {
  const of = (component: HarnessComponent, value: unknown): HarnessDigest => ({ component, digest: keyedId(key, "harness", `${component}\u0000${canonical(value)}`).slice(0, 16) });
  const out = new Map<HarnessComponent, HarnessDigest>();
  out.set("app_start", of("app_start", input.appStart));
  out.set(
    "environment",
    input.env === "unreadable"
      ? { component: "environment", digest: null }
      : of("environment", [...new Set(input.env.names)].sort(byText).map((name) => [name, input.env === "unreadable" ? null : (input.env.values[name] ?? null)])),
  );
  out.set(
    "fixtures",
    input.fixtures === "unreadable" ? { component: "fixtures", digest: null } : of("fixtures", [...input.fixtures].sort((a, b) => byText(a.file, b.file)).map((f) => [f.file, f.bytes])),
  );
  if (input.projects)
    out.set(
      "project",
      of(
        "project",
        [...input.projects].sort((a, b) => byText(a.name, b.name)).map((p) => ({ name: p.name, dependencies: [...(p.dependencies ?? [])].sort(byText), baseURL: p.use?.baseURL ?? null, extraHTTPHeaders: p.use?.extraHTTPHeaders ?? null })),
      ),
    );
  out.set("matrix", of("matrix", input.matrix));
  if (input.workers !== undefined) out.set("workers", of("workers", input.workers));
  if (input.retries) out.set("retries", of("retries", [...input.retries].sort((a, b) => byText(a.project, b.project)).map((r) => [r.project, r.retries])));
  return HARNESS_COMPONENTS.filter((c) => out.has(c)).map((c) => out.get(c)!);
}
