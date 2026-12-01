/**
 * What each test can observe (PQA-3201 A5, FINAL §3.2): its seeds, closed over the app's
 * free and interaction edges to a fixed point, or all routes with a named cause.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { testBounds, type TestBoundResult } from "../src/footprint/test-bound";

const FIXTURES = `import { test as base, expect } from "@playwright/test";
export { expect };
export const test = base.extend<{ freshState: void }>({
  freshState: [
    async ({ request }, use) => {
      const res = await request.post("/api/bench/test-reset");
      await use();
    },
    { auto: true },
  ],
});
`;

/** A small app: leaf challenge pages, a shell with a mount fetch, a form, redirects and a router push. */
const APP: Record<string, string> = {
  "app/layout.tsx": "export default function L({ children }) { return children; }\n",
  "app/api/bench/test-reset/route.ts": "export async function POST() { return Response.json({ cleared: [] }); }\n",
  "app/c/selectors/order-approval/page.tsx": "export default function P() { return <button>Approve order</button>; }\n",
  "app/c/timing/fleet-status/page.tsx": "export default async function P() { return <p>fleet</p>; }\n",
  "app/c/[id]/page.tsx": "export default function P() { return null; }\n",
  "app/x/page.tsx": "export default function P() { return null; }\n",
  "app/pick/page.tsx": 'import Link from "next/link";\nexport default function P({ a }) { return a ? <Link href="/c/a">A</Link> : <a href="/c/b">B</a>; }\n',
  "app/shell/page.tsx": 'import { KeysTable } from "./keys-table";\nexport default function P() { return <KeysTable initial={null} />; }\n',
  "app/shell/keys-table.tsx": '"use client";\nimport { useEffect } from "react";\nexport function KeysTable({ initial }) { useEffect(() => { if (initial === null) fetch("/c/cleanup/revoke-key/keys"); }, []); return null; }\n',
  "app/c/cleanup/revoke-key/keys/route.ts": "export async function GET() { return Response.json([]); }\n",
  "app/form/page.tsx": 'export default function P() { return <form action="/api/save"><input /></form>; }\n',
  "app/api/save/route.ts": 'import { redirect } from "next/navigation";\nexport async function POST() { redirect("/done"); }\n',
  "app/done/page.tsx": "export default function P() { return null; }\n",
  "app/nav/page.tsx": '"use client";\nimport { useRouter } from "next/navigation";\nexport default function P() { const router = useRouter(); return <button onClick={() => router.push("/x")} />; }\n',
  "app/prefetched/page.tsx": 'import Link from "next/link";\nexport default function P() { return <Link href="/shell">shell</Link>; }\n',
  "app/raw/route.ts": 'import { NextResponse } from "next/server";\nexport async function GET(req) { return NextResponse.redirect(new URL("/done", req.url)); }\n',
};

function run(specs: Record<string, string>, app: Record<string, string> = {}): Map<string, TestBoundResult> {
  const tree: Record<string, string> = { ...APP, ...app, "bench-tests/fixtures.ts": FIXTURES, ...specs };
  const read = (file: string) => {
    const text = tree[file];
    if (text === undefined) throw new Error(`ENOENT ${file}`);
    return text;
  };
  const results = testBounds({ files: Object.keys(tree), read, specs: Object.keys(specs), appRoots: [""] });
  return new Map(results.map((r) => [r.title, r]));
}

const spec = (body: string) => `import { test, expect } from "./fixtures";\n${body}\n`;

const routesOf = (r: TestBoundResult | undefined) => {
  assert.ok(r, "test found");
  assert.equal(r!.bound.state, "verified", JSON.stringify(r!.bound));
  return r!.bound.state === "verified" ? r!.bound.routes : [];
};

test("a const goto (challenges.spec.ts:14-17) bounds the page it opens, with the auto fixture's reset", () => {
  const got = run({
    "bench-tests/a.spec.ts": spec(`test.describe("1", () => {
  const url = "/c/selectors/order-approval";
  test("baseline", async ({ page }) => { await page.goto(url); });
  test("drift", async ({ page }) => { await page.goto(\`\${url}?v=role-stripped\`); });
});`),
  });
  assert.deepEqual(routesOf(got.get("baseline")), ["/api/bench/test-reset", "/c/selectors/order-approval"]);
  assert.deepEqual(routesOf(got.get("drift")), routesOf(got.get("baseline")));
});

