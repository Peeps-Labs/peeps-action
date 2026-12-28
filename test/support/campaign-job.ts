/** A small app and a repository with tests of it, for the campaign's tools to run. */
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import type { RunnerEnv } from "../../src/env";

export async function listen(t: Pick<TestContext, "after">, server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

export const OWNER_COOKIE = "session=owner-session-4f1c9e";
export const GUEST_COOKIE = "session=guest-session-77ab02";
/** What the app's pages keep beside a sign-in, as long as a token and no secret. */
export const LAST_TEAM = "0b6f2f0e-1111-4c1c-9a3f-0a1b2c3d4e5f";

const PAGE = `<!doctype html><h1>Notes</h1><p id="count"></p><button>Add</button><p id="said"></p><script>
const count = async () => { document.querySelector("#count").textContent = "Notes: " + (await (await fetch("/api/notes")).json()).length; };
document.querySelector("button").onclick = async () => {
  const answer = await fetch("/api/notes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "one" }) });
  document.querySelector("#said").textContent = answer.ok ? "Saved" : "Not saved";
  await count();
};
count();
</script>`;

/** Notes anyone may add, and a page only the owner may open. `writes` counts the notes it was really sent. */
export async function notesApp(t: Pick<TestContext, "after">) {
  let notes: string[] = [];
  const seen = { writes: 0, cookies: [] as string[] };
  const origin = await listen(
    t,
    createServer((req, res) => {
      const json = (value: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
      if (req.url === "/reset") return json((notes = []));
      if (req.url === "/never") return;
      if (req.url === "/slow") return void setTimeout(() => json("late"), 600);
      if (req.url === "/plans") {
        seen.cookies.push(req.headers.cookie ?? "");
        const isOwner = req.headers.cookie?.includes(OWNER_COOKIE);
        return res.writeHead(isOwner ? 200 : 403, { "content-type": "text/html" }).end(isOwner ? "<h1>Secret plans</h1>" : "<h1>No access</h1>");
      }
      if (req.url !== "/api/notes") return res.writeHead(200, { "content-type": "text/html" }).end(PAGE);
      if (req.method === "POST") {
        seen.writes++;
        notes.push("one");
      }
      json(notes);
    }),
  );
  return { origin, seen, reset: () => fetch(`${origin}/reset`) };
}

/**
 * Its config is full of what a campaign's run must put aside: a proxy of its
 * own at each level, a web server, a reporter, retries and dropped traces.
 */
const CONFIG = `import { defineConfig } from "@playwright/test";
const own = { server: "http://127.0.0.1:9" };
export default defineConfig({
  testDir: "./tests", retries: 2, workers: 4, fullyParallel: true, preserveOutput: "never",
  reporter: [["./own-reporter.cjs"]],
  webServer: { command: "touch web-server-started && sleep 60", port: 9 },
  use: { baseURL: process.env.BASE_URL, proxy: own, trace: "off", launchOptions: { proxy: own, args: ["--lang=nl"] } },
  projects: [{ name: "web", retries: 3, use: { proxy: own, trace: "off" } }],
});
`;

const SPECS: Record<string, string> = {
  "add.spec.ts": `import { test, expect } from "@playwright/test";
test("adds a note", async ({ page, request }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Add" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible({ timeout: 2000 });
  expect((await request.get("/api/notes")).ok()).toBe(true);
});
`,
  "count.spec.ts": `import { test, expect } from "@playwright/test";
test("counts the new note", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Notes: 0")).toBeVisible({ timeout: 2000 });
  await page.getByRole("button", { name: "Add" }).click();
  await expect(page.getByText("Notes: 1")).toBeVisible({ timeout: 2000 });
});
`,
  "elsewhere.spec.ts": `import { test, expect } from "@playwright/test";
test("reaches only the app", async ({ page, browser, request }) => {
  expect((await page.goto("http://elsewhere.example/"))?.status()).toBe(403);
  const other = await browser.newContext();
  expect((await (await other.newPage()).goto("http://second.example/"))?.status()).toBe(403);
  expect((await request.get("http://third.example/")).status()).toBe(403);
  await request.get("/slow");
});
`,
  "plans.spec.ts": `import { test, expect } from "@playwright/test";
test("keeps a guest out of the plans", async ({ page, context }) => {
  const [name, value] = ${JSON.stringify(GUEST_COOKIE)}.split("=");
  await context.addCookies([{ name, value, url: process.env.BASE_URL }]);
  await page.goto("/plans");
  await expect(page.getByText("No access")).toBeVisible({ timeout: 2000 });
});
`,
  "hangs.spec.ts": `import { test, expect } from "@playwright/test";
import { spawn } from "node:child_process";
test("comes first", () => {});
test("never ends", async ({ page }) => {
  test.setTimeout(0);
  // One in a process group of its own, as a browser is.
  spawn("sleep", ["987"], { detached: true, stdio: "inherit" });
  spawn("sleep", ["987"], { stdio: "inherit" });
  await page.goto("/");
  await page.waitForTimeout(10 * 60_000);
});
`,
  "broken.spec.ts": `import { nothing } from "./not-there";\nnothing();\n`,
};

/** Signs in as whoever it is asked for, but knows no "stranger", and says a password while it is at it. */
const SIGN_IN = `#!/usr/bin/env node
const { writeFileSync } = require("node:fs");
const [out, origin, ...roles] = process.argv.slice(2);
const sessions = { owner: ${JSON.stringify(OWNER_COOKIE)}, guest: ${JSON.stringify(GUEST_COOKIE)} };
const cookie = (value) => { const [name, v] = value.split("="); return { name, value: v, domain: new URL(origin).hostname, path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }; };
for (const role of roles) {
  if (role === "odd") writeFileSync(out + "/odd.json", '{"cookies":"nonsense"}');
  if (!sessions[role]) { console.error("no account for " + role + " beside " + sessions.owner.split("=")[1]); process.exitCode = 3; continue; }
  writeFileSync(out + "/" + role + ".json", JSON.stringify({
    cookies: [cookie(sessions[role]), { ...cookie("back-to=" + encodeURIComponent(origin)), path: "/auth" }, { ...cookie("other=for-someone-else"), domain: "id.example.com" }],
    origins: [{ origin, localStorage: [{ name: "auth", value: JSON.stringify({ token: "stored-token-" + role, ready: true }) }, { name: "seen", value: "true" }, { name: "last-team", value: ${JSON.stringify(LAST_TEAM)} }] }],
  }));
}
`;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" }).trim();

export async function notesRepository(t: Pick<TestContext, "after">): Promise<RunnerEnv & { suite: string }> {
  const workspace = await realpath(await mkdtemp(path.join(tmpdir(), "peeps-campaign-repo-")));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  // Below the repository's root, as in a monorepo: Peeps names files from the root.
  const suite = path.join(workspace, "e2e");
  await mkdir(path.join(suite, "tests"), { recursive: true });
  await symlink(path.resolve(__dirname, "../../node_modules"), path.join(workspace, "node_modules"), "dir");
  await writeFile(path.join(suite, "playwright.config.ts"), CONFIG);
  await writeFile(path.join(suite, "own-reporter.cjs"), `module.exports = class { onBegin() { require("node:fs").writeFileSync(__dirname + "/own-reporter-ran", ""); } };\n`);
  for (const [name, source] of Object.entries(SPECS)) await writeFile(path.join(suite, "tests", name), source);
  await mkdir(path.join(workspace, ".peeps/campaign"), { recursive: true });
  await writeFile(path.join(workspace, ".peeps/campaign/sign-in"), SIGN_IN);
  await chmod(path.join(workspace, ".peeps/campaign/sign-in"), 0o755);
  await writeFile(path.join(workspace, ".gitignore"), "node_modules\n");
  git(workspace, "init", "-q", "-b", "main");
  git(workspace, "add", "-A");
  git(workspace, "commit", "-q", "-m", "init");
  return { workspace, suite, workingDirectory: suite, configPath: "playwright.config.ts", framework: "playwright", platform: "github", sessionId: "s1" } as unknown as RunnerEnv & { suite: string };
}

/** What git sees changed: a run leaves nothing. */
export const changes = (workspace: string) => git(workspace, "status", "--porcelain", "--untracked-files=all");

/**
 * Command lines of what runs with this app as its `BASE_URL`: Playwright, its
 * browser and all they started, whichever process group each is in.
 */
export async function processesOf(origin: string): Promise<string[]> {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
  const read = (pid: string, what: string) => readFile(`/proc/${pid}/${what}`, "utf8").catch(() => "");
  const found = await Promise.all(pids.map(async (pid) => ((await read(pid, "environ")).split("\0").includes(`BASE_URL=${origin}`) ? read(pid, "cmdline") : null)));
  return found.filter((line) => line !== null).map((line) => line.replaceAll("\0", " ").trim());
}
