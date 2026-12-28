/**
 * A run's files as they leave the job: a copy with the job's secrets masked,
 * in Playwright's HTML report (its traces, page snapshots and recorded
 * requests included), pytest's output, attachments and JUnit XML. The files
 * themselves stay as the tests wrote them, for the workflow's own steps.
 *
 * `vendor/artifact-scrubber.mjs` does the masking. It is Peeps' own masker,
 * the one a Peeps-hosted run uses, built in the peeps repository
 * (`docs/artifacts/README.md` there, "Masked on the runner"); see
 * `vendor/README.md`. It runs as its own process, so files too large for it
 * can't take the job down.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { MIN_SECRET_LENGTH } from "./tools";

/** From `src/` in tests and `dist/` in a job, both one level down. */
const MASKER = path.join(__dirname, "..", "vendor", "artifact-scrubber.mjs");

/** Inside attach-finish's own deadline, with time left to upload. */
const MASK_BUDGET_MS = 5 * 60_000;

/** For a masker out of time to write down which files it did not get to. */
const STOP_GRACE_MS = 5_000;

/** An environment variable named like a credential: the pytest plugin's rule. */
const SECRET_NAME = /TOKEN|SECRET|PASSW(OR)?D|API_?KEY|PRIVATE|CREDENTIAL|COOKIE|SESSION|_KEY$|^KEY$/i;

/** A session's id, which its name makes look like a credential. */
const NOT_SECRET = new Set(["PEEPS_SESSION_ID", "INPUT_SESSION-ID"]);

/** Under this, a job's own variable is as likely a word or a flag as a secret. */
const MIN_NAMED_LENGTH = 8;

/**
 * What to mask: the job's variables named like a credential, and the
 * passwords and API keys Peeps sent it, whatever their name.
 */
export function jobSecrets(env: NodeJS.ProcessEnv, shared: ReadonlyArray<string> = []): string[] {
  return [
    ...new Set([
      ...Object.entries(env).flatMap(([name, value]) => (value && value.length >= MIN_NAMED_LENGTH && SECRET_NAME.test(name) && !NOT_SECRET.has(name) ? [value] : [])),
      ...shared.filter((value) => value.length >= MIN_SECRET_LENGTH),
    ]),
  ];
}

/**
 * Writes a copy of `dir` at `to` with `secrets` masked, and says whether all of
 * it is there: when not, `to` holds only what was masked. `spec` is where the
 * values are for as long as that takes. Nothing here throws.
 */
export async function maskInto(
  { dir, to, spec, secrets }: { dir: string; to: string; spec: string; secrets: string[] },
  { budgetMs = MASK_BUDGET_MS, signal }: { budgetMs?: number; signal?: AbortSignal } = {},
): Promise<boolean> {
  let code: number | null = null;
  let child: ChildProcess | undefined;
  let deadline: NodeJS.Timeout | undefined;
  const kill = () => void child?.kill("SIGKILL");
  process.once("exit", kill);
  signal?.addEventListener("abort", kill);
  try {
    await writeFile(spec, JSON.stringify({ headers: [], baseUrls: [], secrets }), { mode: 0o600 });
    signal?.throwIfAborted();
    code = await new Promise<number | null>((resolve) => {
      // The job's NODE_OPTIONS are for its tests: a loader there could break this.
      const env = { ...process.env, NODE_OPTIONS: "" };
      child = spawn(process.execPath, [MASKER, spec, dir, to], { stdio: "ignore", env });
      // Not spawn's own `timeout`: when the masker can't start, Node leaves that
      // timer running, and the action would wait it out before it ends.
      deadline = setTimeout(() => {
        child?.kill("SIGTERM");
        deadline = setTimeout(kill, STOP_GRACE_MS);
      }, budgetMs);
      child.on("error", () => resolve(null));
      child.on("close", resolve);
    });
  } catch {
    // No room for the copy, most likely: the caller says so, like any other failure.
  }
  clearTimeout(deadline);
  process.off("exit", kill);
  signal?.removeEventListener("abort", kill);
  await rm(spec, { force: true }).catch(() => {});
  return code === 0;
}

/**
 * The folder to upload `dir` from: itself when the job has no secret,
 * else a masked copy. When masking fails, the copy holds only what was masked,
 * so a file can be missing from what Peeps gets but never unmasked. Like the
 * upload, it never fails the job. The copy is removed when the action ends,
 * its own deadline included: a runner can be kept between jobs.
 */
export async function maskedCopy(dir: string, shared: ReadonlyArray<string> = [], budgetMs = MASK_BUDGET_MS): Promise<string> {
  const secrets = jobSecrets(process.env, shared);
  if (secrets.length === 0 || !existsSync(dir)) return dir;
  const scratch = path.join(process.env.RUNNER_TEMP ?? tmpdir(), `peeps-masked-${randomUUID()}`);
  const masked = path.join(scratch, "files");
  await mkdir(scratch, { mode: 0o700 }).catch(() => {});
  const done = maskInto({ dir, to: masked, spec: path.join(scratch, "secrets.json"), secrets }, { budgetMs });
  // After the masker's own, which stops it first.
  process.once("exit", () => {
    try {
      rmSync(scratch, { recursive: true, force: true });
    } catch {
      // Best effort: a folder that can't be removed fails nothing.
    }
  });
  if (!(await done)) console.log("::warning::Peeps could not mask the job's secrets in all of the run's files, so some of them are not uploaded.");
  return masked;
}