test("${base}/x with a const base reads the path; a base from the environment keeps only the path too", () => {
  const got = run({
    "bench-tests/b.spec.ts": spec(`const base = "http://localhost:3200";
test("const base", async ({ page }) => { await page.goto(\`\${base}/x\`); });
test("env base", async ({ page }) => { await page.goto(\`\${process.env.BENCH_URL}/x\`); });`),
  });
  assert.ok(routesOf(got.get("const base")).includes("/x"));
  assert.ok(routesOf(got.get("env base")).includes("/x"));
});

test("the untaken /A-or-/B link: both targets are in the bound whichever branch ran", () => {
  const routes = routesOf(run({ "bench-tests/c.spec.ts": spec(`test("pick", async ({ page }) => { await page.goto("/pick"); });`) }).get("pick"));
  assert.ok(routes.includes("/pick") && routes.includes("/c/:id"), routes.join(", "));
});

test("the Shell's mount fetch (keys-table.tsx) is observed by a test that never clicks", () => {
  const routes = routesOf(run({ "bench-tests/d.spec.ts": spec(`test("shell", async ({ page }) => { await page.goto("/shell"); });`) }).get("shell"));
  assert.ok(routes.includes("/c/cleanup/revoke-key/keys"), routes.join(", "));
});

test("fill plus requestSubmit: the form's action and its redirect are in the bound with no click", () => {
  const routes = routesOf(
    run({ "bench-tests/e.spec.ts": spec(`test("form", async ({ page }) => { await page.goto("/form"); await page.fill("input", "x"); });`) }).get("form"),
  );
  assert.ok(routes.includes("/api/save") && routes.includes("/done"), routes.join(", "));
});

test("router.push and redirect() are edges", () => {
  const got = run({ "bench-tests/f.spec.ts": spec(`test("nav", async ({ page }) => { await page.goto("/nav"); });`) });
  assert.ok(routesOf(got.get("nav")).includes("/x"));
});

test("a linked page's server work is in the bound, and with the full closure its links and mount fetches too", () => {
  const routes = routesOf(run({ "bench-tests/g.spec.ts": spec(`test("pre", async ({ page }) => { await page.goto("/prefetched"); });`) }).get("pre"));
  assert.ok(routes.includes("/shell") && routes.includes("/c/cleanup/revoke-key/keys"), routes.join(", "));
});

test("raw HTTP reads HTML as text: no links or mount fetches; it follows redirects unless maxRedirects is 0", () => {
  const got = run({
    "bench-tests/h.spec.ts": spec(`test("text", async ({ request }) => { await request.get("/prefetched"); });
test("follow", async ({ request }) => { await request.get("/raw"); });
test("stop", async ({ request }) => { await request.get("/raw", { maxRedirects: 0 }); });`),
  });
  assert.deepEqual(routesOf(got.get("text")), ["/api/bench/test-reset", "/prefetched"]);
  assert.ok(routesOf(got.get("follow")).includes("/done"));
  assert.ok(!routesOf(got.get("stop")).includes("/done"));
});

test("read-only DOM evaluates are recognised (challenges.spec.ts:1845-1850, :2016-2026)", () => {
  const got = run({
    "bench-tests/i.spec.ts": spec(`test("order", async ({ page }) => {
  await page.goto("/x");
  const ok = await page.evaluate(() => { const a = document.querySelector("#a"); const b = document.querySelector("#b"); return !!a && !!b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0; });
});
test("size", async ({ page }) => {
  await page.goto("/x");
  const n = await page.evaluate(() => Array.from(document.querySelectorAll("li")).map((li) => li.outerHTML.length + li.children.length + (li.textContent ?? "").length));
});`),
  });
  assert.ok(routesOf(got.get("order")).includes("/x"));
  assert.ok(routesOf(got.get("size")).includes("/x"));
});

