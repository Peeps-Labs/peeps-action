/**
 * Runs a program that starts others and leaves none of them behind. It leads a
 * process group of its own; a browser it starts leads another, so on the way
 * out every group under it is ended, not only its own. What outlived its parent
 * is under nothing any more, and is known by a mark in its environment.
 */
import { randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { open, readdir, readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

/** What is told to stop has this long to close its browser. */
const GRACE_MS = 3_000;

const signalGroup = (group: number, signal: NodeJS.Signals | 0): boolean => {
  try {
    return process.kill(-group, signal);
  } catch {
    return false; // Gone already.
  }
};

/** `groups`, and every group led by something started from one of them. */
async function groupsUnder(groups: Set<number>): Promise<Set<number>> {
  // Without `ps` only the program's own group is known; a browser still ends
  // when the pipe to what started it closes.
  const { stdout } = await promisify(execFile)("ps", ["-A", "-o", "pid=,ppid=,pgid="], { maxBuffer: 8 * 1024 * 1024 }).catch(() => ({ stdout: "" }));
  const all = stdout.split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  const groupOf = new Map(all.map(([pid, , group]) => [pid, group]));
  const found = new Set(groups);
  for (let before = 0; before < found.size; ) {
    before = found.size;
    for (const [, parent, group] of all) if (group && found.has(groupOf.get(parent) ?? 0)) found.add(group);
  }
  return found;
}

/** Every process with this in its environment, where the system shows it (Linux). */
async function marked(mark: string): Promise<number[]> {
  const pids = (await readdir("/proc").catch(() => [])).filter((name) => /^\d+$/.test(name));
  const has = await Promise.all(pids.map((pid) => readFile(`/proc/${pid}/environ`, "latin1").then((env) => env.split("\0").includes(mark), () => false)));
  return pids.filter((_, i) => has[i]).map(Number);
}

async function endAll(leader: number, mark: string, graceMs: number): Promise<void> {
  let groups = new Set([leader]);
  if (graceMs > 0) {
    groups = await groupsUnder(groups);
    signalGroup(leader, "SIGTERM");
    for (const until = Date.now() + graceMs; Date.now() < until && signalGroup(leader, 0); ) await sleep(50);
  }
  for (const group of await groupsUnder(groups)) signalGroup(group, "SIGKILL");
  for (const pid of await marked(mark)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Gone already.
    }
  }
}

export type Ended = "by itself" | "out of time" | "stopped";

/** Its output goes to `log`, a new file only this user can read, and nowhere else. */
export async function runToTheEnd(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; log: string; timeoutMs: number; signal: AbortSignal },
): Promise<{ code: number | null; ended: Ended }> {
  const { cwd, env, signal } = options;
  signal.throwIfAborted();
  const log = await open(options.log, "wx", 0o600);
  const id = randomUUID();
  const child = spawn(command, args, { cwd, env: { ...env, PEEPS_CAMPAIGN_RUN: id }, stdio: ["ignore", log.fd, log.fd], detached: true });
  const exited = new Promise<number | null>((resolve) => {
    child.once("exit", resolve);
    child.once("error", () => resolve(null));
  });
  await log.close();
  let timer: NodeJS.Timeout | undefined;
  let stop: (() => void) | undefined;
  const ended = await Promise.race<Ended>([
    exited.then(() => "by itself"),
    new Promise((resolve) => (timer = setTimeout(() => resolve("out of time"), options.timeoutMs))),
    new Promise((resolve) => {
      signal.addEventListener("abort", (stop = () => resolve("stopped")));
      // It may have been told while the log was opened.
      if (signal.aborted) stop();
    }),
  ]);
  clearTimeout(timer);
  signal.removeEventListener("abort", stop!);
  if (child.pid !== undefined) await endAll(child.pid, `PEEPS_CAMPAIGN_RUN=${id}`, ended === "by itself" ? 0 : GRACE_MS);
  return { code: await exited, ended };
}

/** The end of what a program printed, from the start of a line, so no secret loses its first half before it is masked. */
export async function tailOf(log: string): Promise<string> {
  const text = await readFile(log, "utf8").catch(() => "");
  const end = text.length <= 4000 ? text : text.slice(-4000).replace(/^.*\n?/, "");
  return end.replace(/\u001b\[[0-9;]*m/g, "").trim();
}
