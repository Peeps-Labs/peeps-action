/** The three state guards over each route's reachable effect paths (PQA-3201 A10). */
import { test } from "node:test";
import assert from "node:assert/strict";

import { routeStates, stateGuards } from "../src/evidence/server/state-guards";
import type { GuardFlag } from "../src/evidence/server/bound-types";
import type { StoreReachRoute } from "../src/evidence/server/store-reach";
import { BENCH, route, sourceTree } from "./support/store-tree";

const NONE: GuardFlag[] = [];
const guards = (files: Record<string, string>, routes: StoreReachRoute[]) => Object.fromEntries(stateGuards(routes, sourceTree(files)).map((r) => [r.route, r.guards]));
const one = (files: Record<string, string>, file: string) => guards({ ...BENCH, ...files }, [route("/x", file)])["/x"];

test("Fleet passes all three: its timer is awaited before the response", () => {
  assert.deepEqual(one({}, "app/c/timing/fleet-status/page.tsx"), NONE);
});

test("the bench's store routes pass: each takes its store before its first await, and the registry is no shared state", () => {
  const out = guards(BENCH, [
    route("/c/timing/dispatch-board", "app/c/timing/dispatch-board/page.tsx"),
    route("/c/cleanup/shared-draft/save", "app/c/cleanup/shared-draft/save/route.ts"),
    route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts"),
    route("/api/bench/variant", "app/api/bench/variant/route.ts"),
  ]);
  for (const id of Object.keys(out)) assert.deepEqual(out[id], NONE, id);
});

test("shared_state: a top-level let, a new Map, an empty literal, a mutated literal", () => {
  const handler = (decl: string, use: string) => ({ "app/api/x/route.ts": `${decl}\nexport function GET() { ${use}; return new Response(""); }\n` });
  assert.equal(one(handler(`let hits = 0;`, `hits++`), "app/api/x/route.ts")!.includes("shared_state"), true);
  assert.equal(one(handler(`const seen = new Map<string, number>();`, `seen.get("a")`), "app/api/x/route.ts")!.includes("shared_state"), true);
  assert.equal(one(handler(`const queue: string[] = [];`, `queue.length`), "app/api/x/route.ts")!.includes("shared_state"), true);
  assert.equal(one(handler(`const totals = { a: 1 };\nexport function bump() { totals.a += 1; }`, `totals.a`), "app/api/x/route.ts")!.includes("shared_state"), true);
  // Data, not state: a literal nobody writes, and a collection whose type forbids writing (the bench lint's rule).
  assert.equal(one(handler(`const LIMITS = { a: 1 };`, `LIMITS.a`), "app/api/x/route.ts")!.includes("shared_state"), false);
  assert.equal(one(handler(`const KNOWN: ReadonlySet<string> = new Set(["a"]);`, `KNOWN.has("a")`), "app/api/x/route.ts")!.includes("shared_state"), false);
});

test("shared_state follows reachable calls: state in a helper's module counts, state no reachable code touches doesn't", () => {
  const files = {
    "lib/memo.ts": `const cache = new Map<string, string>();\nexport function memo(k: string) { return cache.get(k) ?? k; }\nexport function pure(k: string) { return k.trim(); }\n`,
    "app/api/a/route.ts": `import { memo } from "@/lib/memo";\nexport function GET() { return new Response(memo("a")); }\n`,
    "app/api/b/route.ts": `import { pure } from "@/lib/memo";\nexport function GET() { return new Response(pure("a")); }\n`,
  };
  const out = guards(files, [route("/a", "app/api/a/route.ts"), route("/b", "app/api/b/route.ts")]);
  assert.equal(out["/a"]!.includes("shared_state"), true);
  assert.equal(out["/b"]!.includes("shared_state"), false);
});

test("late_store_take, the direct form: the save route with draftStore() moved below its await", () => {
  const moved = BENCH["app/c/cleanup/shared-draft/save/route.ts"]!.replace("  const draft = draftStore();\n", "").replace("  setDraft(draft, body.text);", "  setDraft(draftStore(), body.text);");
  assert.notEqual(moved, BENCH["app/c/cleanup/shared-draft/save/route.ts"]);
  assert.deepEqual(one({ "app/c/cleanup/shared-draft/save/route.ts": moved }, "app/c/cleanup/shared-draft/save/route.ts"), ["late_store_take"]);
});

test("late_store_take, the helper form: a synchronous helper called after the await takes the store", () => {
  const files = {
    "lib/persist.ts": `import { draftStore, setDraft } from "./draft-store";\nexport function persist(text: string) { setDraft(draftStore(), text); }\n`,
    "app/api/save/route.ts": `import { persist } from "@/lib/persist";\nexport async function POST(req: Request) {\n  const body = await req.json();\n  persist(body.text);\n  return Response.json({ saved: true });\n}\n`,
    "app/api/early/route.ts": `import { persist } from "@/lib/persist";\nexport async function POST(req: Request) {\n  persist("first");\n  await req.json();\n  return Response.json({ saved: true });\n}\n`,
  };
  assert.equal(one(files, "app/api/save/route.ts")!.includes("late_store_take"), true);
  assert.equal(one(files, "app/api/early/route.ts")!.includes("late_store_take"), false);
});

