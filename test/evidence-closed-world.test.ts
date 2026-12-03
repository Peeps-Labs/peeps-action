/**
 * The closed-world flag (BUILD-PLAN §10, 2026-12-02 12:25, all_routes precision, point v): true
 * only when Next itself serves the app (next start/dev, or Next's generated standalone server),
 * with no custom server, start wrapper, middleware or proxy. Unsure is false.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { closedWorld } from "../src/evidence/closed-world";

const scripts = { start: "next start -p 3200", dev: "next dev", build: "next build", serve: "node server.js", wrapped: "npm run start", standalone: "node .next/standalone/server.js", both: "next build && next start", custom: "tsx watch server.ts", loop: "npm run loop2", loop2: "npm run loop" };
const of = (start: string | null, admission: string[] = []) => closedWorld({ start, scripts, admission: admission as never });

test("Next itself serving the app is a closed world", () => {
  for (const start of ["next start", "npx next start -p 3200", "next dev --port 3000", "PORT=3200 NODE_ENV=production next start", "npm start", "npm run start", "pnpm start", "yarn start", "pnpm run dev", "bun run start", "npm run wrapped", "node .next/standalone/server.js", "PORT=3200 node ./.next/standalone/server.js", "npm run standalone", "next build && next start", "npm run build && npm run start", "npm run both", "npx --no-install next start"]) assert.equal(of(start), true, start);
});

test("a custom server, a wrapper, a shell construct or anything unread is not; nor is middleware or a proxy", () => {
  for (const start of ["node server.js", "npm run serve", "tsx server.ts", "npm run custom", "node dist/server.js", "node .next/standalone/../server.js", "next start & sleep 1", "next start | tee log", "sh -c 'next start'", "next start; node x.js", "next start || node x.js", "$(echo next) start", "`next` start", "npm run missing", "npm run loop", "concurrently \"next start\" \"node worker.js\"", "next export", "node .next/server.js", "next start && node x.js", "node x.js && next start", ""]) assert.equal(of(start), false, start);
  assert.equal(of(null), false, "no start command known");
  assert.equal(closedWorld({ start: "npm start", scripts: null, admission: [] }), false, "no package.json to read the script from");
  assert.equal(of("next start", ["middleware"]), false);
  assert.equal(of("next start", ["proxy"]), false);
  assert.equal(of("next start", ["routing_config"]), true, "another admission flag says nothing about who serves");
});

// Review Fable final (non-blocking 1): a preload is a start wrapper; a package another than Next's, a
// newline, and npm's pre/post lifecycle scripts run code this reader doesn't see.
test("a preload in the command's environment or the job's, another npx package, a newline, or a pre/post lifecycle script is not a closed world", () => {
  for (const start of ["NODE_OPTIONS=--require=./hook.cjs next start", "NODE_OPTIONS=--import=./hook.mjs next start", "NODE_OPTIONS=--max-old-space-size=4096 next start", "NODE_PATH=./shims next start", "FOO=--require=./hook.cjs next start", "npx --package=evil-next next start", "npx --package evil-next next start", "npx -p evil-next next start", "npx -c 'next start'", "next start\nnode proxy.js", "next start -p 3001\r\nnode proxy.js --listen 3000 --to 3001", "node proxy.js &\nnext start"]) assert.equal(of(start), false, JSON.stringify(start));
  // The job's own environment, which the app inherits: a preload there wraps the start too; a memory flag doesn't.
  const env = (vars: Record<string, string | undefined>, start = "next start") => closedWorld({ start, scripts, admission: [], env: vars });
  for (const options of ["--require ./hook.cjs", "--require=./hook.cjs", "-r ./hook.cjs", "--import ./hook.mjs", "--import=./hook.mjs", "--loader ts-node/esm", "--experimental-loader=./l.mjs", "--max-old-space-size=4096 --require ./hook.cjs"]) assert.equal(env({ NODE_OPTIONS: options }), false, options);
  assert.equal(env({ NODE_PATH: "./shims" }), false, "NODE_PATH");
  assert.equal(env({ NODE_OPTIONS: "--max-old-space-size=4096" }), true, "a memory flag wraps nothing");
  assert.equal(env({ NODE_OPTIONS: "", NODE_PATH: "" }), true, "empty is none");
  assert.equal(env({ NODE_OPTIONS: undefined }), true);
  assert.equal(env({ NODE_OPTIONS: "--require ./hook.cjs" }, "node .next/standalone/server.js"), false, "the standalone server is Node too");
  // npm runs `pre<name>` and `post<name>` beside the script (yarn classic, pnpm and bun may too): unread code around the start.
  const lifecycle = { start: "next start", prestart: "node proxy.js &", serve: "next start", postserve: "node after.js", dev: "next dev", build: "next build", both: "npm run build && npm run serve" };
  for (const start of ["npm start", "npm run start", "yarn start", "pnpm start", "bun run start", "npm run serve", "pnpm run serve", "npm run both"]) assert.equal(closedWorld({ start, scripts: lifecycle, admission: [] }), false, start);
  assert.equal(closedWorld({ start: "npm run dev", scripts: lifecycle, admission: [] }), true, "a script with no lifecycle hooks of its own");
  assert.equal(closedWorld({ start: "next start", scripts: lifecycle, admission: [] }), true, "not through npm: the hooks don't run");
});

// Fable re-check: a package manager flag that picks another package's scripts, a preloaded library, or a conditions switch.
test("a package manager run with a workspace, prefix, filter or cwd flag reads another package's scripts; LD_PRELOAD and --conditions wrap Node", () => {
  for (const start of ["npm start --workspace=web", "npm -w web start", "npm --prefix apps/web start", "npm run start --prefix apps/web", "pnpm --filter web start", "pnpm -F web start", "pnpm -C apps/web start", "yarn --cwd apps/web start", "yarn workspace web start", "bun run --cwd apps/web start", "npm start --silent"]) assert.equal(of(start), false, start);
  for (const start of ["LD_PRELOAD=./hook.so next start", "LD_PRELOAD=./hook.so npm start", "FOO=--conditions=react-server next start", "node --conditions=react-server .next/standalone/server.js"]) assert.equal(of(start), false, start);
  const env = (vars: Record<string, string | undefined>) => closedWorld({ start: "next start", scripts, admission: [], env: vars });
  assert.equal(env({ LD_PRELOAD: "./hook.so" }), false, "a preloaded library");
  assert.equal(env({ NODE_OPTIONS: "--conditions=react-server" }), false);
  assert.equal(env({ NODE_OPTIONS: "-C react-server" }), false);
  assert.equal(env({ LD_PRELOAD: "" }), true, "empty is none");
});