test("an evaluate that can send a request, and addInitScript, page.route and exposeFunction, make the test all-routes (script)", () => {
  const got = run({
    "bench-tests/j.spec.ts": spec(`test("image", async ({ page }) => { await page.goto("/x"); await page.evaluate(() => { new Image().src = "/c/a"; }); });
test("init", async ({ page }) => { await page.addInitScript(() => {}); await page.goto("/x"); });
test("route", async ({ page }) => { await page.route("**/*", (r) => r.continue()); await page.goto("/x"); });
test("expose", async ({ page }) => { await page.exposeFunction("f", () => 1); await page.goto("/x"); });`),
  });
  for (const title of ["image", "init", "route", "expose"]) assert.deepEqual(got.get(title)?.bound, { state: "all_routes", cause: "script" }, title);
});

test("an address the scanner can't read is all-routes (address); one from a response is all-routes (response)", () => {
  const got = run({
    "bench-tests/k.spec.ts": spec(`test("computed", async ({ page }) => { await page.goto(pick()); });
test("from a response", async ({ page, request }) => { const res = await request.post("/api/save"); const { link } = await res.json(); await page.goto(link); });`),
  });
  assert.deepEqual(got.get("computed")?.bound, { state: "all_routes", cause: "address" });
  assert.deepEqual(got.get("from a response")?.bound, { state: "all_routes", cause: "response" });
});

test("parameterised cases: a loop over a const list bounds each test by every value it can take", () => {
  const got = run({
    "bench-tests/l.spec.ts": spec(`const CASES = [{ id: "timing/fleet-status", name: "fleet" }, { id: "selectors/order-approval", name: "order" }];
for (const c of CASES) {
  test(\`case \${c.name}\`, async ({ page }) => { await page.goto(\`/c/\${c.id}\`); });
}`),
  });
  const routes = routesOf(got.get("case ${c.name}"));
  assert.ok(routes.includes("/c/timing/fleet-status") && routes.includes("/c/selectors/order-approval"), routes.join(", "));
});

test("a helper in the spec file, called with a literal, is followed", () => {
  const got = run({
    "bench-tests/m.spec.ts": spec(`async function open(page, path) { await page.goto(path); }
test("helper", async ({ page }) => { await open(page, "/x"); });`),
  });
  assert.ok(routesOf(got.get("helper")).includes("/x"));
});

test("an app link the scanner can't read makes the tests that reach it all-routes (address)", () => {
  const got = run(
    { "bench-tests/n.spec.ts": spec(`test("opaque", async ({ page }) => { await page.goto("/opaque"); });`) },
    { "app/opaque/page.tsx": 'import Link from "next/link";\nexport default function P({ to }) { return <Link href={to}>?</Link>; }\n' },
  );
  assert.deepEqual(got.get("opaque")?.bound, { state: "all_routes", cause: "address" });
});

test("a link to ?step=2 or #top stays on its page: no edge, and not unread", () => {
  const got = run(
    { "bench-tests/o.spec.ts": spec(`test("steps", async ({ page }) => { await page.goto("/steps"); });`) },
    { "app/steps/page.tsx": 'import Link from "next/link";\nexport default function P({ n }) { return <><Link href={`?step=${n + 1}`}>Continue</Link><a href="#top">top</a></>; }\n' },
  );
  assert.deepEqual(routesOf(got.get("steps")), ["/api/bench/test-reset", "/steps"]);
});

test("an app address through module constants is inlined: ${origin}${BASE_PATH}/sign-in reads /c/auth/sign-in", () => {
  const got = run(
    { "bench-tests/p.spec.ts": spec(`test("verify", async ({ request }) => { await request.get("/verify"); });`) },
    {
      "app/verify/route.ts": 'import { NextResponse } from "next/server";\nconst BASE_PATH = "/c/auth";\nexport async function GET(req) { const origin = new URL(req.url).origin; return NextResponse.redirect(`${origin}${BASE_PATH}/sign-in`, 303); }\n',
      "app/c/auth/sign-in/page.tsx": "export default function P() { return null; }\n",
    },
  );
  assert.ok(routesOf(got.get("verify")).includes("/c/auth/sign-in"));
});