test("late_store_take across callbacks and loops: a take inside a .then, and a take in a loop that awaits", () => {
  const files = {
    "app/api/then/route.ts": `import { draftStore, setDraft } from "@/lib/draft-store";\nexport function POST(req: Request) {\n  return req.json().then((b) => { setDraft(draftStore(), b.text); return Response.json({}); });\n}\n`,
    "app/api/loop/route.ts": `import { counters, nextTick } from "@/lib/request-counter";\nexport async function POST() {\n  for (const name of ["a", "b"]) {\n    nextTick(counters(), name);\n    await new Promise((r) => setTimeout(r, 1));\n  }\n  return Response.json({});\n}\n`,
    "app/api/inner/route.ts": `import { counters, nextTick } from "@/lib/request-counter";\nexport async function POST() {\n  const s = counters();\n  ["a", "b"].forEach((n) => nextTick(s, n));\n  await Promise.resolve();\n  return Response.json({});\n}\n`,
  };
  assert.equal(one(files, "app/api/then/route.ts")!.includes("late_store_take"), true);
  assert.equal(one(files, "app/api/loop/route.ts")!.includes("late_store_take"), true);
  assert.equal(one(files, "app/api/inner/route.ts")!.includes("late_store_take"), false);
});

test("background_work: a timer nobody awaits, after(), a detached async call, a .then chain left running", () => {
  const files = {
    "lib/work.ts": `export async function sync() { await Promise.resolve(); }\n`,
    "app/api/timer/route.ts": `export function POST() { setTimeout(() => {}, 1000); return Response.json({}); }\n`,
    "app/api/interval/route.ts": `export function POST() { setInterval(() => {}, 1000); return Response.json({}); }\n`,
    "app/api/after/route.ts": `import { after } from "next/server";\nexport function POST() { after(() => {}); return Response.json({}); }\n`,
    "app/api/detached/route.ts": `import { sync } from "@/lib/work";\nexport function POST() { sync(); return Response.json({}); }\n`,
    "app/api/void/route.ts": `import { sync } from "@/lib/work";\nexport function POST() { void sync(); return Response.json({}); }\n`,
    "app/api/then/route.ts": `export function POST() { fetch("https://x.example.com").then(() => {}); return Response.json({}); }\n`,
    "app/api/awaited/route.ts": `import { sync } from "@/lib/work";\nexport async function POST() { await sync(); await new Promise((r) => setTimeout(r, 5)); return Response.json({}); }\n`,
  };
  for (const name of ["timer", "interval", "after", "detached", "void", "then"]) assert.equal(one(files, `app/api/${name}/route.ts`)!.includes("background_work"), true, name);
  assert.equal(one(files, "app/api/awaited/route.ts")!.includes("background_work"), false);
});

test("browser-only code isn't server work: an effect hook's callback and an event handler don't run on the server", () => {
  const files = {
    "app/c/k/table.tsx": `"use client";\nimport { useEffect, useState } from "react";\nexport function Table() {\n  const [rows, setRows] = useState<string[]>([]);\n  useEffect(() => { fetch("/c/k/rows").then((r) => r.json()).then(setRows); }, []);\n  return <button onClick={() => { setTimeout(() => setRows([]), 10); }}>{rows.length}</button>;\n}\n`,
    "app/c/k/page.tsx": `import { Table } from "./table";\nexport default function Page() { return <Table />; }\n`,
  };
  assert.deepEqual(one(files, "app/c/k/page.tsx"), NONE);
  // The control: the same timer in the component's body runs during the server render.
  const body = { ...files, "app/c/k/table.tsx": files["app/c/k/table.tsx"].replace("  return <button", "  setTimeout(() => {}, 10);\n  return <button") };
  assert.equal(one(body, "app/c/k/page.tsx")!.includes("background_work"), true);
});

test("an unchanged helper reached by a changed caller: the guards are over every reachable path, not over changed modules", () => {
  const files = {
    "lib/notify.ts": `export function notifyLater(text: string) { setTimeout(() => console.log(text), 100); }\n`,
    "app/api/caller/route.ts": `import { notifyLater } from "@/lib/notify";\nexport function POST() { notifyLater("saved"); return Response.json({}); }\n`,
  };
  assert.deepEqual(one(files, "app/api/caller/route.ts"), ["background_work"]);
});

test("a route's state: its stores (A9) and its guards together", () => {
  const states = routeStates([route("/c/timing/dispatch-board", "app/c/timing/dispatch-board/page.tsx")], sourceTree(BENCH));
  assert.deepEqual(states, [{ route: "/c/timing/dispatch-board", stores: [{ id: "store:process:request-counters", access: "writer" }], guards: NONE }]);
});

test("an entry Peeps can't read trips every guard", () => {
  assert.deepEqual(guards(BENCH, [route("/gone", "app/gone/page.tsx")])["/gone"], ["shared_state", "late_store_take", "background_work"]);
});
