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
  assert.equal(one(handler(`const seen = new Map<string, number>();`, `seen.set("a", (seen.get("a") ?? 0) + 1)`), "app/api/x/route.ts")!.includes("shared_state"), true);
  assert.equal(one(handler(`const queue: string[] = [];`, `queue.length`), "app/api/x/route.ts")!.includes("shared_state"), true);
  assert.equal(one(handler(`const totals = { a: 1 };\nexport function bump() { totals.a += 1; }`, `totals.a`), "app/api/x/route.ts")!.includes("shared_state"), true);
  // Data, not state: a literal nobody writes, and a collection whose type forbids writing (the bench lint's rule).
  assert.equal(one(handler(`const LIMITS = { a: 1 };`, `LIMITS.a`), "app/api/x/route.ts")!.includes("shared_state"), false);
  assert.equal(one(handler(`const KNOWN: ReadonlySet<string> = new Set(["a"]);`, `KNOWN.has("a")`), "app/api/x/route.ts")!.includes("shared_state"), false);
});

test("shared_state follows reachable calls: state in a helper's module counts, state no reachable code touches doesn't", () => {
  const files = {
    "lib/memo.ts": `const cache = new Map<string, string>();\nexport function memo(k: string) { const v = cache.get(k) ?? k; cache.set(k, v); return v; }\nexport function pure(k: string) { return k.trim(); }\n`,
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

// ---- Review round 1 (review-code-1-sol.md, review-code-1-opus.md): every probe as a test. ----

const EVERY = ["shared_state", "late_store_take", "background_work"];
const has = (flags: readonly string[] | undefined, flag: string) => flags!.includes(flag);

test("sol 2: code Peeps can't follow trips every guard: export *, a side-effect import, an unreadable helper, an unresolved local import", () => {
  assert.deepEqual(one({ "lib/h.ts": `import { draftStore } from "./draft-store";\nexport async function POST(req: Request) { await req.text(); draftStore().text = "x"; return new Response(""); }\n`, "app/api/x/route.ts": `export * from "@/lib/h";\n` }, "app/api/x/route.ts"), ["late_store_take"]);
  assert.deepEqual(one({ "lib/boot.ts": `setInterval(() => {}, 1000);\n`, "app/api/x/route.ts": `import "@/lib/boot";\nexport function GET() { return new Response(""); }\n` }, "app/api/x/route.ts"), ["background_work"]);
  assert.deepEqual(one({ "lib/broken.ts": `export function save( {`, "app/api/x/route.ts": `import { save } from "@/lib/broken";\nexport function POST() { save(); return new Response(""); }\n` }, "app/api/x/route.ts"), EVERY);
  assert.deepEqual(one({ "app/api/x/route.ts": `import { save } from "../../../lib/missing";\nexport function POST() { save(); return new Response(""); }\n` }, "app/api/x/route.ts"), EVERY);
});

test("sol 3: a recursive pair keeps its guards whichever route is read first", () => {
  const files = {
    ...BENCH,
    "lib/rec.ts": `import { draftStore } from "./draft-store";\nexport async function a(n: number): Promise<void> { await Promise.resolve(); draftStore().text = "a"; if (n > 0) await b(n - 1); }\nexport async function b(n: number): Promise<void> { if (n > 0) await a(n - 1); }\n`,
    "app/api/p1/route.ts": `import { a } from "@/lib/rec";\nexport async function POST() { await a(1); return new Response(""); }\n`,
    "app/api/p2/route.ts": `import { b } from "@/lib/rec";\nexport async function POST() { await b(1); return new Response(""); }\n`,
  };
  const p1 = route("/p1", "app/api/p1/route.ts");
  const p2 = route("/p2", "app/api/p2/route.ts");
  for (const order of [[p1, p2], [p2, p1]]) assert.deepEqual(guards(files, order), { "/p1": ["late_store_take"], "/p2": ["late_store_take"] });
});

test("sol 5, opus 7e: a timer in an awaited executor that doesn't settle it outlives the response", () => {
  const files = { "app/api/x/route.ts": `import { draftStore } from "@/lib/draft-store";\nexport async function POST() {\n  const d = draftStore();\n  await new Promise<void>((r) => { setTimeout(r, 1); setTimeout(() => { d.text = "late"; }, 1000); });\n  return new Response("");\n}\n` };
  assert.equal(has(one(files, "app/api/x/route.ts"), "background_work"), true);
  // The control: Fleet's timer is the executor's resolve.
  assert.equal(has(one({}, "app/c/timing/fleet-status/page.tsx"), "background_work"), false);
  // A timer whose callback calls resolve also settles it.
  const settles = { "app/api/x/route.ts": `export async function POST() { await new Promise<void>((r) => setTimeout(() => r(), 5)); return new Response(""); }\n` };
  assert.equal(has(one(settles, "app/api/x/route.ts"), "background_work"), false);
});

test("sol 5, opus 7a-d: Promise.all left running, a promise bound and never awaited, an async method of a module object, a package call left running", () => {
  const work = { "lib/work.ts": `export async function w() { await Promise.resolve(); }\nexport const mailer = { async send() { await Promise.resolve(); } };\n` };
  const cases: Record<string, string> = {
    all: `import { w } from "@/lib/work";\nexport async function POST() { Promise.all([w()]); return new Response(""); }\n`,
    bound: `import { w } from "@/lib/work";\nexport async function POST() { const p = w(); return new Response(""); }\n`,
    method: `import { mailer } from "@/lib/work";\nexport async function POST() { mailer.send(); return new Response(""); }\n`,
    ns: `import * as work from "@/lib/work";\nexport async function POST() { work.w(); return new Response(""); }\n`,
    pkg: `import { sendEmail } from "some-mailer";\nexport async function POST() { sendEmail({ to: "a" }); return new Response(""); }\n`,
    fetchAll: `export async function POST() { Promise.all([fetch("https://x.example.com")]); return new Response(""); }\n`,
  };
  for (const [name, text] of Object.entries(cases)) assert.equal(has(one({ ...work, "app/api/x/route.ts": text }, "app/api/x/route.ts"), "background_work"), true, name);
  // Controls: awaited, returned, or awaited later.
  const fine: Record<string, string> = {
    awaited: `import { w } from "@/lib/work";\nexport async function POST() { await Promise.all([w()]); return new Response(""); }\n`,
    later: `import { w } from "@/lib/work";\nexport async function POST() { const p = w(); await p; return new Response(""); }\n`,
    returned: `import { w } from "@/lib/work";\nexport function POST() { return w().then(() => new Response("")); }\n`,
    sync: `import { revalidateTag } from "next/cache";\nexport async function POST() { revalidateTag("x"); return new Response(""); }\n`,
  };
  for (const [name, text] of Object.entries(fine)) assert.equal(has(one({ ...work, "app/api/x/route.ts": text }, "app/api/x/route.ts"), "background_work"), false, name);
});

test("sol 6, opus 8: shared state through an alias, from another module, nested in a readonly container, an unfamiliar class, a class's static field, an IIFE", () => {
  const route = (decl: string, use: string, extra: Record<string, string> = {}) => one({ ...extra, "app/api/x/route.ts": `${decl}\nexport function POST() { ${use}; return new Response(""); }\n` }, "app/api/x/route.ts");
  assert.equal(has(route(`const totals = { n: 0 };`, `const alias = totals; alias.n++`), "shared_state"), true, "alias");
  assert.equal(has(route(`import { totals } from "@/lib/totals";`, `totals.n++`, { "lib/totals.ts": `export const totals = { n: 0 };\n` }), "shared_state"), true, "imported literal");
  assert.equal(has(route(`import { bump } from "@/lib/totals";\nimport { totals } from "@/lib/totals";`, `bump(totals)`, { "lib/totals.ts": `export const totals = { n: 0 };\nexport function bump(t: { n: number }) { t.n++; }\n` }), "shared_state"), true, "through a parameter");
  assert.equal(has(route(`const BY_ID: ReadonlyMap<string, { n: number }> = new Map([["a", { n: 0 }]]);`, `BY_ID.get("a")!.n++`), "shared_state"), true, "nested in a ReadonlyMap");
  assert.equal(has(route(`import { LRUCache } from "lru-cache";\nconst cache = new LRUCache<string, string>({ max: 10 });`, `cache.set("a", "b")`), "shared_state"), true, "LRU");
  assert.equal(has(route(`class Box { n = 0; }\nconst box = new Box();`, `box.n++`), "shared_state"), true, "a user class");
  assert.equal(has(route(`class Hits { static seen = new Map<string, number>(); }`, `Hits.seen.set("a", 1)`), "shared_state"), true, "a static field");
  assert.equal(has(route(`const memo = (() => { const m = new Map<string, number>(); return (k: string) => m.get(k) ?? m.set(k, 1).get(k); })();`, `memo("a")`), "shared_state"), true, "an IIFE");
  assert.equal(has(route(`import { processState } from "@/lib/process-state";\nconst held = processState("m", () => ({ n: 0 }));`, `held.n++`, BENCH), "shared_state"), true, "a store held past the reset");
  // Controls: data, not state.
  assert.equal(has(route(`const KNOWN: ReadonlySet<string> = new Set(["a"]);`, `KNOWN.has("a")`), "shared_state"), false);
  assert.equal(has(route(`const PATTERN = new RegExp("a+");`, `PATTERN.test("a")`), "shared_state"), false);
});

test("sol 7: a store taken after an await through a conditional-assignment accessor is late", () => {
  const registry = `const slots = globalThis as unknown as Record<symbol, unknown>;\nexport function get<T>(name: string, create: () => T): T {\n  const key = Symbol.for(name);\n  if (!slots[key]) slots[key] = create();\n  return slots[key] as T;\n}\n`;
  const files = { "lib/reg.ts": registry, "app/api/x/route.ts": `import { get } from "@/lib/reg";\nexport async function POST(req: Request) { await req.text(); get("jobs", () => ({ n: 0 })).n++; return new Response(""); }\n` };
  assert.deepEqual(one(files, "app/api/x/route.ts"), ["late_store_take"]);
});

test("opus 10: a server action a client handler or effect calls runs on the server: its stores count for the page", async () => {
  const { storeReach } = await import("../src/evidence/server/store-reach");
  const files = {
    ...BENCH,
    "app/c/d/actions.ts": `"use server";\nimport { draftStore, setDraft } from "@/lib/draft-store";\nexport async function saveDraft(text: string) { setDraft(draftStore(), text); }\n`,
    "app/c/d/editor.tsx": `"use client";\nimport { useEffect } from "react";\nimport { saveDraft } from "./actions";\nexport function Editor() {\n  useEffect(() => { void saveDraft("autosave"); }, []);\n  return <button onClick={() => saveDraft("x")}>Save</button>;\n}\n`,
    "app/c/d/page.tsx": `import { Editor } from "./editor";\nexport default function Page() { return <Editor />; }\n`,
    "app/c/e/page.tsx": `import { draftStore } from "@/lib/draft-store";\nexport default function Page() {\n  async function save(text: string) { "use server"; draftStore().text = text; }\n  return <form action={save}><button>Save</button></form>;\n}\n`,
  };
  const out = storeReach([route("/c/d", "app/c/d/page.tsx"), route("/c/e", "app/c/e/page.tsx")], sourceTree(files));
  assert.deepEqual(out.map((r) => r.stores), [[{ id: "store:process:draft", access: "writer" }], [{ id: "store:process:draft", access: "writer" }]]);
});

test("Peeps' shapes: a constant that can't change escapes harmlessly; one that can is shared state", () => {
  const route = (decl: string) => one({ "app/api/x/route.ts": `import { audit } from "some-audit";\n${decl}\nexport function POST() { audit(VALUE); return new Response(""); }\n` }, "app/api/x/route.ts");
  for (const decl of [
    `const VALUE: ReadonlySet<RouteId> = new Set<RouteId>();\ntype RouteId = string & { brand: true };`,
    `const VALUE = { a: { b: 1 } } as const;`,
    `const VALUE = Object.freeze({ a: 1 });`,
    `const VALUE: Readonly<Record<string, number>> = { a: 1 };`,
  ]) assert.equal(has(route(decl), "shared_state"), false, decl);
  for (const decl of [`const VALUE = { a: { b: 1 } };`, `const VALUE = new Map<string, number>();`]) assert.equal(has(route(decl), "shared_state"), true, decl);
});

test("Peeps' shapes: a client component's callbacks run in the browser; only what renders on the server counts", () => {
  const files = {
    "app/c/k/panel.tsx": `"use client";\nimport { useMemo } from "react";\nimport { toast } from "sonner";\nimport { useMutation } from "@tanstack/react-query";\nimport { counters, nextTick } from "@/lib/request-counter";\nexport function Panel() {\n  const save = useMutation({ mutationFn: async () => 1, onError: (e: Error) => { toast.error(e.message); setTimeout(() => {}, 100); } });\n  return <button onClick={() => save.mutate()}>Save</button>;\n}\nexport function Rendered() {\n  const n = useMemo(() => nextTick(counters(), "x"), []);\n  return <p>{n}</p>;\n}\n`,
    "app/c/k/page.tsx": `import { Panel } from "./panel";\nexport default function Page() { return <Panel />; }\n`,
    "app/c/l/page.tsx": `import { Rendered } from "../k/panel";\nexport default function Page() { return <Rendered />; }\n`,
  };
  assert.deepEqual(one(files, "app/c/k/page.tsx"), []);
  // useMemo runs while the server renders: its write counts.
  assert.deepEqual(guards({ ...BENCH, ...files }, [route("/l", "app/c/l/page.tsx")])["/l"], []);
  const { storeReach } = require("../src/evidence/server/store-reach") as typeof import("../src/evidence/server/store-reach");
  assert.deepEqual(storeReach([route("/l", "app/c/l/page.tsx")], sourceTree({ ...BENCH, ...files }))[0]!.stores, [{ id: "store:process:request-counters", access: "writer" }]);
});

test("Peeps' shapes: a timer that rejects the awaited promise settles it (a timeout race)", () => {
  const files = { "app/api/x/route.ts": `export async function POST() {\n  await Promise.race([fetch("https://x.example.com"), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 5000))]);\n  return new Response("");\n}\n` };
  assert.equal(has(one(files, "app/api/x/route.ts"), "background_work"), false);
});

test("past its walk budget every guard trips", () => {
  const files = { ...BENCH, "lib/chain.ts": `export function a() { b(); }\nexport function b() { c(); }\nexport function c() {}\n`, "app/api/x/route.ts": `import { a } from "@/lib/chain";\nexport function POST() { a(); return new Response(""); }\n` };
  assert.deepEqual(stateGuards([route("/x", "app/api/x/route.ts")], sourceTree(files), { maxWalks: 2 })[0]!.guards, EVERY);
});

test("the build's route states: every route's, from its closure's entries; none at all when middleware or a proxy refuses route mode", async () => {
  const { routeStatesFor } = await import("../src/evidence/server/state-guards");
  const routes = [
    { id: "route:/c/timing/dispatch-board", closure: ["file:app/c/timing/dispatch-board/page.tsx", "file:lib/request-counter.ts"], outputs: [], consumers: [], flags: [] },
    { id: "route:/c/timing/fleet-status", closure: ["file:app/c/timing/fleet-status/page.tsx"], outputs: [], consumers: [], flags: ["prerendered" as const] },
  ];
  const tree = sourceTree(BENCH);
  assert.deepEqual(routeStatesFor({ routes, admission: [], closureBudgetExceeded: false, unplaced: [] } as never, tree), [
    { route: "route:/c/timing/dispatch-board", stores: [{ id: "store:process:request-counters", access: "writer" }], guards: [] },
    { route: "route:/c/timing/fleet-status", stores: [{ id: "store:cache", access: "reader" }], guards: [] },
  ]);
  // Every route runs on a refused build: no store is read for it, and nothing is walked.
  let reads = 0;
  const counting = { ...tree, read: (file: string) => (reads++, tree.read(file)) };
  assert.equal(routeStatesFor({ routes, admission: ["proxy"], closureBudgetExceeded: false, unplaced: [] } as never, counting), null);
  assert.equal(reads, 0);
});

test("the job sends each route's state by its id; a refused build's none", async () => {
  const { statesOf } = await import("../src/evidence/job");
  const states = [{ route: "route:/a", stores: [{ id: "store:db", access: "reader" as const }], guards: ["shared_state" as const] }];
  assert.deepEqual([...statesOf({ states })], [["route:/a", { stores: [{ id: "store:db", access: "reader" }], guards: ["shared_state"] }]]);
  assert.equal(statesOf({ states: null }).size, 0);
});

// ---- Review round 2 (review-code-1-fable.md): each probe as a test. ----

test("fable B3: an async IIFE left running, an async callback to forEach, an async map kept and never awaited are background work", () => {
  const bg = (body: string) => has(one({ "app/api/x/route.ts": `import { draftStore } from "@/lib/draft-store";\nexport async function POST() { const d = draftStore(); ${body} return new Response(""); }\n` }, "app/api/x/route.ts"), "background_work");
  assert.equal(bg(`(async () => { await Promise.resolve(); d.text = "late"; })();`), true, "IIFE");
  assert.equal(bg(`void (async () => { await Promise.resolve(); d.text = "late"; })();`), true, "void IIFE");
  assert.equal(bg(`["a", "b"].forEach(async (x) => { await Promise.resolve(); d.text = x; });`), true, "forEach(async)");
  assert.equal(bg(`const ps = ["a", "b"].map(async (x) => { await Promise.resolve(); d.text = x; });`), true, "map(async) kept");
  assert.equal(bg(`["a", "b"].map(async (x) => { await Promise.resolve(); d.text = x; });`), true, "map(async) dropped");
  // Controls: awaited.
  assert.equal(bg(`await (async () => { await Promise.resolve(); d.text = "now"; })();`), false, "awaited IIFE");
  assert.equal(bg(`await Promise.all(["a", "b"].map(async (x) => { await Promise.resolve(); d.text = x; }));`), false, "awaited Promise.all(map(async))");
  assert.equal(bg(`const ps = ["a", "b"].map(async (x) => { await Promise.resolve(); d.text = x; }); await Promise.all(ps);`), false, "kept, then awaited");
});

test("fable #1: unstable_after is after", () => {
  const files = { "app/api/x/route.ts": `import { unstable_after } from "next/server";\nimport { draftStore } from "@/lib/draft-store";\nexport async function POST() { const d = draftStore(); unstable_after(() => { d.text = "later"; }); return new Response(""); }\n` };
  assert.equal(has(one(files, "app/api/x/route.ts"), "background_work"), true);
});

test("fable #12: a walk that fails (a stack too deep) makes that route every store with every guard; the others stand", () => {
  const tree = sourceTree(BENCH);
  const failing = { ...tree, read: (file: string) => { if (file === "lib/request-counter.ts") throw new RangeError("Maximum call stack size exceeded"); return tree.read(file); } };
  const out = Object.fromEntries(routeStates([route("/d", "app/c/timing/dispatch-board/page.tsx"), route("/f", "app/c/timing/fleet-status/page.tsx")], failing).map((r) => [r.route, r]));
  assert.deepEqual(out["/d"]!.stores, [{ id: "store:*", access: "writer" }]);
  assert.deepEqual(out["/d"]!.guards, EVERY);
  assert.deepEqual(out["/f"]!.stores, []);
});

// BUILD-PLAN §10 (membership vs value, sol Q-GUARD): a late first-use registration whose seed is
// proven fresh, whose creators all agree, and whose handle is only read, is a membership write
// and a value read (`registers`), not a late take.
const lateRoute = (body: string, imports = `import { getOverride, getTimeline, overrideStore, setOverride } from "@/lib/variant-state";\nimport { draftStore, setDraft } from "@/lib/draft-store";\n`) => ({
  "app/api/m/route.ts": `${imports}export async function POST(req: Request) {\n  const body = await req.json();\n  ${body}\n}\n`,
});
const lateOf = (files: Record<string, string>) => one(files, "app/api/m/route.ts")!.includes("late_store_take");

test("membership: the resolveVariant pages, a fresh registration read after an await, no longer trip late_store_take", () => {
  const page = `import { resolveVariant } from "@/lib/variant";\nexport default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {\n  const sp = await searchParams;\n  const v = await resolveVariant(sp, ["a", "b"]);\n  return <p>{v}</p>;\n}\n`;
  assert.deepEqual(one({ "app/c/forms/signup/page.tsx": page }, "app/c/forms/signup/page.tsx"), NONE);
  assert.equal(lateOf(lateRoute(`return Response.json({ v: getOverride() });`)), false);
});

test("membership: draftStore() below the await still trips: the late handle is written", () => {
  assert.equal(lateOf(lateRoute(`setDraft(draftStore(), String(body));\n  return Response.json({});`)), true);
  assert.equal(lateOf(lateRoute(`const s = overrideStore();\n  setOverride(s, "x");\n  return Response.json({});`)), true);
});

test("membership: a late handle written or handed to code Peeps can't read trips; one only serialised doesn't", () => {
  assert.equal(lateOf(lateRoute(`getTimeline().push({ at: "now", variant: "x" });\n  return Response.json({});`)), true);
  assert.equal(lateOf(lateRoute(`opaque(getTimeline());\n  return Response.json({});`, `import { getTimeline } from "@/lib/variant-state";\nimport { opaque } from "some-package";\n`)), true);
  assert.equal(lateOf(lateRoute(`return Response.json({ t: getTimeline() });`)), false);
});

test("membership: an unproven seed trips: a call or a new in the initializer", () => {
  const reg = `import { processState } from "@/lib/process-state";\n`;
  assert.equal(lateOf(lateRoute(`return Response.json({ a: processState("clock", () => ({ at: Date.now() })).at });`, reg)), true);
  assert.equal(lateOf(lateRoute(`return Response.json({ a: processState("seen", () => ({ m: new Map() })).m.size });`, reg)), true);
  assert.equal(lateOf(lateRoute(`return Response.json({ a: processState("fresh", () => ({ n: 0, tags: [] })).n });`, reg)), false);
});

test("membership: creators that disagree on the seed trip: either may register first", () => {
  const files = {
    ...lateRoute(`return Response.json({ a: processState("pair", () => ({ n: 0 })).n });`, `import { processState } from "@/lib/process-state";\n`),
    "lib/other.ts": `import { processState } from "./process-state";\nexport function other() { return processState("pair", () => ({ n: 1 })); }\n`,
  };
  assert.equal(lateOf(files), true);
});

test("membership: a callback that registers and only reads passes; one that writes trips", () => {
  assert.equal(lateOf(lateRoute(`return Promise.resolve().then(() => Response.json({ v: getOverride() }));`)), false);
  assert.equal(lateOf(lateRoute(`return Promise.resolve().then(() => { setDraft(draftStore(), "x"); return Response.json({}); });`)), true);
});

test("membership: a registration read after the await is `registers` on the store, and a test reads it without writing it", async () => {
  const { storeReach, testEffects } = await import("../src/evidence/server/store-reach");
  const files = { ...BENCH, ...lateRoute(`return Response.json({ v: getOverride() });`) };
  const reached = storeReach([route("/m", "app/api/m/route.ts")], sourceTree(files));
  assert.deepEqual(reached[0]!.stores, [{ id: "store:process:variant-override", access: "registers" }]);
  assert.deepEqual(testEffects(reached, ["/m"]), { writes: [], reads: ["store:process:variant-override"] });
});

// Fable 11: a short why per `store:*` and per tripped guard, for the logs (never uploaded), so a
// proof run can tell a real block from a classifier gap.
test("why: each tripped guard and a store:* name the code that made them; a clean route has none", () => {
  const whyOf = (files: Record<string, string>, file = "app/api/x/route.ts") => routeStates([route("/x", file)], sourceTree({ ...BENCH, ...files }))[0]!.why;
  const shared = whyOf({ "app/api/x/route.ts": `let hits = 0;\nexport function GET() { hits++; return new Response(""); }\n` });
  assert.match(shared?.shared_state ?? "", /^app\/api\/x\/route\.ts:2 .*hits/);
  const moved = BENCH["app/c/cleanup/shared-draft/save/route.ts"]!.replace("  const draft = draftStore();\n", "").replace("  setDraft(draft, body.text);", "  setDraft(draftStore(), body.text);");
  assert.match(whyOf({ "app/c/cleanup/shared-draft/save/route.ts": moved }, "app/c/cleanup/shared-draft/save/route.ts")?.late_store_take ?? "", /route\.ts:\d+ .*draftStore/);
  const timer = whyOf({ "app/api/x/route.ts": `export function GET() { setInterval(() => {}, 1000); return new Response(""); }\n` });
  assert.match(timer?.background_work ?? "", /setInterval/);
  const unresolved = whyOf({ "app/api/x/route.ts": `import { gone } from "@/lib/gone";\nexport function GET() { return new Response(gone()); }\n` });
  assert.match(unresolved?.["store:*"] ?? "", /@\/lib\/gone/);
  assert.equal(routeStates([route("/f", "app/c/timing/fleet-status/page.tsx")], sourceTree(BENCH))[0]!.why, undefined);
});

test("membership: a route whose fresh registration may come after an await says so (not uploaded), for A11's drained bit", () => {
  const page = `import { resolveVariant } from "@/lib/variant";\nexport default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {\n  const sp = await searchParams;\n  return <p>{await resolveVariant(sp, ["a"])}</p>;\n}\n`;
  const out = routeStates(
    [route("/v", "app/c/forms/signup/page.tsx"), route("/s", "app/c/cleanup/shared-draft/save/route.ts")],
    sourceTree({ ...BENCH, "app/c/forms/signup/page.tsx": page }),
  );
  assert.equal(out[0]!.lateRegistration, true);
  assert.equal(out[1]!.lateRegistration, undefined, "the save route takes its store before its await");
});

// Review of A9/A10 (review-state-sol.md 1-2, review-state-opus.md A9-1, A9-2, A10-1): what isn't proven keeps the guard.
test("membership: only an initialize-if-absent accessor registers; one that replaces its slot is a writer, never fresh", () => {
  const registry = `const slots = globalThis as unknown as Record<symbol, unknown>;\nexport function keep<T>(name: string, create: () => T): T {\n  return (slots[Symbol.for(name)] ??= create()) as T;\n}\nexport function replace<T>(name: string, create: () => T): T {\n  slots[Symbol.for(name)] = create();\n  return slots[Symbol.for(name)] as T;\n}\n`;
  const reg = `import { keep, replace } from "@/lib/reg";\n`;
  assert.equal(lateOf({ "lib/reg.ts": registry, ...lateRoute(`return Response.json({ n: keep("jobs", () => ({ n: 0 })).n });`, reg) }), false, "??=");
  assert.equal(lateOf({ "lib/reg.ts": registry, ...lateRoute(`return Response.json({ n: replace("jobs", () => ({ n: 0 })).n });`, reg) }), true, "replaces");
});

test("membership: every creator of the key counts, through a barrel, a run-time load or another acquire function", () => {
  const reads = lateRoute(`return Response.json({ a: processState("pair", () => ({ n: 0 })).n });`, `import { processState } from "@/lib/process-state";\n`);
  const other = (text: string) => ({ ...reads, "lib/other.ts": text });
  const viaBarrel = `import { processState } from "./state";\nexport function other() { return processState("pair", () => ({ n: 1 })); }\n`;
  assert.equal(lateOf({ ...other(viaBarrel), "lib/state.ts": `import { processState } from "./process-state";\nexport { processState };\n` }), true, "a local re-export");
  assert.equal(lateOf({ ...other(viaBarrel), "lib/state.ts": `export * from "./process-state";\n` }), true, "export *");
  assert.equal(lateOf({ ...other(`import { keep } from "./state";\nexport function other() { return keep("pair", () => ({ n: 1 })); }\n`), "lib/state.ts": `import { processState } from "./process-state";\nexport { processState as keep };\n` }), true, "renamed");
  assert.equal(lateOf(other(`export async function other() { return (await import("./process-state")).processState("pair", () => ({ n: 1 })); }\n`)), true, "import()");
  assert.equal(lateOf(other(`export function other() { return require("./process-state").processState("pair", () => ({ n: 1 })); }\n`)), true, "require()");
  const second = `${BENCH["lib/process-state.ts"]}\nexport function keep<T>(name: string, create: () => T): T {\n  return (slots[Symbol.for(PREFIX + name)] ??= create()) as T;\n}\n`;
  assert.equal(lateOf({ ...other(`import { keep } from "./process-state";\nexport function other() { return keep("pair", () => ({ n: 1 })); }\n`), "lib/process-state.ts": second }), true, "a second acquire function");
  // Controls: the same creators with the same seed agree, so each is read, not refused.
  assert.equal(lateOf({ ...other(viaBarrel.replace("n: 1", "n: 0")), "lib/state.ts": `export * from "./process-state";\n` }), false, "agreeing, export *");
  assert.equal(lateOf({ ...other(viaBarrel.replace("n: 1", "n: 0")), "lib/state.ts": `import { processState } from "./process-state";\nexport { processState };\n` }), false, "agreeing, a local re-export");
  assert.equal(lateOf({ ...other(`import { keep } from "./state";\nexport function other() { return keep("pair", () => ({ n: 0 })); }\n`), "lib/state.ts": `import { processState } from "./process-state";\nexport { processState as keep };\n` }), false, "agreeing, renamed");
  assert.equal(lateOf({ ...other(`import { keep } from "./process-state";\nexport function other() { return keep("pair", () => ({ n: 0 })); }\n`), "lib/process-state.ts": second }), false, "agreeing, a second acquire function");
});

test("membership: seeds and keys read only module consts that nothing shadows", () => {
  const reg = (decl: string) => `import { processState } from "@/lib/process-state";\n${decl}\n`;
  assert.equal(lateOf(lateRoute(`return Response.json({ l: processState("lab", () => ({ l: LABEL })).l });`, reg(`let LABEL = "a";`))), true, "a let in the seed");
  assert.equal(lateOf(lateRoute(`return Response.json({ n: processState(KEY, () => ({ n: 0 })).n });`, reg(`let KEY = "k";`))), true, "a let key");
  assert.equal(lateOf(lateRoute(`const mode = String(body);\n  return Response.json({ m: processState("modes", () => ({ m: mode })).m });`, reg(`const mode = "x";`))), true, "a request-local shadow in the seed");
  assert.equal(lateOf(lateRoute(`return Response.json({ m: processState("modes", (mode?: string) => ({ m: mode })).m });`, reg(`const mode = "x";`))), true, "the create's parameter");
  assert.equal(lateOf(lateRoute(`const KEY = String(body);\n  return Response.json({ n: processState(KEY, () => ({ n: 0 })).n });`, reg(`const KEY = "k";`))), true, "a request-local shadow as the key");
  // Control: an unshadowed module const, as the bench's draft store uses.
  assert.equal(lateOf(lateRoute(`return Response.json({ l: processState(KEY, () => ({ l: LABEL })).l });`, reg(`const KEY = "lab";\nconst LABEL = "a";`))), false, "consts");
});

test("shared_state: a nested write to another module's literal is shared state, unless the literal is immutable", () => {
  const route = (config: string, use: string) => has(one({ "lib/config.ts": config, "app/api/x/route.ts": `import { CFG } from "@/lib/config";\nexport function POST(x: number) { ${use}; return new Response(""); }\n` }, "app/api/x/route.ts"), "shared_state");
  const literal = `export const CFG = { items: [1, 2], nested: { max: 3 } };\n`;
  const frozen = `export const CFG = { items: [1, 2], nested: { max: 3 } } as const;\n`;
  for (const use of [`CFG.nested.max = 1`, `const { items } = CFG; items.push(x)`, `CFG.items.push(x)`]) assert.equal(route(literal, use), true, use);
  for (const use of [`CFG.nested.max = 1`, `const { items } = CFG; items.push(x)`]) assert.equal(route(frozen, use), false, `${use} as const`);
  // Reads stay harmless, and so does a primitive it holds, handed anywhere: nothing changes it through a reference.
  assert.equal(route(literal, `const n = CFG.nested.max + CFG.items.length`), false, "a read");
  const audited = (config: string, use: string) => has(one({ "lib/config.ts": config, "app/api/x/route.ts": `import { audit } from "some-audit";\nimport { CFG } from "@/lib/config";\nexport function POST() { ${use}; return new Response(""); }\n` }, "app/api/x/route.ts"), "shared_state");
  assert.equal(audited(literal, `audit(CFG.nested.max)`), false, "a primitive handed on");
  assert.equal(audited(literal, `audit({ max: CFG.nested.max })`), false, "a primitive in a fresh literal");
  assert.equal(audited(literal, `audit(CFG.items)`), true, "a container handed on");
  // `Object.freeze` and `Readonly<…>` hold only the top: a container inside still changes.
  for (const config of [`export const CFG = Object.freeze({ items: [1, 2], nested: { max: 3 } });\n`, `export const CFG: Readonly<{ items: number[]; nested: { max: number } }> = { items: [1, 2], nested: { max: 3 } };\n`]) {
    assert.equal(route(config, `const { items } = CFG; items.push(x)`), true, `${config} is shallow`);
  }
});

// Review (sol 8): the caller's deadline is checked inside a route's walk, not only between routes.
test("a deadline that passes inside a route's walk makes that route every store and every guard", () => {
  let checks = 0;
  const out = routeStates([route("/d", "app/c/timing/dispatch-board/page.tsx")], sourceTree(BENCH), { late: () => ++checks > 1 });
  assert.deepEqual(out[0]!.stores, [{ id: "store:*", access: "writer" }]);
  assert.match(out[0]!.why?.["store:*"] ?? "", /deadline/);
});

// Fable B4: only the registry's proven total reset (it drops every slot it iterates) is a reset;
// a direct globalThis write, or a registry function Peeps couldn't read, writes every process
// store too, but drops nothing. Action-only, never uploaded.
test("totalReset: the bench's reset route drops every registry slot; a globalThis write elsewhere is no reset, and keeps the bench's from being total", () => {
  const out = routeStates(
    [route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts"), route("/g", "app/api/g/route.ts")],
    sourceTree({ ...BENCH, "app/api/g/route.ts": `export function POST() { (globalThis as any).sessions = {}; return new Response(""); }\n` }),
  );
  // Process state outside the registry (Fable action-proof review): the bench's reset can't drop it, so it isn't total.
  assert.equal(out[0]!.totalReset, undefined);
  assert.match(out[0]!.notTotal ?? "", /outside the registry/);
  assert.ok(out[1]!.stores.some((s) => s.id === "store:process:*" && s.access === "writer"), JSON.stringify(out[1]));
  assert.equal(out[1]!.totalReset, undefined);
  // Without it, the bench's reset is total.
  assert.equal(routeStates([route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts")], sourceTree(BENCH))[0]!.totalReset, true);
});

// Fable N14: a creator reached through `export * as ns from "./process-state"` is out of sight: no key is proven.
test("membership: a namespace re-export of the registry makes every key unprovable", () => {
  const files = {
    ...lateRoute(`return Response.json({ n: processState("pair", () => ({ n: 0 })).n });`, `import { processState } from "@/lib/process-state";\n`),
    "lib/state.ts": `export * as ps from "./process-state";\n`,
    "lib/other.ts": `import { ps } from "./state";\nexport function other() { return ps.processState("pair", () => ({ n: 1 })); }\n`,
  };
  assert.equal(lateOf(files), true);
});

// S4b review (sol blocker 5): a reset is total only when every path that answers success clears
// every registry prefix the program knows; otherwise it isn't, and the state says why.
const resetState = (files: Record<string, string>) =>
  routeStates([route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts")], sourceTree({ ...BENCH, ...files }))[0]!;
const resetRoute = (body: string) => ({ "app/api/bench/test-reset/route.ts": `import { resetProcessState } from "@/lib/process-state";\n${body}` });

test("a reset that answers 200 whether or not it reset isn't total; a guard that answers an error first is", () => {
  const conditional = resetState(resetRoute(`export async function POST(req: Request) {\n  if (req.headers.get("x-really")) resetProcessState();\n  return Response.json({ ok: true });\n}\n`));
  assert.equal(conditional.totalReset, undefined);
  assert.match(conditional.notTotal ?? "", /condition/);
  const shortCircuit = resetState(resetRoute(`export async function POST(req: Request) {\n  req.headers.get("x-really") && resetProcessState();\n  return Response.json({ ok: true });\n}\n`));
  assert.equal(shortCircuit.totalReset, undefined);
  const earlyOk = resetState(resetRoute(`export async function POST(req: Request) {\n  if (req.headers.get("x-skip")) return Response.json({ ok: true });\n  resetProcessState();\n  return Response.json({ ok: true });\n}\n`));
  assert.equal(earlyOk.totalReset, undefined, "an earlier success answer skips the reset");
  const helper = resetState(resetRoute(`function maybe(req: Request) { if (req.headers.get("x")) resetProcessState(); }\nexport async function POST(req: Request) {\n  maybe(req);\n  return Response.json({ ok: true });\n}\n`));
  assert.equal(helper.totalReset, undefined, "a helper that resets on a condition");
  // The bench's own: an error answer first, then the reset on the only success path.
  const guarded = resetState(resetRoute(`export async function POST(req: Request) {\n  if (!req.headers.get("x-token")) return Response.json({ error: "no" }, { status: 404 });\n  return Response.json({ cleared: resetProcessState() });\n}\n`));
  assert.equal(guarded.totalReset, true);
  assert.equal(resetState({}).totalReset, true, "the bench's reset route");
});

test("a reset that drops only some of the slots it iterates, on a condition other than the registry's own prefix, isn't total", () => {
  const registry = (loop: string) => ({
    "lib/process-state.ts": `const PREFIX = "peeps-bench.";\nconst slots = globalThis as unknown as Record<symbol, unknown>;\nexport function processState<T>(name: string, create: () => T): T { return (slots[Symbol.for(PREFIX + name)] ??= create()) as T; }\nexport function resetProcessState(): string[] {\n  for (const key of Object.getOwnPropertySymbols(slots)) {\n${loop}\n  }\n  return [];\n}\n`,
  });
  assert.equal(resetState(registry(`    if (Math.random() > 0.5) delete slots[key];`)).totalReset, undefined);
  assert.equal(resetState(registry(`    if (String(key).includes("keep")) continue;\n    delete slots[key];`)).totalReset, undefined);
  assert.equal(resetState(registry(`    const name = Symbol.keyFor(key);\n    if (!name?.startsWith(PREFIX)) continue;\n    delete slots[key];`)).totalReset, true, "the registry's own prefix filter");
  assert.equal(resetState(registry(`    delete slots[key];`)).totalReset, true, "every slot");
});

test("a reset that clears one registry prefix while a second prefix's store survives isn't total, and says which prefix survives", () => {
  const other = {
    "lib/other-state.ts": `const slots = globalThis as unknown as Record<symbol, unknown>;\nexport function otherState<T>(name: string, create: () => T): T { return (slots[Symbol.for("other." + name)] ??= create()) as T; }\n`,
    "app/api/other/route.ts": `import { otherState } from "@/lib/other-state";\nexport function POST() { otherState("tally", () => ({ n: 0 })).n++; return new Response(""); }\n`,
  };
  const state = resetState(other);
  assert.equal(state.totalReset, undefined);
  assert.match(state.notTotal ?? "", /other\./);
});

// S4b review (sol blocker 4), the guard side: a registry peek() whose body bumps a module counter trips shared state.
test("a registry peek() that bumps a module-level audit counter trips shared_state; the plain read doesn't", () => {
  const registry = `const PREFIX = "x.";\nconst slots = globalThis as unknown as Record<symbol, unknown>;\nconst audit = { reads: 0 };\nexport function get<T>(name: string, create: () => T): T { return (slots[Symbol.for(PREFIX + name)] ??= create()) as T; }\nexport function peek<T>(name: string): T | undefined { audit.reads++; return slots[Symbol.for(PREFIX + name)] as T | undefined; }\nexport function quiet<T>(name: string): T | undefined { return slots[Symbol.for(PREFIX + name)] as T | undefined; }\n`;
  const flags = (fn: string) => one({ "lib/reg.ts": registry, "app/api/x/route.ts": `import { ${fn} } from "@/lib/reg";\nexport function GET() { return Response.json({ d: ${fn}<{ t: string }>("draft")?.t }); }\n` }, "app/api/x/route.ts");
  assert.ok(flags("peek")!.includes("shared_state"), JSON.stringify(flags("peek")));
  assert.ok(!flags("quiet")!.includes("shared_state"), JSON.stringify(flags("quiet")));
});

// Fable action-proof review: the reset proof is an allowlist. One narrow shape is total; every
// probe below is a program that walked through the earlier checks, and is now not total with a reason.
const probeRegistry = (resetBody: string, extra = "") => ({
  "lib/process-state.ts": `const PREFIX = "peeps-bench.";\nconst slots = globalThis as unknown as Record<symbol, unknown>;\n${extra}\nexport function processState<T>(name: string, create: () => T): T { return (slots[Symbol.for(PREFIX + name)] ??= create()) as T; }\nexport function resetProcessState(): string[] {\n${resetBody}\n  return [];\n}\n`,
});
const notTotal = (label: string, files: Record<string, string>, extra: Array<[string, string]> = []) => {
  const state = routeStates([route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts"), ...extra.map(([r, f]) => route(r, f))], sourceTree({ ...BENCH, ...files }))[0]!;
  assert.equal(state.totalReset, undefined, label);
  assert.ok(state.notTotal && state.notTotal.length > 0, `${label}: a reason`);
  return state.notTotal!;
};

test("allowlist, the reset function: a loop under a condition, a try, an outer loop or a nested function, a second loop that deletes named keys, or a string-key iteration over a Symbol registry isn't total", () => {
  notTotal("env guard around the loop", probeRegistry(`  if (process.env.NODE_ENV !== "production") {\n    for (const key of Object.getOwnPropertySymbols(slots)) delete slots[key];\n  }`));
  notTotal("early return before the loop", probeRegistry(`  if ((globalThis as any).__skip) return [];\n  for (const key of Object.getOwnPropertySymbols(slots)) delete slots[key];`));
  notTotal("try around the loop", probeRegistry(`  try {\n    for (const key of Object.getOwnPropertySymbols(slots)) delete slots[key];\n  } catch {}`));
  notTotal("outer loop", probeRegistry(`  for (const _ of (globalThis as any).rounds ?? []) {\n    for (const key of Object.getOwnPropertySymbols(slots)) delete slots[key];\n  }`));
  notTotal("nested arrow called on a condition", probeRegistry(`  const go = () => { for (const key of Object.getOwnPropertySymbols(slots)) delete slots[key]; };\n  if ((globalThis as any).really) go();`));
  notTotal("second loop deletes named keys", probeRegistry(`  for (const key of Object.getOwnPropertySymbols(slots)) { void key; }\n  for (const key of ["draft"].map((n) => Symbol.for(PREFIX + n))) delete slots[key];`));
  notTotal("Object.keys over a Symbol registry", probeRegistry(`  for (const key of Object.keys(slots)) delete slots[key];`));
  notTotal("getOwnPropertyNames over a Symbol registry", probeRegistry(`  for (const key of Object.getOwnPropertyNames(slots)) delete slots[key];`));
  notTotal("the reset does more beside the drop", probeRegistry(`  for (const key of Object.getOwnPropertySymbols(slots)) delete slots[key];\n  (globalThis as any).__resets = 1;`));
  // Reflect.ownKeys sees Symbol keys: total, as the bench's own shape is.
  const reflect = routeStates([route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts")], sourceTree({ ...BENCH, ...probeRegistry(`  for (const key of Reflect.ownKeys(slots)) delete slots[key];`) }))[0]!;
  assert.equal(reflect.totalReset, true, reflect.notTotal);
});

test("allowlist, the call site: a reset in a closure, a callback, behind a condition, after a success answer, or an early answer whose body (not its init) says 404 isn't total", () => {
  const at = (body: string) => ({ "app/api/bench/test-reset/route.ts": `import { resetProcessState } from "@/lib/process-state";\n${body}` });
  notTotal("arrow never called", at(`export async function POST(req: Request) {\n  const fn = () => resetProcessState();\n  void fn;\n  return Response.json({ ok: true });\n}\n`));
  notTotal("function declaration never called", at(`export async function POST(req: Request) {\n  function wipe() { resetProcessState(); }\n  return Response.json({ ok: true });\n}\n`));
  notTotal("closure called on a condition", at(`export async function POST(req: Request) {\n  const fn = () => resetProcessState();\n  if (req.headers.get("x")) fn();\n  return Response.json({ ok: true });\n}\n`));
  notTotal("forEach callback", at(`export async function POST(req: Request) {\n  [req].filter(() => req.headers.get("x")).forEach(() => resetProcessState());\n  return Response.json({ ok: true });\n}\n`));
  notTotal("then callback", at(`export async function POST(req: Request) {\n  await Promise.resolve().then(() => resetProcessState());\n  return Response.json({ ok: true });\n}\n`));
  notTotal("optional callback", at(`export async function POST(req: Request) {\n  const fn = req.headers.get("x") ? () => resetProcessState() : undefined;\n  fn?.();\n  return Response.json({ ok: true });\n}\n`));
  notTotal("setTimeout callback", at(`export async function POST(req: Request) {\n  setTimeout(() => resetProcessState(), 0);\n  return Response.json({ ok: true });\n}\n`));
  notTotal("early 200 whose body says 404", at(`export async function POST(req: Request) {\n  if (req.headers.get("x-skip")) return Response.json({ cleared: false, status: 404 });\n  return Response.json({ cleared: resetProcessState() });\n}\n`));
  notTotal("reset in finally", at(`export async function POST(req: Request) {\n  try { await Promise.resolve(req); } finally { resetProcessState(); }\n  return Response.json({ ok: true });\n}\n`));
  // The bench's own: an error answer first (status in the init), then the reset in the success answer; and awaited as a statement.
  const ok = (body: string) => routeStates([route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts")], sourceTree({ ...BENCH, ...at(body) }))[0]!;
  assert.equal(ok(`export async function POST(req: Request) {\n  if (!req.headers.get("x-token")) return Response.json({ error: "no" }, { status: 404 });\n  return Response.json({ cleared: resetProcessState() });\n}\n`).totalReset, true);
  assert.equal(ok(`export async function POST() {\n  await resetProcessState();\n  return new Response("");\n}\n`).totalReset, true);
});

test("allowlist, the program: an unreadable fill key (a literal, a template, an imported prefix) or process state outside a detected registry isn't total", () => {
  const route2: Array<[string, string]> = [["/o", "app/api/o/route.ts"]];
  const why = notTotal("literal-keyed fill in a second registry", {
    "lib/other.ts": `const slots = globalThis as unknown as Record<symbol, unknown>;\nexport function bump(): number { const k = Symbol.for("other.tally"); slots[k] = ((slots[k] as number) ?? 0) + 1; return slots[k] as number; }\n`,
    "app/api/o/route.ts": `import { bump } from "@/lib/other";\nexport function POST() { return Response.json({ n: bump() }); }\n`,
  }, route2);
  assert.match(why, /key/);
  notTotal("template key", { "lib/process-state.ts": BENCH["lib/process-state.ts"]!.replace("Symbol.for(PREFIX + name)", "Symbol.for(`${PREFIX}${name}`)") });
  notTotal("route writes globalThis.sessions", { "app/api/g/route.ts": `export function POST() { (globalThis as any).sessions = {}; return new Response(""); }\n` }, [["/g", "app/api/g/route.ts"]]);
  notTotal("second registry on globalThis.__app ??= {}", { "lib/other.ts": `const slots = ((globalThis as any).__app ??= {}) as Record<string, unknown>;\nexport function other<T>(name: string, create: () => T): T { return (slots[name] ??= create()) as T; }\n` });
  notTotal("second registry via the global alias", { "lib/other.ts": `const slots = global as unknown as Record<symbol, unknown>;\nexport function other<T>(name: string, create: () => T): T { return (slots[Symbol.for("other." + name)] ??= create()) as T; }\n` });
  notTotal("second registry, a second prefix", { "lib/other-state.ts": `const slots = globalThis as unknown as Record<symbol, unknown>;\nexport function otherState<T>(name: string, create: () => T): T { return (slots[Symbol.for("other." + name)] ??= create()) as T; }\n` });
});

// Fable final review B3: four shapes the allowlist admitted that drop nothing, or not all.
test("allowlist, B3: the key's name must fit its keys (String over Symbols names none, Symbol.keyFor over strings throws), a parameter can't shadow the prefix constant, and an optional chain anywhere on the call path may skip the reset", () => {
  const at = (body: string) => ({ "app/api/bench/test-reset/route.ts": `import { resetProcessState } from "@/lib/process-state";\n${body}` });
  const total = (files: Record<string, string>) => {
    const state = routeStates([route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts")], sourceTree({ ...BENCH, ...files }))[0]!;
    assert.equal(state.totalReset, true, state.notTotal);
  };
  // 1. `String(sym)` is "Symbol(peeps-bench.x)": no key starts with the prefix, so none is dropped.
  assert.match(notTotal("String(key) over Symbol keys", probeRegistry(`  for (const key of Object.getOwnPropertySymbols(slots)) {\n    const name = String(key);\n    if (!name.startsWith(PREFIX)) continue;\n    delete slots[key];\n  }`)), /name/);
  assert.match(notTotal("String(key) over Reflect.ownKeys", probeRegistry(`  for (const key of Reflect.ownKeys(slots)) {\n    const name = String(key);\n    if (!name.startsWith(PREFIX)) continue;\n    delete slots[key];\n  }`)), /name/);
  // `Symbol.keyFor` of a string throws: the route 500s with every slot in place.
  const strings = (name: string) => ({ "lib/process-state.ts": `const PREFIX = "peeps-bench.";\nconst slots = globalThis as unknown as Record<string, unknown>;\nexport function processState<T>(name: string, create: () => T): T { return (slots[PREFIX + name] ??= create()) as T; }\nexport function resetProcessState(): string[] {\n  for (const key of Object.keys(slots)) {\n    const name = ${name};\n    if (!name?.startsWith(PREFIX)) continue;\n    delete slots[key];\n  }\n  return [];\n}\n` });
  assert.match(notTotal("Symbol.keyFor over string keys", strings("Symbol.keyFor(key as never)")), /name/);
  notTotal("key.description over string keys", strings("(key as any).description"));
  total(strings("String(key)"));
  total(probeRegistry(`  for (const key of Object.getOwnPropertySymbols(slots)) {\n    const name = key.description;\n    if (!name?.startsWith(PREFIX)) continue;\n    delete slots[key];\n  }`));
  // 2. A parameter named like the module's constant shadows it: the proof read "peeps-bench.", the call cleared one sub-prefix.
  const shadow = { "lib/process-state.ts": `const PREFIX = "peeps-bench.";\nconst slots = globalThis as unknown as Record<symbol, unknown>;\nexport function processState<T>(name: string, create: () => T): T { return (slots[Symbol.for(PREFIX + name)] ??= create()) as T; }\nexport function resetProcessState(PREFIX: string): string[] {\n  for (const key of Object.getOwnPropertySymbols(slots)) {\n    const name = Symbol.keyFor(key);\n    if (!name?.startsWith(PREFIX)) continue;\n    delete slots[key];\n  }\n  return [];\n}\n` };
  assert.match(notTotal("a parameter shadows PREFIX", { ...shadow, ...at(`export async function POST() { return Response.json({ cleared: resetProcessState("peeps-bench.counters.") }); }\n`) }), /PREFIX/);
  notTotal("a parameter shadows PREFIX, called with the whole prefix", { ...shadow, ...at(`export async function POST() { return Response.json({ cleared: resetProcessState("peeps-bench.") }); }\n`) });
  notTotal("the key's name shadows PREFIX", probeRegistry(`  for (const key of Object.getOwnPropertySymbols(slots)) {\n    const PREFIX = Symbol.keyFor(key);\n    if (!PREFIX?.startsWith(PREFIX)) continue;\n    delete slots[key];\n  }`));
  // 3. An optional chain on the call path: when the receiver is nullish the whole chain short-circuits and the reset never runs.
  const log = { "lib/log.ts": `export const logger: { info(v: unknown): void; child: { info(v: unknown): void } } | undefined = undefined;\n` };
  for (const call of ["logger?.info(resetProcessState())", "logger?.child.info(resetProcessState())", "(logger?.info)(resetProcessState())", "logger?.child?.info(resetProcessState())"]) {
    assert.match(notTotal(call, { ...log, ...at(`import { logger } from "@/lib/log";\nexport async function POST() {\n  ${call};\n  return Response.json({ ok: true });\n}\n`) }), /condition/);
    notTotal(`const r = await ${call}`, { ...log, ...at(`import { logger } from "@/lib/log";\nexport async function POST() {\n  const r = await ${call};\n  return Response.json({ r });\n}\n`) });
  }
  total({ ...log, ...at(`import { logger } from "@/lib/log";\nexport async function POST() {\n  logger!.info(resetProcessState());\n  return Response.json({ ok: true });\n}\n`) });
});

// Fable re-check B5: the B3 family's two open shapes.
test("allowlist, B5: a Symbol-key loop over string-keyed fills visits none, and a destructured parameter that binds the prefix name shadows it", () => {
  // 1. `Object.getOwnPropertySymbols` (or `Symbol.keyFor`) over a registry filled as `slots[PREFIX + name]`: the reset visits no slot, answers 200.
  const strings = (loop: string) => ({ "lib/process-state.ts": `const PREFIX = "peeps-bench.";\nconst slots = globalThis as unknown as Record<PropertyKey, unknown>;\nexport function processState<T>(name: string, create: () => T): T { return (slots[PREFIX + name] ??= create()) as T; }\nexport function resetProcessState(): string[] {\n${loop}\n  return [];\n}\n` });
  assert.match(notTotal("getOwnPropertySymbols over string fills", strings(`  for (const key of Object.getOwnPropertySymbols(slots)) {\n    const name = Symbol.keyFor(key);\n    if (!name?.startsWith(PREFIX)) continue;\n    delete slots[key];\n  }`)), /Symbol/);
  notTotal("getOwnPropertySymbols over string fills, no filter", strings(`  for (const key of Object.getOwnPropertySymbols(slots)) delete slots[key];`));
  // Reflect.ownKeys sees both kinds of key: total over string fills, as over Symbol fills.
  const reflect = routeStates([route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts")], sourceTree({ ...BENCH, ...strings(`  for (const key of Reflect.ownKeys(slots)) {\n    const name = String(key);\n    if (!name.startsWith(PREFIX)) continue;\n    delete slots[key];\n  }`) }))[0]!;
  assert.equal(reflect.totalReset, true, reflect.notTotal);
  // 2. A parameter that binds `PREFIX` by destructuring (`{ PREFIX }`, `[PREFIX]`, with a default) shadows the module's constant.
  const shadow = (params: string) => ({ "lib/process-state.ts": `const PREFIX = "peeps-bench.";\nconst slots = globalThis as unknown as Record<symbol, unknown>;\nexport function processState<T>(name: string, create: () => T): T { return (slots[Symbol.for(PREFIX + name)] ??= create()) as T; }\nexport function resetProcessState(${params}): string[] {\n  for (const key of Object.getOwnPropertySymbols(slots)) {\n    const name = Symbol.keyFor(key);\n    if (!name?.startsWith(PREFIX)) continue;\n    delete slots[key];\n  }\n  return [];\n}\n` });
  const at = (body: string) => ({ "app/api/bench/test-reset/route.ts": `import { resetProcessState } from "@/lib/process-state";\n${body}` });
  assert.match(notTotal("{ PREFIX }", { ...shadow("{ PREFIX }: { PREFIX: string }"), ...at(`export async function POST() { return Response.json({ cleared: resetProcessState({ PREFIX: "peeps-bench.counters." }) }); }\n`) }), /PREFIX/);
  notTotal("{ PREFIX = \"x\" }", { ...shadow(`{ PREFIX = "peeps-bench.counters." }: { PREFIX?: string } = {}`), ...at(`export async function POST() { return Response.json({ cleared: resetProcessState() }); }\n`) });
  notTotal("[PREFIX]", { ...shadow("[PREFIX]: [string]"), ...at(`export async function POST() { return Response.json({ cleared: resetProcessState(["peeps-bench.counters."]) }); }\n`) });
  notTotal("{ scope: PREFIX }", { ...shadow("{ scope: PREFIX }: { scope: string }"), ...at(`export async function POST() { return Response.json({ cleared: resetProcessState({ scope: "peeps-bench.counters." }) }); }\n`) });
  notTotal("PREFIX = default", { ...shadow(`PREFIX = "peeps-bench.counters."`), ...at(`export async function POST() { return Response.json({ cleared: resetProcessState() }); }\n`) });
  // A parameter that binds another name leaves the constant alone.
  const other = routeStates([route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts")], sourceTree({ ...BENCH, ...shadow("{ dryRun }: { dryRun?: boolean } = {}"), ...at(`export async function POST() { return Response.json({ cleared: resetProcessState({}) }); }\n`) }))[0]!;
  assert.equal(other.totalReset, true, other.notTotal);
});

// Fable final review (non-blocking 6): a listed file the tree can't read proves nothing about process state.
test("a listed file the program can't read keeps the reset from being total, and the reason names it", () => {
  const tree = sourceTree(BENCH);
  const state = routeStates([route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts")], { ...tree, files: () => [...tree.files!(), "lib/ghost.ts"] })[0]!;
  assert.equal(state.totalReset, undefined);
  assert.match(state.notTotal ?? "", /lib\/ghost\.ts can't be read/);
});

test("a registry get() or reset() that bumps a module counter trips shared_state; the plain accessor doesn't", () => {
  const reg = (getBody: string) => ({ "lib/reg.ts": `const PREFIX = "x.";\nconst slots = globalThis as unknown as Record<symbol, unknown>;\nconst audit = { n: 0 };\nexport function get<T>(name: string, create: () => T): T { ${getBody} return (slots[Symbol.for(PREFIX + name)] ??= create()) as T; }\n`, "app/api/x/route.ts": `import { get } from "@/lib/reg";\nexport function GET() { return Response.json({ d: get("draft", () => ({ t: "" })).t }); }\n` });
  assert.ok(one(reg("audit.n++;"), "app/api/x/route.ts")!.includes("shared_state"));
  assert.ok(!one(reg(""), "app/api/x/route.ts")!.includes("shared_state"));
});

// S4b review (Fable precision, item 3): a module container trips shared_state only when something can change it.
test("a module-level Set or Map of primitives that nothing mutates, hands out or exports is a lookup table, not shared state; any of those makes it shared", () => {
  const flags = (lib: string) => one({ "lib/table.ts": lib, "app/api/x/route.ts": `import { allowed } from "@/lib/table";\nexport function GET(req: Request) { return Response.json({ ok: allowed(req.url) }); }\n` }, "app/api/x/route.ts")!;
  const table = (decl: string, use = "") => `${decl}\nexport function allowed(x: string) { ${use} return ALLOWED.has(x); }\n`;
  assert.deepEqual(flags(table(`const ALLOWED = new Set(["a", "b"]);`)), []);
  assert.deepEqual(flags(table(`const ALLOWED = new Map([["a", 1], ["b", 2]]);`)), []);
  assert.deepEqual(flags(table(`const KEYS = ["a", "b"] as const;\nconst ALLOWED = new Set<string>(KEYS);`)), []);
  for (const [label, lib] of [
    ["added to", table(`const ALLOWED = new Set(["a"]);`, `ALLOWED.add(x);`)],
    ["cleared", table(`const ALLOWED = new Set(["a"]);`, `if (x === "") ALLOWED.clear();`)],
    ["a Map set", table(`const ALLOWED = new Map([["a", 1]]);`, `ALLOWED.set(x, 2);`)],
    ["handed to an unknown function", table(`const ALLOWED = new Set(["a"]);`, `register(ALLOWED);`) + `declare function register(s: Set<string>): void;\n`],
    ["returned", `const ALLOWED = new Set(["a"]);\nexport function allowed(x: string) { return ALLOWED.has(x); }\nexport function all() { return ALLOWED; }\n`],
    ["exported", `export const ALLOWED = new Set(["a"]);\nexport function allowed(x: string) { return ALLOWED.has(x); }\n`],
    ["empty, filled at run time", table(`const ALLOWED = new Set<string>();`, `ALLOWED.add(x);`)],
    ["holding objects", table(`const ALLOWED = new Map([["a", { n: 1 }]]);`)],
    ["a let a function assigns", table(`let ALLOWED = new Set(["a"]);`, `if (x === "") ALLOWED = new Set();`)],
  ] as const) assert.ok(flags(lib).includes("shared_state"), label);
});

// Orchestrator ruling (a): outsideState reads only expression-position globalThis/global, not names or types.
test("a property named global, a local named global, or globalThis in a type is no process state: the bench's reset stays total", () => {
  const files = {
    "lib/misc.ts": `const o = { global: true };\nexport const g = o.global;\nexport function f(x: unknown) { const global = new RegExp("a", "g"); return [global, x as globalThis.Required<{ a?: 1 }>]; }\ntype E = globalThis.PointerEvent;\nexport type { E };\nexport interface F { global: string[] }\n`,
    "app/api/m/route.ts": `import { g, f } from "@/lib/misc";\nexport function GET() { return Response.json({ g, f: f(1) }); }\n`,
  };
  const state = routeStates([route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts")], sourceTree({ ...BENCH, ...files }))[0]!;
  assert.equal(state.totalReset, true, state.notTotal);
  // Node's global written, or bound, still is.
  notTotal("global written", { "lib/misc.ts": `export function f() { (global as any).thing = 1; }\n` });
  notTotal("global bound", { "lib/misc.ts": `export const g = global;\n` });
});

// Orchestrator ruling (b): a client cache on globalThis (one connection from a known client) isn't test state.
test("a globalThis client cache (Peeps' globalForDb shape) keeps the reset total; an emitter, a second write, a delete or an unknown value doesn't", () => {
  const db = (body: string) => ({ "server/db.ts": `import { drizzle } from "drizzle-orm/postgres-js";\nimport postgres from "postgres";\nconst globalForDb = globalThis as unknown as { conn: postgres.Sql | undefined };\n${body}\nexport const db = drizzle(conn);\n` });
  const shape = `const conn = globalForDb.conn ?? postgres(process.env.DATABASE_URL!, { max: 1 });\nif (process.env.NODE_ENV !== "production") globalForDb.conn = conn;`;
  const total = (files: Record<string, string>) => routeStates([route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts")], sourceTree({ ...BENCH, ...files }))[0]!;
  assert.equal(total(db(shape)).totalReset, true, total(db(shape)).notTotal);
  assert.equal(total({ "server/prisma.ts": `import { PrismaClient } from "@prisma/client";\nconst g = globalThis as unknown as { prisma?: PrismaClient };\nexport const prisma = (g.prisma ??= new PrismaClient());\n` }).totalReset, true);
  notTotal("an emitter", { "lib/emitter.ts": `import { EventEmitter } from "node:events";\nclass Bus extends EventEmitter {}\nconst g = globalThis as unknown as { bus: Bus | undefined };\nexport const bus = g.bus ?? new Bus();\ng.bus = bus;\n` });
  notTotal("written twice", db(`${shape}\nexport function reconnect() { globalForDb.conn = postgres(process.env.OTHER!); }`));
  notTotal("deleted", db(`${shape}\nexport function close() { delete globalForDb.conn; }`));
  notTotal("an unknown value", { "lib/cache.ts": `const g = globalThis as unknown as { cache: Map<string, string> | undefined };\nexport const cache = g.cache ?? new Map<string, string>();\ng.cache = cache;\n` });
  notTotal("mutated through the cache", db(`${shape}\nexport function bump() { (globalForDb as any).conn.count = 1; }`));
});

// Orchestrator ruling 4: what runs only at module initialization doesn't make a binding shared.
test("module initialization: a displayName set at the top level, a let reassigned only there, and a value handed to a package by a function the module calls at load don't trip shared_state; the same in a function called later does", () => {
  const flags = (lib: string, expr = "x") => one({ "lib/m.ts": lib, "app/api/x/route.ts": `import { x } from "@/lib/m";\nexport function GET() { return Response.json({ v: String(${expr}) }); }\n` }, "app/api/x/route.ts")!;
  assert.ok(!flags(`const Table = (p: unknown) => p;\nTable.displayName = "Table";\nexport const x = Table;\n`).includes("shared_state"));
  assert.ok(!flags(`let mode = "a";\nif (process.env.X) mode = "b";\nexport const x = mode;\n`).includes("shared_state"));
  assert.ok(!flags(`import pino from "pino";\nconst PATHS = ["authorization"];\nfunction root() { return pino({ redact: { paths: PATHS } }); }\nexport const x = root();\n`).includes("shared_state"));
  // Later: still shared.
  assert.ok(flags(`let on = false;\nexport function x() { on = true; return on; }\n`, "x()").includes("shared_state"));
  assert.ok(flags(`import pino from "pino";\nconst PATHS = ["authorization"];\nexport function x() { return pino({ redact: { paths: PATHS } }); }\n`, "x()").includes("shared_state"));
  assert.ok(flags(`let n = 0;\nsetInterval(() => { n++; }, 1000);\nexport const x = () => n;\n`, "x()").includes("shared_state"));
});

// Fable final review B1: a function value handed on at module scope never runs at load; only code
// that runs at load is initialization. The pushed dec6ff7 tripped every one of these.
test("module initialization exempts no handler handed on: export default handler, export default withX(handler), export const GET = handler and export const GET = wrap(handler) trip shared_state as a direct export does", () => {
  const wrap = { "lib/wrap.ts": `export function wrap<T>(fn: T): T { return fn; }\n` };
  const app = `let hits = 0;\nasync function handler() { hits++; return Response.json({ hits }); }`;
  const pages = `let hits = 0;\nasync function handler(req: any, res: any) { hits++; res.json({ hits }); }`;
  const shapes: Array<[string, string, string, Record<string, string>]> = [
    ["export const GET = handler", "app/api/x/route.ts", `${app}\nexport const GET = handler;\n`, {}],
    ["export const GET = wrap(handler)", "app/api/x/route.ts", `import { wrap } from "@/lib/wrap";\n${app}\nexport const GET = wrap(handler);\n`, wrap],
    ["export default handler", "pages/api/x.ts", `${pages}\nexport default handler;\n`, {}],
    ["export default wrap(handler)", "pages/api/x.ts", `import { wrap } from "@/lib/wrap";\n${pages}\nexport default wrap(handler);\n`, wrap],
    ["a const arrow handed on", "app/api/x/route.ts", `let hits = 0;\nconst handler = async () => { hits++; return Response.json({ hits }); };\nexport const GET = handler;\n`, {}],
    ["a Map written by a handler handed on", "app/api/x/route.ts", `const cache = new Map<string, number>();\nasync function handler() { cache.set("a", 1); return Response.json({}); }\nexport const GET = handler;\n`, {}],
    ["a package wrapper", "pages/api/x.ts", `import { withSentry } from "@sentry/nextjs";\n${pages}\nexport default withSentry(handler);\n`, {}],
    ["handed on through a module the route imports", "app/api/x/route.ts", `import { handler } from "@/lib/h";\nexport const GET = handler;\n`, { "lib/h.ts": `let hits = 0;\nexport async function handler() { hits++; return Response.json({ hits }); }\n` }],
  ];
  for (const [label, file, text, extra] of shapes) assert.ok(one({ ...extra, [file]: text }, file)!.includes("shared_state"), label);
  // What does run at load stays initialization: the wrapper's own counter, a handed-on function's displayName.
  assert.ok(!one({ "lib/wrap.ts": `let wraps = 0;\nexport function wrap<T>(fn: T): T { wraps++; return fn; }\n`, "app/api/x/route.ts": `import { wrap } from "@/lib/wrap";\nexport const GET = wrap(async () => Response.json({ ok: true }));\n` }, "app/api/x/route.ts")!.includes("shared_state"), "the wrapper's body runs once, at load");
  assert.ok(!one({ "pages/api/x.ts": `async function handler(req: any, res: any) { res.json({ ok: true }); }\nhandler.displayName = "x";\nexport default handler;\n` }, "pages/api/x.ts")!.includes("shared_state"), "a property set at load on the handler");
});
