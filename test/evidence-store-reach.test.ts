/** Which stores each route reaches, and how, by the calls it makes (PQA-3201 A9). */
import { test } from "node:test";
import assert from "node:assert/strict";

import { ACCESS, callStores, joinAccess, routeEntries, storeReach, testEffects, type StoreReachRoute } from "../src/evidence/server/store-reach";
import { BENCH, route, sourceTree } from "./support/store-tree";

const reach = (files: Record<string, string>, routes: StoreReachRoute[]) => {
  const out = storeReach(routes, sourceTree(files));
  return Object.fromEntries(out.map((r) => [r.route, Object.fromEntries(r.stores.map((s) => [s.id, s.access]))]));
};

const bench = reach(BENCH, [
  route("/c/timing/fleet-status", "app/c/timing/fleet-status/page.tsx"),
  route("/c/timing/dispatch-board", "app/c/timing/dispatch-board/page.tsx"),
  route("/c/cleanup/shared-draft/save", "app/c/cleanup/shared-draft/save/route.ts"),
  route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts"),
  route("/api/bench/variant", "app/api/bench/variant/route.ts"),
  route("/api/bench/variant-log", "app/api/bench/variant-log/route.ts"),
]);

test("the call table: getTimeline is a handle, setOverride a writer, getOverride registers on first use, numParam no edge", () => {
  const tree = sourceTree(BENCH);
  assert.deepEqual(callStores(tree, "lib/variant-state.ts", "getTimeline"), { stores: [{ id: "store:process:variant-override", access: ACCESS.handle }], writesParams: [] });
  assert.deepEqual(callStores(tree, "lib/variant-state.ts", "setOverride"), { stores: [], writesParams: [0] });
  assert.deepEqual(callStores(tree, "lib/variant-state.ts", "getOverride"), { stores: [{ id: "store:process:variant-override", access: ACCESS.registers }], writesParams: [] });
  assert.deepEqual(callStores(tree, "lib/variant.ts", "numParam"), { stores: [], writesParams: [] });
  // The accessor itself hands out the store: the handle.
  assert.deepEqual(callStores(tree, "lib/variant-state.ts", "overrideStore"), { stores: [{ id: "store:process:variant-override", access: ACCESS.handle }], writesParams: [] });
});

test("the same calls from routes: a write through a taken store; a live array only serialised registers", () => {
  assert.deepEqual(bench["/api/bench/variant"], { "store:process:variant-override": ACCESS.writer });
  // The route hands the live array to the response serialiser, nothing else: no handle leaves Peeps' sight.
  assert.deepEqual(bench["/api/bench/variant-log"], { "store:process:variant-override": ACCESS.registers });
});

test("a route that only reads a primitive through getOverride registers the store on first use", () => {
  const files = { ...BENCH, "app/c/v/page.tsx": `import { getOverride } from "@/lib/variant-state";\nexport default function Page() { return <p>{getOverride() ?? "baseline"}</p>; }\n` };
  assert.deepEqual(reach(files, [route("/c/v", "app/c/v/page.tsx")])["/c/v"], { "store:process:variant-override": ACCESS.registers });
});

test("Dispatch Board's GET is a writer: it takes the counter store before its await and advances it after", () => {
  assert.deepEqual(bench["/c/timing/dispatch-board"], { "store:process:request-counters": ACCESS.writer });
});

test("Fleet's stores are empty: numParam's module imports getOverride, but numParam never calls it", () => {
  assert.deepEqual(bench["/c/timing/fleet-status"], {});
  // The control: were numParam to call getOverride, Fleet would register the variant store.
  const calling = { ...BENCH, "lib/variant.ts": BENCH["lib/variant.ts"]!.replace("const raw = first(searchParams[key]);", "const raw = first(searchParams[key]) ?? getOverride() ?? undefined;") };
  assert.deepEqual(reach(calling, [route("/c/timing/fleet-status", "app/c/timing/fleet-status/page.tsx")])["/c/timing/fleet-status"], { "store:process:variant-override": ACCESS.registers });
});

test("a changed pure predicate imported by an unchanged writer still yields that writer's store", () => {
  const files = {
    ...BENCH,
    "lib/valid.ts": `export function isDraftText(text: unknown): text is string {\n  return typeof text === "string" && text.length < 500;\n}\n`,
    "app/c/cleanup/shared-draft/save/route.ts": `
import { NextResponse } from "next/server";
import { draftStore, setDraft } from "@/lib/draft-store";
import { isDraftText } from "@/lib/valid";

export async function POST(req: Request) {
  const draft = draftStore();
  const body = (await req.json()) as { text?: unknown };
  if (!isDraftText(body.text)) return NextResponse.json({ error: "text" }, { status: 400 });
  setDraft(draft, body.text);
  return NextResponse.json({ saved: true });
}
`,
  };
  const tree = sourceTree(files);
  assert.deepEqual(callStores(tree, "lib/valid.ts", "isDraftText"), { stores: [], writesParams: [] });
  assert.deepEqual(reach(files, [route("/c/cleanup/shared-draft/save", "app/c/cleanup/shared-draft/save/route.ts")])["/c/cleanup/shared-draft/save"], { "store:process:draft": ACCESS.writer });
});

test("the total reset writes every process store", () => {
  assert.deepEqual(bench["/api/bench/test-reset"], { "store:process:*": ACCESS.writer });
});

test("the registry is found by its shape, not its name", () => {
  const files = {
    "lib/slots.ts": `const bag = globalThis as unknown as Record<symbol, unknown>;\nexport function keep<T>(name: string, make: () => T): T {\n  return (bag[Symbol.for("x." + name)] ??= make()) as T;\n}\n`,
    "lib/jobs.ts": `import { keep } from "./slots";\nexport function jobs(): string[] { return keep("jobs", () => []); }\n`,
    "app/api/jobs/route.ts": `import { jobs } from "@/lib/jobs";\nexport async function POST() { jobs().push("a"); return new Response("ok"); }\n`,
  };
  assert.deepEqual(reach(files, [route("/api/jobs", "app/api/jobs/route.ts")])["/api/jobs"], { "store:process:jobs": ACCESS.writer });
});

test("a store name Peeps can't read is every process store", () => {
  const files = {
    ...BENCH,
    "app/api/any/route.ts": `import { processState } from "@/lib/process-state";\nexport function POST(req: Request) { const s = processState<{ n: number }>(req.url, () => ({ n: 0 })); s.n++; return new Response(""); }\n`,
  };
  assert.deepEqual(reach(files, [route("/api/any", "app/api/any/route.ts")])["/api/any"], { "store:process:*": ACCESS.writer });
});

