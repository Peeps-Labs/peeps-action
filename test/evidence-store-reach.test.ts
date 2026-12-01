/** Which stores each route reaches, and how, by the calls it makes (PQA-3201 A9). */
import { test } from "node:test";
import assert from "node:assert/strict";

import { ACCESS, callStores, joinAccess, storeReach, testEffects, type StoreReachRoute } from "../src/evidence/server/store-reach";
import { BENCH, route, sourceTree } from "./support/store-tree";

const reach = (files: Record<string, string>, routes: StoreReachRoute[]) => {
  const out = storeReach(routes, sourceTree(files));
  return Object.fromEntries(out.map((r) => [r.route, Object.fromEntries(r.stores.map((s) => [s.store, s.access]))]));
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
  assert.deepEqual(callStores(tree, "lib/variant-state.ts", "getTimeline"), { stores: [{ store: "store:process:variant-override", access: ACCESS.handle }], writesParams: [] });
  assert.deepEqual(callStores(tree, "lib/variant-state.ts", "setOverride"), { stores: [], writesParams: [0] });
  assert.deepEqual(callStores(tree, "lib/variant-state.ts", "getOverride"), { stores: [{ store: "store:process:variant-override", access: ACCESS.registers }], writesParams: [] });
  assert.deepEqual(callStores(tree, "lib/variant.ts", "numParam"), { stores: [], writesParams: [] });
  // The accessor itself hands out the store: the handle.
  assert.deepEqual(callStores(tree, "lib/variant-state.ts", "overrideStore"), { stores: [{ store: "store:process:variant-override", access: ACCESS.handle }], writesParams: [] });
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
  assert.deepEqual(testEffects(routes, ["/api/bench/test-reset", "/c/timing/fleet-status"]), { writes: ["store:process:*"], reads: [] });
  assert.deepEqual(testEffects(routes, ["/api/bench/test-reset", "/c/timing/dispatch-board", "/posts"]), { writes: ["store:process:*", "store:process:request-counters"], reads: ["store:cache"] });
  // A route the table doesn't hold is unbounded: every store.
  assert.deepEqual(testEffects(routes, ["/nowhere"]), { writes: ["store:*"], reads: [] });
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
