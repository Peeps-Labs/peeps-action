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