test("a handle passed to code Peeps can't read is a handle; a mutating method on it is a write", () => {
  const files = {
    ...BENCH,
    "app/api/a/route.ts": `import { overrideStore } from "@/lib/variant-state";\nimport { audit } from "some-package";\nexport function POST() { audit(overrideStore().timeline); return new Response(""); }\n`,
    "app/api/b/route.ts": `import { getTimeline } from "@/lib/variant-state";\nexport function POST() { getTimeline().splice(0); return new Response(""); }\n`,
    "app/api/c/route.ts": `import { getTimeline } from "@/lib/variant-state";\nexport function GET() { return Response.json({ n: getTimeline().length, last: getTimeline().at(-1)?.variant }); }\n`,
  };
  const out = reach(files, [route("/api/a", "app/api/a/route.ts"), route("/api/b", "app/api/b/route.ts"), route("/api/c", "app/api/c/route.ts")]);
  assert.deepEqual(out["/api/a"], { "store:process:variant-override": ACCESS.handle });
  assert.deepEqual(out["/api/b"], { "store:process:variant-override": ACCESS.writer });
  // Its length and a primitive field of an element: reads.
  assert.deepEqual(out["/api/c"], { "store:process:variant-override": ACCESS.registers });
});

test("Next's caches: revalidateTag in a route handler writes the cache, and a prerendered page reads it", () => {
  const files = {
    "app/api/publish/route.ts": `import { revalidateTag } from "next/cache";\nexport async function POST() { revalidateTag("posts"); return Response.json({ ok: true }); }\n`,
    "app/posts/page.tsx": `export default function Page() { return <p>Posts</p>; }\n`,
    "app/feed/page.tsx": `export default async function Page() {\n  const res = await fetch("https://cms.example.com/feed", { next: { revalidate: 60 } });\n  return <p>{(await res.json()).title}</p>;\n}\n`,
    "lib/cached.ts": `import { unstable_cache as cached } from "next/cache";\nexport const posts = cached(async () => [], ["posts"]);\n`,
    "app/list/page.tsx": `import { posts } from "@/lib/cached";\nexport default async function Page() { return <p>{(await posts()).length}</p>; }\n`,
  };
  const out = reach(files, [
    route("/api/publish", "app/api/publish/route.ts"),
    route("/posts", "app/posts/page.tsx", true),
    route("/feed", "app/feed/page.tsx"),
    route("/list", "app/list/page.tsx"),
  ]);
  assert.deepEqual(out["/api/publish"], { "store:cache": ACCESS.writer });
  assert.deepEqual(out["/posts"], { "store:cache": ACCESS.reader });
  assert.deepEqual(out["/feed"], { "store:cache": ACCESS.writer, "store:external": ACCESS.reader });
  assert.deepEqual(out["/list"], { "store:cache": ACCESS.writer });
});

