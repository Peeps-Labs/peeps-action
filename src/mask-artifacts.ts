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
  const spec = path.join(scratch, "secrets.json");
  const masked = path.join(scratch, "files");
  let code: number | null = null;
  let child: ChildProcess | undefined;
  let deadline: NodeJS.Timeout | undefined;
  process.once("exit", () => {
    child?.kill("SIGKILL");
    try {
      rmSync(scratch, { recursive: true, force: true });
    } catch {
      // Best effort: a folder that can't be removed fails nothing.
    }
  });
  try {
    await mkdir(scratch, { mode: 0o700 });
    await writeFile(spec, JSON.stringify({ headers: [], baseUrls: [], secrets }), { mode: 0o600 });
    code = await new Promise<number | null>((resolve) => {
      // The job's NODE_OPTIONS are for its tests: a loader there could break this.
      const env = { ...process.env, NODE_OPTIONS: "" };
      child = spawn(process.execPath, [MASKER, spec, dir, masked], { stdio: "ignore", env });
      // Not spawn's own `timeout`: when the masker can't start, Node leaves that
      // timer running, and the action would wait it out before it ends.
      deadline = setTimeout(() => child?.kill("SIGKILL"), budgetMs);
      child.on("error", () => resolve(null));
      child.on("close", resolve);
    });
  } catch {
    // No room for the copy, most likely: said below, like any other failure.
  }
  clearTimeout(deadline);
  await rm(spec, { force: true }).catch(() => {});
  if (code !== 0) console.log("::warning::Peeps could not mask the job's secrets in all of the run's files, so some of them are not uploaded.");
  return masked;
}