test("the database client, file writes, task dispatch and outbound requests", () => {
  const files = {
    "src/server/db.ts": `export const db = makeClient();\nfunction makeClient(): any { return null; }\n`,
    "src/app/a/page.tsx": `import { db } from "~/server/db";\nexport default async function Page() { const rows = await db.select().from(users); return <p>{rows.length}</p>; }\nconst users = {};\n`,
    "src/app/api/b/route.ts": `import { db } from "~/server/db";\nexport async function POST() { await db.insert(users).values({}); return Response.json({}); }\nconst users = {};\n`,
    "src/app/api/c/route.ts": `import { writeFile, readFile } from "node:fs/promises";\nexport async function POST() { await readFile("a"); await writeFile("b", ""); return Response.json({}); }\n`,
    "src/app/api/d/route.ts": `import { tasks } from "@trigger.dev/sdk";\nexport async function POST() { await tasks.trigger("job", {}); return Response.json({}); }\n`,
    "src/app/api/e/route.ts": `export async function POST() { await fetch("https://hooks.example.com/x", { method: "POST" }); await fetch("/api/own"); return Response.json({}); }\n`,
    "src/tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "~/*": ["./*"] } } }),
  };
  const out = reach(files, [
    route("/a", "src/app/a/page.tsx"),
    route("/api/b", "src/app/api/b/route.ts"),
    route("/api/c", "src/app/api/c/route.ts"),
    route("/api/d", "src/app/api/d/route.ts"),
    route("/api/e", "src/app/api/e/route.ts"),
  ]);
  assert.deepEqual(out["/a"], { "store:db": ACCESS.reader });
  assert.deepEqual(out["/api/b"], { "store:db": ACCESS.writer });
  assert.deepEqual(out["/api/c"], { "store:fs": ACCESS.writer });
  assert.deepEqual(out["/api/d"], { "store:tasks": ACCESS.writer });
  assert.deepEqual(out["/api/e"], { "store:external": ACCESS.writer });
});

test("a server component rendered by the page is followed: its store counts for the page", () => {
  const files = {
    ...BENCH,
    "app/c/x/counter.tsx": `import { counters, nextTick } from "@/lib/request-counter";\nexport function Hits() { return <span>{nextTick(counters(), "x")}</span>; }\n`,
    "app/c/x/page.tsx": `import { Hits } from "./counter";\nexport default function Page() { return <div><Hits /></div>; }\n`,
  };
  assert.deepEqual(reach(files, [route("/c/x", "app/c/x/page.tsx")])["/c/x"], { "store:process:request-counters": ACCESS.writer });
});

test("module code a route loads runs too", () => {
  const files = {
    ...BENCH,
    "lib/boot.ts": `import { counters, nextTick } from "./request-counter";\nnextTick(counters(), "boot");\nexport const READY = true;\n`,
    "app/c/y/page.tsx": `import { READY } from "@/lib/boot";\nexport default function Page() { return <p>{String(READY)}</p>; }\n`,
  };
  assert.deepEqual(reach(files, [route("/c/y", "app/c/y/page.tsx")])["/c/y"], { "store:process:request-counters": ACCESS.writer });
});

test("the join: writer over handle over registers over reader", () => {
  assert.equal(joinAccess(ACCESS.reader, ACCESS.registers), ACCESS.registers);
  assert.equal(joinAccess(ACCESS.registers, ACCESS.handle), ACCESS.handle);
  assert.equal(joinAccess(ACCESS.handle, ACCESS.writer), ACCESS.writer);
  assert.equal(joinAccess(ACCESS.writer, ACCESS.reader), ACCESS.writer);
});

test("a test's effects: the stores its routes and its fixture's routes write and read; the auto fixture's reset writes every process store", () => {
  const routes = storeReach(
    [
      route("/api/bench/test-reset", "app/api/bench/test-reset/route.ts"),
      route("/c/timing/dispatch-board", "app/c/timing/dispatch-board/page.tsx"),
      route("/c/timing/fleet-status", "app/c/timing/fleet-status/page.tsx"),
      route("/posts", "app/c/timing/fleet-status/page.tsx", true),
    ],
    sourceTree(BENCH),
  );
  // Every bench test reaches the reset through the auto fixture; A5 supplies which routes each test reaches.
  assert.deepEqual(testEffects(routes, ["/api/bench/test-reset", "/c/timing/fleet-status"]), { writes: ["store:process:*"], reads: ["store:process:*"] });
  assert.deepEqual(testEffects(routes, ["/api/bench/test-reset", "/c/timing/dispatch-board", "/posts"]), {
    writes: ["store:process:*", "store:process:request-counters"],
    reads: ["store:cache", "store:process:*", "store:process:request-counters"],
  });
  // A route the table doesn't hold is unbounded: every store.
  assert.deepEqual(testEffects(routes, ["/nowhere"]), { writes: ["store:*"], reads: ["store:*"] });
});

test("writes Peeps must not miss: Object.assign onto a store, a method of a module object, the db client handed to a helper", () => {
  const files = {
    ...BENCH,
    "lib/drafts.ts": `import { draftStore } from "./draft-store";\nexport const drafts = {\n  save(text: string) { draftStore().text = text; },\n};\n`,
    "app/api/a/route.ts": `import { draftStore } from "@/lib/draft-store";\nexport function POST() { Object.assign(draftStore(), { text: "x" }); return new Response(""); }\n`,
    "app/api/b/route.ts": `import { drafts } from "@/lib/drafts";\nexport function POST() { drafts.save("x"); return new Response(""); }\n`,
    "app/api/c/route.ts": `import * as d from "@/lib/drafts";\nexport function POST() { d.drafts.save("x"); return new Response(""); }\n`,
    "server/db.ts": `export const db = connect();\nfunction connect(): any { return null; }\n`,
    "lib/audit.ts": `export async function audit(client: any) { await client.insert("audit").values({}); }\n`,
    "app/api/d/route.ts": `import { db } from "@/server/db";\nimport { audit } from "@/lib/audit";\nexport async function POST() { await audit(db); return new Response(""); }\n`,
  };
  const out = reach(files, ["a", "b", "c", "d"].map((x) => route(`/api/${x}`, `app/api/${x}/route.ts`)));
  assert.deepEqual(out["/api/a"], { "store:process:draft": ACCESS.writer });
  assert.deepEqual(out["/api/b"], { "store:process:draft": ACCESS.writer });
  assert.deepEqual(out["/api/c"], { "store:process:draft": ACCESS.writer });
  assert.deepEqual(out["/api/d"], { "store:db": ACCESS.writer });
});

test("an entry Peeps can't read reaches every store", () => {
  assert.deepEqual(reach(BENCH, [route("/gone", "app/gone/page.tsx")])["/gone"], { "store:*": ACCESS.writer });
});

// ---- Review round 1 (review-code-1-sol.md, review-code-1-opus.md): every probe as a test. ----

const ONE = (files: Record<string, string>, entry = "app/api/x/route.ts") => reach({ ...BENCH, ...files }, [route("/x", entry)])["/x"];
const EVERY = { "store:*": ACCESS.writer };

test("sol 1: a read-modify-write keeps its read: Dispatch Board reads the counter it advances", () => {
  const routes = storeReach([route("/c/timing/dispatch-board", "app/c/timing/dispatch-board/page.tsx")], sourceTree(BENCH));
  const effects = testEffects(routes, ["/c/timing/dispatch-board"]);
  assert.ok(effects.writes.includes("store:process:request-counters"));
  assert.ok(effects.reads.includes("store:process:request-counters"), JSON.stringify(effects));
});

test("sol 2: a handler exposed through export * is the route's handler", () => {
  assert.deepEqual(
    ONE({ "lib/handlers.ts": `import { draftStore, setDraft } from "./draft-store";\nexport async function POST(req: Request) { const d = draftStore(); setDraft(d, await req.text()); return new Response(""); }\n`, "app/api/x/route.ts": `export * from "@/lib/handlers";\n` }),
    { "store:process:draft": ACCESS.writer },
  );
});

test("sol 2, opus 4: a side-effect import's top-level code runs", () => {
  assert.deepEqual(ONE({ "lib/boot.ts": `import { draftStore } from "./draft-store";\ndraftStore().text = "boot";\n`, "app/api/x/route.ts": `import "@/lib/boot";\nexport function GET() { return new Response(""); }\n` }), { "store:process:draft": ACCESS.writer });
});

test("sol 2, opus 2: a helper Peeps can't read or resolve reaches every store", () => {
  const handler = (spec: string) => `import { save } from "${spec}";\nexport function POST() { save(); return new Response(""); }\n`;
  assert.deepEqual(ONE({ "lib/broken.ts": `export function save( {`, "app/api/x/route.ts": handler("@/lib/broken") }), EVERY, "unparseable");
  assert.deepEqual(ONE({ "app/api/x/route.ts": handler("../../../lib/missing") }), EVERY, "a missing relative file");
  assert.deepEqual(ONE({ "app/api/x/route.ts": handler("@/lib/missing") }), EVERY, "an alias to a missing file");
  // A workspace package the tree names as local but can't resolve.
  const files = { ...BENCH, "app/api/x/route.ts": handler("@acme/db") };
  const tree = { ...sourceTree(files), local: (spec: string) => spec.startsWith("@acme/") };
  assert.deepEqual(storeReach([route("/x", "app/api/x/route.ts")], tree)[0]!.stores, [{ id: "store:*", access: ACCESS.writer }], "a workspace package");
  // The control: a package stays a package.
  assert.deepEqual(ONE({ "app/api/x/route.ts": handler("some-package") }), {});
});

test("sol 3, opus 1: a recursive pair gives the same stores whichever route is read first", () => {
  const files = {
    ...BENCH,
    "lib/rec.ts": `import { draftStore } from "./draft-store";\nexport function a(n: number): void { draftStore().text = "a"; if (n > 0) b(n - 1); }\nexport function b(n: number): void { if (n > 0) a(n - 1); }\n`,
    "app/api/p1/route.ts": `import { a } from "@/lib/rec";\nexport function POST() { a(1); return new Response(""); }\n`,
    "app/api/p2/route.ts": `import { b } from "@/lib/rec";\nexport function POST() { b(1); return new Response(""); }\n`,
  };
  const p1 = route("/p1", "app/api/p1/route.ts");
  const p2 = route("/p2", "app/api/p2/route.ts");
  const writer = { "store:process:draft": ACCESS.writer };
  assert.deepEqual(reach(files, [p1, p2]), { "/p1": writer, "/p2": writer });
  assert.deepEqual(reach(files, [p2, p1]), { "/p1": writer, "/p2": writer });
});

test("opus 3: dynamic import() and require() of a literal are followed; of a computed specifier, every store", () => {
  assert.deepEqual(ONE({ "app/api/x/route.ts": `export async function POST() { const m = await import("@/lib/draft-store"); m.setDraft(m.draftStore(), "x"); return new Response(""); }\n` }), { "store:process:draft": ACCESS.writer });
  assert.deepEqual(ONE({ "app/api/x/route.ts": `export function POST() { const m = require("@/lib/draft-store"); m.setDraft(m.draftStore(), "x"); return new Response(""); }\n` }), { "store:process:draft": ACCESS.writer });
  assert.deepEqual(ONE({ "app/api/x/route.ts": `export async function POST(req: Request) { const m = await import(await req.text()); m.run(); return new Response(""); }\n` }), EVERY);
});

test("sol 4: globalThis.fetch, require('node:fs') and fetch options held in a constant", () => {
  assert.deepEqual(ONE({ "app/api/x/route.ts": `export async function POST() { await globalThis.fetch("https://hooks.example.com/x", { method: "POST" }); return new Response(""); }\n` }), { "store:external": ACCESS.writer });
  assert.deepEqual(ONE({ "app/api/x/route.ts": `export function POST() { require("node:fs").writeFileSync("/tmp/x", "y"); return new Response(""); }\n` }), { "store:fs": ACCESS.writer });
  assert.deepEqual(ONE({ "app/api/x/route.ts": `const CACHED = { next: { tags: ["posts"] } };\nexport async function GET() { await fetch("https://cms.example.com/posts", CACHED); return new Response(""); }\n` }), { "store:cache": ACCESS.writer, "store:external": ACCESS.reader });
  // Options Peeps can't read may cache, and may write.
  assert.deepEqual(ONE({ "lib/get.ts": `export async function get(url: string, init: RequestInit) { return fetch(url, init); }\n`, "app/api/x/route.ts": `import { get } from "@/lib/get";\nexport async function GET() { await get("https://cms.example.com/posts", { method: "GET" }); return new Response(""); }\n` }), { "store:cache": ACCESS.writer, "store:external": ACCESS.writer });
});

test("opus 5: a write through a callback's parameter is a write", () => {
  assert.deepEqual(ONE({ "app/api/x/route.ts": `import { getTimeline } from "@/lib/variant-state";\nexport function POST() { getTimeline().forEach((e) => { e.variant = "x"; }); return new Response(""); }\n` }), { "store:process:variant-override": ACCESS.writer });
  assert.deepEqual(
    ONE({ "lib/with.ts": `import { draftStore } from "./draft-store";\nexport function withDraft(fn: (d: { text: string }) => void) { fn(draftStore()); }\n`, "app/api/x/route.ts": `import { withDraft } from "@/lib/with";\nexport function POST() { withDraft((d) => { d.text = "x"; }); return new Response(""); }\n` }),
    { "store:process:draft": ACCESS.writer },
  );
});

test("opus 6: a store held in a module-level binding: a write through it is a write", () => {
  assert.deepEqual(
    ONE({ "lib/held.ts": `import { processState } from "./process-state";\nconst drafts = processState("m", () => ({ text: "" }));\nexport function save(t: string) { drafts.text = t; }\n`, "app/api/x/route.ts": `import { save } from "@/lib/held";\nexport function POST() { save("x"); return new Response(""); }\n` }),
    { "store:process:m": ACCESS.writer },
  );
});

test("sol 7: a partial registry delete writes that store, not every store; a conditional-assignment accessor takes the store", () => {
  const registry = `const PREFIX = "x.";\nconst slots = globalThis as unknown as Record<symbol, unknown>;\nexport function get<T>(name: string, create: () => T): T {\n  const key = Symbol.for(PREFIX + name);\n  if (!slots[key]) slots[key] = create();\n  return slots[key] as T;\n}\nexport function drop(name: string): void {\n  delete slots[Symbol.for(PREFIX + name)];\n}\nexport function dropAll(): void {\n  for (const key of Object.getOwnPropertySymbols(slots)) delete slots[key];\n}\n`;
  const files = { "lib/reg.ts": registry };
  assert.deepEqual(ONE({ ...files, "app/api/x/route.ts": `import { drop } from "@/lib/reg";\nexport function POST() { drop("draft"); return new Response(""); }\n` }), { "store:process:draft": ACCESS.writer });
  assert.deepEqual(ONE({ ...files, "app/api/x/route.ts": `import { dropAll } from "@/lib/reg";\nexport function POST() { dropAll(); return new Response(""); }\n` }), { "store:process:*": ACCESS.writer });
  assert.deepEqual(ONE({ ...files, "app/api/x/route.ts": `import { get } from "@/lib/reg";\nexport function POST() { get("jobs", () => ({ n: 0 })).n++; return new Response(""); }\n` }), { "store:process:jobs": ACCESS.writer });
  assert.deepEqual(ONE({ ...files, "app/api/x/route.ts": `import { get } from "@/lib/reg";\nexport function GET() { return Response.json({ n: get("jobs", () => ({ n: 0 })).n }); }\n` }), { "store:process:jobs": ACCESS.registers });
});

test("opus 9: known clients beyond ~/server/db: Prisma, Redis, axios, queues", () => {
  assert.deepEqual(ONE({ "lib/prisma.ts": `import { PrismaClient } from "@prisma/client";\nexport const prisma = new PrismaClient();\n`, "app/api/x/route.ts": `import { prisma } from "@/lib/prisma";\nexport async function GET() { return Response.json(await prisma.user.findMany()); }\n` }), { "store:db": ACCESS.reader });
  assert.deepEqual(ONE({ "lib/prisma.ts": `import { PrismaClient } from "@prisma/client";\nexport const prisma = new PrismaClient();\n`, "app/api/x/route.ts": `import { prisma } from "@/lib/prisma";\nexport async function POST() { await prisma.user.create({ data: {} }); return new Response(""); }\n` }), { "store:db": ACCESS.writer });
  assert.deepEqual(ONE({ "app/api/x/route.ts": `import { Redis } from "@upstash/redis";\nexport async function POST() { await Redis.fromEnv().set("k", "v"); return new Response(""); }\n` }), { "store:db": ACCESS.writer });
  assert.deepEqual(ONE({ "app/api/x/route.ts": `import axios from "axios";\nexport async function POST() { await axios.post("https://x.example.com", {}); return new Response(""); }\n` }), { "store:external": ACCESS.writer });
  assert.deepEqual(ONE({ "app/api/x/route.ts": `import { Queue } from "bullmq";\nconst q = new Queue("mail");\nexport async function POST() { await q.add("send", {}); return new Response(""); }\n` }), { "store:tasks": ACCESS.writer });
});

test("sol 11: a test's own direct effects (a fixture's file or database write) are carried beside its routes'", () => {
  const routes = storeReach([route("/c/timing/fleet-status", "app/c/timing/fleet-status/page.tsx")], sourceTree(BENCH));
  assert.deepEqual(testEffects(routes, ["/c/timing/fleet-status"], { writes: ["store:fs"], reads: ["store:db"] }), { writes: ["store:fs"], reads: ["store:db", "store:fs"] });
});

test("sol 11, opus 12: from a real build to a route's stores: the entries come from its closure", async () => {
  const { routeClosures } = await import("../src/evidence/server/route-closure");
  const { fingerprintBuild } = await import("../src/evidence/fingerprint/rules");
  const { chunk, nextBuild, BASE: NEXT } = await import("./support/next-build");
  const { routeEntries } = await import("../src/evidence/server/store-reach");
  const files = nextBuild(NEXT);
  const api = chunk([{ source: "turbopack:///[project]/src/app/api/items/route.ts", code: `function POST() {\n  return 1;\n}` }], "route.js.map");
  files.set("server/app/api/items/route.js", api.code);
  files.set("server/app/api/items/route.js.map", api.map);
  files.set("server/app/api/items/route.js.nft.json", JSON.stringify({ version: 1, files: [] }));
  files.set("server/app-paths-manifest.json", JSON.stringify({ "/sso/page": "app/sso/page.js", "/api/items/route": "app/api/items/route.js" }));
  const read = (file: string) => files.get(file) ?? null;
  const built = routeClosures({ files: [...files.keys()], read, sourcePrefix: "", fingerprint: fingerprintBuild({ files: [...files.keys()], read, sourcePrefix: "" }) });
  const items = built.routes.find((r) => r.id === "route:/api/items")!;
  assert.deepEqual(routeEntries(items).entries, ["src/app/api/items/route.ts"]);
  const source = { ...BENCH, "src/app/api/items/route.ts": `import { counters, nextTick } from "../../../../lib/request-counter";\nexport function POST() { nextTick(counters(), "items"); return new Response(""); }\n` };
  assert.deepEqual(storeReach([routeEntries(items)], sourceTree(source)), [{ route: "route:/api/items", stores: [{ id: "store:process:request-counters", access: ACCESS.writer }] }]);
});

test("a large web of recursion is walked once per function, not until a budget runs out: its writes, not every store", () => {
  const N = 200;
  const fns = Array.from({ length: N }, (_, i) => `export function f${i}(n: number): void { if (n <= 0) return; ${i === 137 ? "draftStore().text = String(n); " : ""}f${(i + 1) % N}(n - 1); f${(i + 7) % N}(n - 1); f${(i + 31) % N}(n - 1); }`).join("\n");
  const files = { "lib/web.ts": `import { draftStore } from "./draft-store";\n${fns}\n`, "app/api/x/route.ts": `import { f0 } from "@/lib/web";\nexport function POST() { f0(3); return new Response(""); }\n` };
  const started = Date.now();
  assert.deepEqual(ONE(files), { "store:process:draft": ACCESS.writer });
  assert.ok(Date.now() - started < 5_000, `took ${Date.now() - started} ms`);
});

test("Peeps' shapes: an enum, a destructured export, a package's names re-exported, a JSON import are not code Peeps can't follow", () => {
  const files = {
    "lib/phase.ts": `export enum Phase { A = "a", B = "b" }\n`,
    "lib/auth.ts": `import { createAuthClient } from "better-auth/react";\nexport const { signIn, useSession } = createAuthClient();\n`,
    "lib/fs.ts": `export { readFile, writeFile } from "fs/promises";\n`,
    "lib/en.json": `{ "hello": "Hello" }`,
    "app/api/x/route.ts": `import { Phase } from "@/lib/phase";\nimport { signIn } from "@/lib/auth";\nimport { writeFile } from "@/lib/fs";\nimport en from "@/lib/en.json";\nexport async function POST() { await signIn(); await writeFile("/tmp/x", en.hello + Phase.A); return new Response(""); }\n`,
  };
  assert.deepEqual(ONE(files), { "store:fs": ACCESS.writer });
  // A namespace over the same re-exports.
  assert.deepEqual(ONE({ ...files, "app/api/x/route.ts": `import * as fs from "@/lib/fs";\nexport async function GET() { await fs.readFile("/tmp/x"); return new Response(""); }\n` }), { "store:fs": ACCESS.reader });
});

test("past its walk budget a program's answer is every store, not a partial one", () => {
  const files = { ...BENCH, "lib/chain.ts": `export function a() { b(); }\nexport function b() { c(); }\nexport function c() { d(); }\nexport function d() {}\n`, "app/api/x/route.ts": `import { a } from "@/lib/chain";\nexport function POST() { a(); return new Response(""); }\n` };
  assert.deepEqual(storeReach([route("/x", "app/api/x/route.ts")], sourceTree(files), { maxWalks: 3 })[0]!.stores, [{ id: "store:*", access: ACCESS.writer }]);
  assert.deepEqual(storeReach([route("/x", "app/api/x/route.ts")], sourceTree(files))[0]!.stores, []);
});

test("modules that import each other: both load, and their top-level and called code count, whichever route reads first", () => {
  const files = {
    ...BENCH,
    "lib/ca.ts": `import { counters, nextTick } from "./request-counter";\nimport { fromB } from "./cb";\nnextTick(counters(), "a-load");\nexport function fromA() { return fromB(); }\n`,
    "lib/cb.ts": `import { draftStore } from "./draft-store";\nimport { fromA } from "./ca";\nexport function fromB() { draftStore().text = "b"; }\nexport function viaA() { return fromA(); }\n`,
    "app/api/p1/route.ts": `import { fromA } from "@/lib/ca";\nexport function POST() { fromA(); return new Response(""); }\n`,
    "app/api/p2/route.ts": `import { viaA } from "@/lib/cb";\nexport function POST() { viaA(); return new Response(""); }\n`,
  };
  const both = { "store:process:draft": ACCESS.writer, "store:process:request-counters": ACCESS.writer };
  const p1 = route("/p1", "app/api/p1/route.ts");
  const p2 = route("/p2", "app/api/p2/route.ts");
  assert.deepEqual(reach(files, [p1, p2]), { "/p1": both, "/p2": both });
  assert.deepEqual(reach(files, [p2, p1]), { "/p1": both, "/p2": both });
});

test("a built route's entries are the app's own files: not Next's template copy for it, nor anything under node_modules", async () => {
  const { routeEntries } = await import("../src/evidence/server/store-reach");
  const build = {
    id: "route:/api/bench/test-reset",
    closure: [
      "file:app/api/bench/test-reset/route.ts",
      "file:app/layout.tsx",
      "file:node_modules/next/src/build/templates/app-route.ts#server/app/api/bench/test-reset/route.js",
      "file:node_modules/some-ui/app/page.js",
      "fn:server:app/api/bench/test-reset/route.ts:POST",
    ],
    flags: [],
  };
  assert.deepEqual(routeEntries(build).entries, ["app/api/bench/test-reset/route.ts", "app/layout.tsx"]);
});

// ---- Review round 2 (review-code-1-fable.md): each probe as a test. ----

test("fable B1: a route's entries are its own code under app/ or pages/, whatever the name; an image alone is nothing; no own source, or one Peeps can't read, is every store", () => {
  const writes = `import { draftStore } from "@/lib/draft-store";\nexport default function handler(req: any, res: any) { draftStore().text = "x"; res?.end?.(); }\n`;
  const files = { ...BENCH, "pages/api/hello.ts": writes, "app/robots.ts": writes.replace("handler(req: any, res: any)", "robots()") };
  const pages = routeEntries({ id: "route:/api/hello", closure: ["file:pages/api/hello.ts", "file:lib/draft-store.ts"], flags: [] });
  assert.deepEqual(pages.entries, ["pages/api/hello.ts"]);
  const robots = routeEntries({ id: "route:/robots.txt", closure: ["file:app/robots.ts"], flags: [] });
  const favicon = routeEntries({ id: "route:/favicon.ico", closure: ["file:app/favicon.ico"], flags: [] });
  const none = routeEntries({ id: "route:/lost", closure: ["file:node_modules/next/dist/x.js", "fn:server:node_modules/next/dist/x.js:f"], flags: [] });
  const mdx = routeEntries({ id: "route:/docs", closure: ["file:app/docs/page.mdx"], flags: [] });
  const out = Object.fromEntries(storeReach([pages, robots, favicon, none, mdx], sourceTree(files)).map((r) => [r.route, Object.fromEntries(r.stores.map((s) => [s.id, s.access]))]));
  assert.deepEqual(out["route:/api/hello"], { "store:process:draft": ACCESS.writer });
  assert.deepEqual(out["route:/robots.txt"], { "store:process:draft": ACCESS.writer });
  assert.deepEqual(out["route:/favicon.ico"], {});
  assert.deepEqual(out["route:/lost"], { "store:*": ACCESS.writer });
  assert.deepEqual(out["route:/docs"], { "store:*": ACCESS.writer });
});

test("fable B2: a barrel's re-exported modules load: their top-level code counts", () => {
  const boot = { "lib/boot.ts": `import { draftStore } from "./draft-store";\ndraftStore().text = "boot";\nexport const BOOTED = true;\n`, "lib/other.ts": `export const X = 1;\n`, "app/api/x/route.ts": `import { X } from "@/lib";\nexport function GET() { return new Response(String(X)); }\n` };
  assert.deepEqual(ONE({ ...boot, "lib/index.ts": `export * from "./boot";\nexport * from "./other";\n` }), { "store:process:draft": ACCESS.writer });
  assert.deepEqual(ONE({ ...boot, "lib/index.ts": `export { BOOTED } from "./boot";\nexport { X } from "./other";\n` }), { "store:process:draft": ACCESS.writer });
});

test("fable B4: a registry read that doesn't fill its slot reads that store; a write through it writes it; any other slot access is every process store", () => {
  const registry = `const PREFIX = "x.";\nconst slots = globalThis as unknown as Record<symbol, unknown>;\nexport function get<T>(name: string, create: () => T): T { return (slots[Symbol.for(PREFIX + name)] ??= create()) as T; }\nexport function peek<T>(name: string): T | undefined { return slots[Symbol.for(PREFIX + name)] as T | undefined; }\nexport function has(name: string): boolean { return Symbol.for(PREFIX + name) in slots; }\nexport function count(): number { return Object.getOwnPropertySymbols(slots).length; }\n`;
  const with_ = (body: string) => ONE({ "lib/reg.ts": registry, "app/api/x/route.ts": body });
  assert.deepEqual(with_(`import { peek } from "@/lib/reg";\nexport function GET() { return Response.json({ d: peek<{ text: string }>("draft")?.text }); }\n`), { "store:process:draft": ACCESS.reader });
  assert.deepEqual(with_(`import { has } from "@/lib/reg";\nexport function GET() { return Response.json({ d: has("draft") }); }\n`), { "store:process:draft": ACCESS.reader });
  assert.deepEqual(with_(`import { peek } from "@/lib/reg";\nexport function POST() { const d = peek<{ text: string }>("draft"); if (d) d.text = "x"; return new Response(""); }\n`), { "store:process:draft": ACCESS.writer });
  assert.deepEqual(with_(`import { count } from "@/lib/reg";\nexport function GET() { return Response.json({ n: count() }); }\n`), { "store:process:*": ACCESS.writer });
});

test("fable B1, on a real Turbopack build: its virtual modules stand for real sources; the favicon is an image, and a page's client proxy is its component", () => {
  const favicon = routeEntries({
    id: "route:/favicon.ico",
    closure: ["file:[turbopack]/nodejs/runtime/build-base.ts", "file:app/favicon.ico--route-entry.js", "file:node_modules/next/src/build/templates/app-route.ts#server/app/favicon.ico/route.js"],
    flags: [],
  });
  assert.deepEqual([favicon.entries, favicon.unbounded], [[], undefined]);
  const page = routeEntries({
    id: "route:/c/cleanup/shared-draft",
    closure: [
      "file:[turbopack]/shared/runtime/runtime-utils.ts",
      "file:app/c/cleanup/shared-draft/editor.tsx",
      "file:app/c/cleanup/shared-draft/editor.tsx/__nextjs-internal-proxy.mjs",
      "file:app/c/cleanup/shared-draft/page.tsx",
      "file:app/favicon.ico.mjs (structured image object)",
      "file:app/layout.tsx",
      "file:lib/chrome.tsx",
    ],
    flags: [],
  });
  assert.deepEqual([page.entries, page.unbounded], [["app/c/cleanup/shared-draft/editor.tsx", "app/c/cleanup/shared-draft/page.tsx", "app/layout.tsx"], undefined]);
});

// Fable A9/A10 non-blocking items 2, 3 and 6.
const handlers = {
  "lib/handlers.ts": `import { draftStore, setDraft } from "./draft-store";\nexport async function POST() { setDraft(draftStore(), "x"); return new Response(""); }\n`,
  "lib/editor.tsx": `"use client";\nimport { draftStore } from "./draft-store";\nexport default function Editor() { const d = draftStore(); d.text = "rendered"; return null; }\n`,
};

test("Fable 2: a next/dynamic or React.lazy component is rendered: its module's components are walked", () => {
  const dynamicPage = `import dynamic from "next/dynamic";\nconst Editor = dynamic(() => import("@/lib/editor"));\nexport default function Page() { return <Editor />; }\n`;
  const lazyPage = `import { lazy } from "react";\nconst Editor = lazy(() => import("@/lib/editor"));\nexport default function Page() { return <Editor />; }\n`;
  const out = reach({ ...BENCH, ...handlers, "app/d/page.tsx": dynamicPage, "app/l/page.tsx": lazyPage }, [route("/d", "app/d/page.tsx"), route("/l", "app/l/page.tsx")]);
  assert.equal(out["/d"]!["store:process:draft"], ACCESS.writer);
  assert.equal(out["/l"]!["store:process:draft"], ACCESS.writer);
});

test("Fable 3: a handler handed on from a namespace import is walked", () => {
  const out = reach({ ...BENCH, ...handlers, "app/api/h/route.ts": `import * as h from "@/lib/handlers";\nexport const POST = h.POST;\n` }, [route("/h", "app/api/h/route.ts")]);
  assert.equal(out["/h"]!["store:process:draft"], ACCESS.writer);
});

test("Fable 6: a computed member of a namespace import is any export: every store", () => {
  const out = reach({ ...BENCH, ...handlers, "app/api/c/route.ts": `import * as s from "@/lib/handlers";\nexport function GET(req: Request) { return (s as any)[req.url](); }\n` }, [route("/c", "app/api/c/route.ts")]);
  assert.equal(out["/c"]!["store:*"], ACCESS.writer);
});

// Review of A9/A10 (review-state-sol.md 1, 3, 16): what isn't proven reaches more, never less.
test("sol 1: an accessor that replaces its slot unconditionally writes that store; one that fills it if absent registers", () => {
  const registry = `const slots = globalThis as unknown as Record<symbol, unknown>;\nexport function keep<T>(name: string, create: () => T): T {\n  const key = Symbol.for(name);\n  if (!slots[key]) slots[key] = create();\n  return slots[key] as T;\n}\nexport function replace<T>(name: string, create: () => T): T {\n  const key = Symbol.for(name);\n  slots[key] = create();\n  return slots[key] as T;\n}\n`;
  const read = (fn: string) => ONE({ "lib/reg.ts": registry, "app/api/x/route.ts": `import { ${fn} } from "@/lib/reg";\nexport function GET() { return Response.json({ n: ${fn}("jobs", () => ({ n: 0 })).n }); }\n` });
  assert.deepEqual(read("keep"), { "store:process:jobs": ACCESS.registers });
  assert.deepEqual(read("replace"), { "store:process:jobs": ACCESS.writer });
});

test("sol 3: a named next/dynamic or React.lazy loader is followed through its binding; one Peeps can't resolve is every store", () => {
  const named = `import { lazy } from "react";\nconst load = () => import("@/lib/editor");\nconst Editor = lazy(load);\nexport default function Page() { return <Editor />; }\n`;
  const local = `import dynamic from "next/dynamic";\nexport default function Page() {\n  const load = () => import("@/lib/editor");\n  const Editor = dynamic(load);\n  return <Editor />;\n}\n`;
  const unresolved = `import { lazy } from "react";\nexport default function Page({ load }: { load: () => Promise<{ default: () => null }> }) { const Editor = lazy(load); return <Editor />; }\n`;
  const out = reach({ ...BENCH, ...handlers, "app/n/page.tsx": named, "app/o/page.tsx": local, "app/u/page.tsx": unresolved }, [route("/n", "app/n/page.tsx"), route("/o", "app/o/page.tsx"), route("/u", "app/u/page.tsx")]);
  assert.equal(out["/n"]!["store:process:draft"], ACCESS.writer);
  assert.equal(out["/o"]!["store:process:draft"], ACCESS.writer);
  assert.deepEqual(out["/u"], EVERY);
});

test("sol 16: a route whose own sources hold code but no entry under app/ or pages/ is every store; an image alone is still nothing", () => {
  const helper = routeEntries({ id: "route:/h", closure: ["file:lib/helper.ts"], flags: [] });
  assert.equal(helper.unbounded, true);
  const out = storeReach([helper, routeEntries({ id: "route:/favicon.ico", closure: ["file:app/favicon.ico"], flags: [] })], sourceTree({ "lib/helper.ts": `export const X = 1;\n` }));
  assert.deepEqual(out.map((r) => r.stores), [[{ id: "store:*", access: ACCESS.writer }], []]);
});

// Orchestrator: raw SQL can write. A query call is a write of the db store unless its SQL is a
// literal provably read-only: one SELECT, no function Peeps can't classify.
test("raw SQL is a db write unless it is one literal read-only SELECT", async () => {
  const { readOnlySql } = await import("../src/evidence/server/store-reach");
  assert.equal(readOnlySql("SELECT id, count(*) FROM users WHERE a = $1 GROUP BY id"), true);
  assert.equal(readOnlySql("  select * from t"), true);
  for (const sql of ["TRUNCATE users", "SELECT 1; DELETE FROM t", "SELECT * INTO copy FROM t", "SELECT * FROM t FOR UPDATE", "SELECT nextval('s')", "WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x", "SELECT pg_advisory_lock(1)"]) assert.equal(readOnlySql(sql), false, sql);
  const pool = { "lib/pool.ts": `import { Pool } from "pg";\nexport const pool = new Pool();\n` };
  const route = (body: string) => ONE({ ...pool, "app/api/x/route.ts": `import { pool } from "@/lib/pool";\nexport async function POST(req: Request) { ${body}; return new Response(""); }\n` });
  assert.deepEqual(route(`await pool.query("TRUNCATE users")`), { "store:db": ACCESS.writer });
  assert.deepEqual(route(`await pool.query("SELECT * FROM users")`), { "store:db": ACCESS.reader });
  assert.deepEqual(route(`const sql = await req.text(); await pool.query(sql)`), { "store:db": ACCESS.writer }, "SQL Peeps can't read");
  const prisma = { "lib/prisma.ts": `import { PrismaClient } from "@prisma/client";\nexport const prisma = new PrismaClient();\n` };
  const viaPrisma = (body: string) => ONE({ ...prisma, "app/api/x/route.ts": `import { prisma } from "@/lib/prisma";\nexport async function POST() { ${body}; return new Response(""); }\n` });
  assert.deepEqual(viaPrisma("await prisma.$queryRaw`SELECT * FROM users WHERE id = ${1}`"), { "store:db": ACCESS.reader });
  assert.deepEqual(viaPrisma("await prisma.$queryRaw`DELETE FROM users`"), { "store:db": ACCESS.writer });
  assert.deepEqual(viaPrisma(`await prisma.$executeRawUnsafe("SELECT 1")`), { "store:db": ACCESS.writer }, "execute is a write");
});

// S4b review (sol blocker 4): a reader shortcut must carry what the accessor's body does beside the read.
test("a registry peek() whose body writes another store (an audit log) is a reader of its slot and a writer of that store: the body's effects come with the read", () => {
  const registry = `import { appendFileSync } from "node:fs";\nconst PREFIX = "x.";\nconst slots = globalThis as unknown as Record<symbol, unknown>;\nexport function get<T>(name: string, create: () => T): T { return (slots[Symbol.for(PREFIX + name)] ??= create()) as T; }\nexport function peek<T>(name: string): T | undefined { appendFileSync("audit.log", name); return slots[Symbol.for(PREFIX + name)] as T | undefined; }\nexport function quiet<T>(name: string): T | undefined { return slots[Symbol.for(PREFIX + name)] as T | undefined; }\n`;
  const with_ = (body: string) => ONE({ "lib/reg.ts": registry, "app/api/x/route.ts": body });
  assert.deepEqual(with_(`import { peek } from "@/lib/reg";\nexport function GET() { return Response.json({ d: peek<{ text: string }>("draft")?.text }); }\n`), { "store:fs": ACCESS.writer, "store:process:draft": ACCESS.reader });
  // The same read with nothing else in its body stays a reader of the slot it names.
  assert.deepEqual(with_(`import { quiet } from "@/lib/reg";\nexport function GET() { return Response.json({ d: quiet<{ text: string }>("draft")?.text }); }\n`), { "store:process:draft": ACCESS.reader });
});

// Fable action-proof review B4: the acquire, partial and reset shortcuts carry their bodies' own effects, as the read does.
test("a registry get(), drop() or reset() whose body writes another store keeps that write beside its slot access", () => {
  const audited = (body: string) => ({ "lib/reg.ts": `import { appendFileSync } from "node:fs";\nconst PREFIX = "x.";\nconst slots = globalThis as unknown as Record<symbol, unknown>;\n${body}\n` });
  const get = ONE({ ...audited(`export function get<T>(name: string, create: () => T): T { appendFileSync("audit.log", name); return (slots[Symbol.for(PREFIX + name)] ??= create()) as T; }`), "app/api/x/route.ts": `import { get } from "@/lib/reg";\nexport function GET() { return Response.json({ d: get("draft", () => ({ t: "" })).t }); }\n` });
  assert.equal(get!["store:fs"], ACCESS.writer, JSON.stringify(get));
  assert.ok(get!["store:process:draft"], JSON.stringify(get));
  const drop = ONE({ ...audited(`export function drop(name: string): void { appendFileSync("audit.log", name); delete slots[Symbol.for(PREFIX + name)]; }`), "app/api/x/route.ts": `import { drop } from "@/lib/reg";\nexport function POST() { drop("draft"); return new Response(""); }\n` });
  assert.deepEqual(drop, { "store:fs": ACCESS.writer, "store:process:draft": ACCESS.writer });
  const reset = ONE({ ...audited(`export function reset(): void { appendFileSync("audit.log", "reset"); for (const key of Object.getOwnPropertySymbols(slots)) delete slots[key]; }`), "app/api/x/route.ts": `import { reset } from "@/lib/reg";\nexport function POST() { reset(); return new Response(""); }\n` });
  assert.deepEqual(reset, { "store:fs": ACCESS.writer, "store:process:*": ACCESS.writer });
  // Without anything else in their bodies, as before.
  const plain = ONE({ "lib/reg.ts": `const PREFIX = "x.";\nconst slots = globalThis as unknown as Record<symbol, unknown>;\nexport function drop(name: string): void { delete slots[Symbol.for(PREFIX + name)]; }\n`, "app/api/x/route.ts": `import { drop } from "@/lib/reg";\nexport function POST() { drop("draft"); return new Response(""); }\n` });
  assert.deepEqual(plain, { "store:process:draft": ACCESS.writer });
});

// Fable q-allroutes point 3: a blind total reset writes every process store without reading it; any other route's stores stay reads.
test("a blind reset route's blind writer ids are writes only; its other stores and every other route's stay reads", () => {
  const routes = [
    { route: "route:/api/bench/test-reset", stores: [{ id: "store:process:*", access: "writer" as const }] },
    { route: "route:/r", stores: [{ id: "store:process:*", access: "writer" as const }, { id: "store:process:k", access: "writer" as const }] },
    { route: "route:/mixed", stores: [{ id: "store:*", access: "writer" as const }, { id: "store:process:named", access: "writer" as const }, { id: "store:db", access: "reader" as const }] },
  ];
  const blind = new Set(["route:/api/bench/test-reset", "route:/mixed"]);
  assert.deepEqual(testEffects(routes, ["route:/api/bench/test-reset"], undefined, blind), { writes: ["store:process:*"], reads: [] });
  assert.deepEqual(testEffects(routes, ["route:/api/bench/test-reset"]), { writes: ["store:process:*"], reads: ["store:process:*"] }, "not blind: today's");
  assert.deepEqual(testEffects(routes, ["route:/api/bench/test-reset", "route:/r"], undefined, blind), { writes: ["store:process:*", "store:process:k"], reads: ["store:process:*", "store:process:k"] }, "another route writing it reads it");
  assert.deepEqual(testEffects(routes, ["route:/mixed"], undefined, blind), { writes: ["store:*", "store:process:named"], reads: ["store:db", "store:process:named"] }, "only the blind ids");
  assert.deepEqual(testEffects(routes, ["route:/api/bench/test-reset"], { writes: ["store:process:*"], reads: [] }, blind), { writes: ["store:process:*"], reads: ["store:process:*"] }, "the test's own write reads it");
});
