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

function run(specs: Record<string, string>, app: Record<string, string> = {}, extra: { ownHosts?: string[] } = {}): Map<string, TestBoundResult> {
  const tree: Record<string, string> = { ...APP, ...app, "bench-tests/fixtures.ts": FIXTURES, ...specs };
  const read = (file: string) => {
    const text = tree[file];
    if (text === undefined) throw new Error(`ENOENT ${file}`);
    return text;
  };
  const results = testBounds({ files: Object.keys(tree), read, specs: Object.keys(specs), appRoots: [""], ...extra });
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

test("${base}/x with a const base reads the path; a base from the environment is no proven origin: all-routes (review A5-2)", () => {
  const got = run({
    "bench-tests/b.spec.ts": spec(`const base = "http://localhost:3200";
test("const base", async ({ page }) => { await page.goto(\`\${base}/x\`); });
test("env base", async ({ page }) => { await page.goto(\`\${process.env.BENCH_URL}/x\`); });`),
  });
  assert.ok(routesOf(got.get("const base")).includes("/x"));
  assert.deepEqual(got.get("env base")?.bound, { state: "all_routes", cause: "address" });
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

// ---------------------------------------------------------------------------
// Review fixes (review-a456-opus A5-*, review-a456-sol 1-7): every probe is a test.
// ---------------------------------------------------------------------------

const causeOf = (r: TestBoundResult | undefined) => {
  assert.ok(r, "test found");
  const b = r!.bound;
  return b.state === "all_routes" ? b.cause : b.state === "verified" ? `verified: ${b.routes.join(", ")}` : b.cause;
};

test("A5-1: a helper imported from another module is followed with its arguments bound", () => {
  const got = run({
    "bench-tests/helpers.ts": `export async function open(page, path) { await page.goto(path); }\nexport const post = async (request, path) => request.post(path);\n`,
    "bench-tests/q1.spec.ts": spec(`import { open, post } from "./helpers";
test("imported fn", async ({ page }) => { await open(page, "/x"); });
test("imported arrow", async ({ request }) => { await post(request, "/api/save"); });`),
  });
  assert.ok(routesOf(got.get("imported fn")).includes("/x"));
  assert.ok(routesOf(got.get("imported arrow")).includes("/api/save"));
});

test("A5-1: a helper declared after the test that calls it is followed (hoisting), its page.route included", () => {
  const got = run({
    "bench-tests/q2.spec.ts": spec(`test("late", async ({ page }) => { await open(page, "/x"); });
test("late route", async ({ page }) => { await mock(page); await page.goto("/x"); });
async function open(page, path) { await page.goto(path); }
async function mock(page) { await page.route("**/*", (r) => r.continue()); }`),
  });
  assert.ok(routesOf(got.get("late")).includes("/x"));
  assert.equal(causeOf(got.get("late route")), "script");
});

test("A5-1: a call the scanner can't follow that receives page, request, context or a value from them is all-routes (address)", () => {
  const got = run({
    "bench-tests/q3.spec.ts": spec(`import { LoginPage } from "./pages";
import { mystery } from "some-package";
test("page object", async ({ page }) => { await new LoginPage(page).open(); });
test("package helper", async ({ request }) => { await mystery(request); });
test("unknown page method", async ({ page }) => { await page.goto("/x"); await page.setContent("<img src=/c/a>"); });
test("script tag", async ({ page }) => { await page.goto("/x"); await page.addScriptTag({ url: "/c/a" }); });
test("ordinary interactions stay verified", async ({ page }) => { await page.goto("/x"); await page.getByRole("button").click(); await expect(page).toHaveURL("/x"); await page.waitForLoadState(); });`),
    "bench-tests/pages.ts": "export class LoginPage { constructor(page) { this.page = page; } async open() { await this.page.goto('/c/a'); } }\n",
  });
  for (const title of ["page object", "package helper", "unknown page method", "script tag"]) assert.equal(causeOf(got.get(title)), "address", title);
  assert.ok(routesOf(got.get("ordinary interactions stay verified")).includes("/x"));
});

test("A5-1: a request client under another binding is a requester: an alias, page.request, context.request, a new request context", () => {
  const got = run({
    "bench-tests/q4.spec.ts": spec(`test("alias", async ({ request }) => { const client = request; await client.get("/api/save"); });
test("page.request", async ({ page }) => { await page.request.post("/api/save"); });
test("new context", async ({ playwright, baseURL }) => { const r = await playwright.request.newContext({ baseURL }); await r.get("/api/save"); await r.dispose(); });
test("map get is no request", async ({ page }) => { const apiKeys = new Map(); apiKeys.get("k"); await page.goto("/x"); });`),
  });
  for (const title of ["alias", "page.request", "new context"]) assert.ok(routesOf(got.get(title)).includes("/api/save"), title);
  assert.deepEqual(routesOf(got.get("map get is no request")), ["/api/bench/test-reset", "/x"]);
});

test("A5-1: node:http and https requests are raw seeds, under aliases too (fresh-state.spec.ts heldPost)", () => {
  const got = run({
    "bench-tests/q5.spec.ts": spec(`import { request as httpRequest } from "node:http";
import https from "node:https";
function heldPost(url: string, body: string) {
  const req = httpRequest(url, { method: "POST" });
  req.write(body);
  return { finish() { req.end(); } };
}
test("held post", async ({ request, baseURL }) => { const save = heldPost(\`\${baseURL}/c/cleanup/revoke-key/keys\`, "x"); await save.finish(); });
test("https get", async ({ baseURL }) => { https.get(\`\${baseURL}/api/save\`); });`),
  });
  assert.ok(routesOf(got.get("held post")).includes("/c/cleanup/revoke-key/keys"));
  assert.ok(routesOf(got.get("https get")).includes("/api/save"));
});

test("A5-2: a leading value is stripped only when it is a proven origin (baseURL, URL.origin); ${page.url()}/edit or an env base is all-routes", () => {
  const got = run({
    "bench-tests/q6.spec.ts": spec(`test("baseURL", async ({ page, baseURL }) => { await page.goto(\`\${baseURL}/x\`); });
test("origin", async ({ page }) => { await page.goto(\`\${new URL(page.url()).origin}/x\`); });
test("page url", async ({ page }) => { await page.goto("/x"); await page.goto(\`\${page.url()}/edit\`); });
test("pathname", async ({ page }) => { await page.goto("/x"); await page.goto(\`\${new URL(page.url()).pathname}/edit\`); });
test("env base", async ({ page }) => { await page.goto(\`\${process.env.BENCH_URL}/x\`); });`),
  });
  assert.ok(routesOf(got.get("baseURL")).includes("/x"));
  assert.ok(routesOf(got.get("origin")).includes("/x"));
  for (const title of ["page url", "pathname", "env base"]) assert.equal(causeOf(got.get(title)), "address", title);
});

test("A5-2: an app address after a value that isn't a proven origin may carry a path prefix: both the bare path and any prefix are edges", () => {
  const got = run(
    { "bench-tests/q7.spec.ts": spec(`test("prefixed", async ({ page }) => { await page.goto("/prefixed"); });`) },
    {
      "app/prefixed/page.tsx": 'import Link from "next/link";\nexport default function P({ pathname }) { return <Link href={`${pathname}/settings`}>s</Link>; }\n',
      "app/c/[id]/settings/page.tsx": "export default function P() { return null; }\n",
      "app/settings/page.tsx": "export default function P() { return null; }\n",
    },
  );
  const routes = routesOf(got.get("prefixed"));
  assert.ok(routes.includes("/settings") && routes.includes("/c/:id/settings"), routes.join(", "));
});

test("A5-3: a reassigned let keeps every value it can take; a compound update is unknown", () => {
  const got = run({
    "bench-tests/q8.spec.ts": spec(`test("let", async ({ page }) => { let url = "/x"; if (Math.random() > 2) url = "/done"; await page.goto(url); });
let shared = "/x";
test.beforeAll(() => { shared = "/done"; });
test("let in hook", async ({ page }) => { await page.goto(shared); });
test("compound", async ({ page }) => { let url = "/c"; url += "/a"; await page.goto(url); });
test("object write", async ({ page }) => { const body = { link: "/x" }; body.link = pick(); await page.goto(body.link); });`),
  });
  for (const title of ["let", "let in hook"]) {
    const routes = routesOf(got.get(title));
    assert.ok(routes.includes("/x") && routes.includes("/done"), `${title}: ${routes.join(", ")}`);
  }
  assert.equal(causeOf(got.get("compound")), "address");
  assert.equal(causeOf(got.get("object write")), "address");
});

test("A5-4: more values than the cap is all-routes (address), never the first 64", () => {
  const list = Array.from({ length: 65 }, (_, i) => `"/c/p${i}"`).join(", ");
  const got = run({
    "bench-tests/q9.spec.ts": spec(`const PATHS = [${list}];
for (const p of PATHS) test(\`each \${p}\`, async ({ page }) => { await page.goto(p); });
test("template product", async ({ page }) => { for (const p of PATHS) await page.goto(\`\${p}/x\`); });`),
  });
  assert.equal(causeOf(got.get("each ${p}")), "address");
});

test("A5-5: a raw request follows its route's server-side requests, and an unread redirect is all-routes when redirects are followed", () => {
  const got = run(
    {
      "bench-tests/q10.spec.ts": spec(`test("server fetch", async ({ request }) => { await request.get("/api/relay"); });
test("unread redirect", async ({ request }) => { await request.get("/api/r"); });
test("unread redirect, not followed", async ({ request }) => { await request.get("/api/r", { maxRedirects: 0 }); });
test("spread overrides zero", async ({ request }) => { const opts = { maxRedirects: 5 }; await request.get("/raw", { maxRedirects: 0, ...opts }); });
test("later property overrides zero", async ({ request }) => { await request.get("/raw", { maxRedirects: 0, maxRedirects: 3 }); });`),
    },
    {
      "app/api/relay/route.ts": 'export async function GET() { const r = await fetch("/c/cleanup/revoke-key/keys"); return Response.json(await r.json()); }\n',
      "app/api/r/route.ts": 'import { NextResponse } from "next/server";\nexport async function GET() { return NextResponse.redirect(getUnknownTarget()); }\n',
    },
  );
  assert.ok(routesOf(got.get("server fetch")).includes("/c/cleanup/revoke-key/keys"));
  assert.equal(causeOf(got.get("unread redirect")), "address");
  assert.ok(routesOf(got.get("unread redirect, not followed")).includes("/api/r"));
  assert.ok(routesOf(got.get("spread overrides zero")).includes("/done"));
  assert.ok(routesOf(got.get("later property overrides zero")).includes("/done"));
});

test("A5-6: + with a value from a response is all-routes (response); with an unknown operand, address", () => {
  const got = run({
    "bench-tests/q11.spec.ts": spec(`test("response plus", async ({ page, request }) => { const data = await (await request.get("/api/save")).json(); await page.goto("/c/" + data.id); });
test("unknown plus", async ({ page }) => { await page.goto("/c/" + pick()); });`),
  });
  assert.equal(causeOf(got.get("response plus")), "response");
  assert.equal(causeOf(got.get("unknown plus")), "address");
});

test("A5-7: an evaluate with element access or import() is not read-only (script); $eval's callback, not its selector, is read", () => {
  const got = run({
    "bench-tests/q12.spec.ts": spec(`test("element submit", async ({ page }) => { await page.goto("/x"); await page.evaluate(() => { document.querySelector("form")["requestSubmit"](); }); });
test("element click", async ({ page }) => { await page.goto("/x"); await page.evaluate(() => { const a = document.querySelector("a"); a["click"](); }); });
test("import", async ({ page }) => { await page.goto("/x"); await page.evaluate(() => import("/api/save")); });
test("numeric index", async ({ page }) => { await page.goto("/x"); await page.evaluate(() => document.querySelectorAll("li")[0].textContent); });
test("$eval", async ({ page }) => { await page.goto("/x"); await page.$eval("#a", (el) => el.textContent); });`),
  });
  for (const title of ["element submit", "element click", "import"]) assert.equal(causeOf(got.get(title)), "script", title);
  assert.ok(routesOf(got.get("numeric index")).includes("/x"));
  assert.ok(routesOf(got.get("$eval")).includes("/x"));
});

test("A5-8: app navigation under other names and forms: a renamed router, a renamed Link, next/form, formAction, location, window.open, sendBeacon, EventSource, an axios instance, src", () => {
  const pages: Record<string, string> = {
    "app/e1/page.tsx": '"use client";\nimport { useRouter } from "next/navigation";\nexport default function P() { const nav = useRouter(); return <button onClick={() => nav.push("/c/a")} />; }\n',
    "app/e2/page.tsx": 'import NextLink from "next/link";\nexport default function P() { return <NextLink href="/c/a">a</NextLink>; }\n',
    "app/e3/page.tsx": 'import Form from "next/form";\nexport default function P() { return <Form action="/c/a"><input /></Form>; }\n',
    "app/e4/page.tsx": 'export default function P() { return <form><button formAction="/c/a" /></form>; }\n',
    "app/e5/page.tsx": '"use client";\nexport default function P() { return <button onClick={() => { location.href = "/c/a"; }} />; }\n',
    "app/e6/page.tsx": '"use client";\nexport default function P() { return <button onClick={() => window.location.assign("/c/a")} />; }\n',
    "app/e7/page.tsx": '"use client";\nexport default function P() { return <button onClick={() => window.open("/c/a")} />; }\n',
    "app/e8/page.tsx": '"use client";\nexport default function P() { return <button onClick={() => navigator.sendBeacon("/c/a")} />; }\n',
    "app/e9/page.tsx": '"use client";\nexport default function P() { const es = new EventSource("/c/a"); return null; }\n',
    "app/e10/page.tsx": '"use client";\nimport axios from "axios";\nconst api = axios.create({});\nexport default function P() { api.get("/c/a"); return null; }\n',
    "app/e11/page.tsx": 'export default function P() { return <img src="/c/a" />; }\n',
    "app/e12/page.tsx": 'import { redirect as go } from "next/navigation";\nexport default function P() { go("/c/a"); }\n',
  };
  const specs = Object.keys(pages).map((file) => `test("${file.split("/")[1]}", async ({ page }) => { await page.goto("/${file.split("/")[1]}"); });`).join("\n");
  const got = run({ "bench-tests/q13.spec.ts": spec(specs) }, pages);
  for (const file of Object.keys(pages)) {
    const name = file.split("/")[1]!;
    assert.ok(routesOf(got.get(name)).includes("/c/:id"), name);
  }
});

test("A5-8: an unread href, action, src or a JSX spread on a link, and an unread location write, are unresolved (address)", () => {
  const pages: Record<string, string> = {
    "app/u1/page.tsx": 'export default function P({ to }) { return <form action={to} />; }\n',
    "app/u2/page.tsx": 'import Link from "next/link";\nexport default function P(props) { return <Link {...props}>x</Link>; }\n',
    "app/u3/page.tsx": '"use client";\nexport default function P({ to }) { return <button onClick={() => { window.location.href = to; }} />; }\n',
    "app/u4/page.tsx": 'export default function P({ to }) { return <iframe src={to} />; }\n',
  };
  const specs = Object.keys(pages).map((file) => `test("${file.split("/")[1]}", async ({ page }) => { await page.goto("/${file.split("/")[1]}"); });`).join("\n");
  const got = run({ "bench-tests/q14.spec.ts": spec(specs) }, pages);
  for (const file of Object.keys(pages)) assert.equal(causeOf(got.get(file.split("/")[1]!)), "address", file);
});

test("A5-8: a segment's loading, error, not-found and default files and its parallel @slot pages render with the page", () => {
  const got = run(
    { "bench-tests/q15.spec.ts": spec(`test("seg", async ({ page }) => { await page.goto("/seg"); });`) },
    {
      "app/seg/page.tsx": "export default function P() { return null; }\n",
      "app/seg/loading.tsx": 'import Link from "next/link";\nexport default function L() { return <Link href="/c/loading">l</Link>; }\n',
      "app/seg/error.tsx": '"use client";\nimport Link from "next/link";\nexport default function E() { return <Link href="/x">e</Link>; }\n',
      "app/seg/not-found.tsx": 'import Link from "next/link";\nexport default function N() { return <Link href="/done">n</Link>; }\n',
      "app/seg/@side/page.tsx": 'import Link from "next/link";\nexport default function S() { return <Link href="/form">s</Link>; }\n',
      "app/seg/@side/default.tsx": 'import Link from "next/link";\nexport default function D() { return <Link href="/pick">d</Link>; }\n',
    },
  );
  const routes = routesOf(got.get("seg"));
  for (const r of ["/c/:id", "/x", "/done", "/form", "/pick"]) assert.ok(routes.includes(r), `${r} in ${routes.join(", ")}`);
});

test("A5-9: Pages Router entries are routes with edges, _app's included; a browser seed matching no route is all-routes unless it is a public file", () => {
  const got = run(
    {
      "bench-tests/q16.spec.ts": spec(`test("pages", async ({ page }) => { await page.goto("/old"); });
test("pages api", async ({ request }) => { await request.get("/api/legacy"); });
test("no route", async ({ page }) => { await page.goto("/nowhere"); });
test("public file", async ({ page }) => { await page.goto("/robots.txt"); });`),
    },
    {
      "pages/old.tsx": 'import Link from "next/link";\nexport default function Old() { return <Link href="/x">x</Link>; }\n',
      "pages/_app.tsx": 'import Link from "next/link";\nexport default function App({ Component }) { return <><Link href="/done">d</Link><Component /></>; }\n',
      "pages/api/legacy.ts": 'export default function handler(req, res) { res.redirect("/form"); }\n',
      "public/robots.txt": "User-agent: *\n",
    },
  );
  const old = routesOf(got.get("pages"));
  assert.ok(old.includes("/old") && old.includes("/x") && old.includes("/done"), old.join(", "));
  assert.ok(routesOf(got.get("pages api")).includes("/api/legacy"));
  assert.equal(causeOf(got.get("no route")), "address");
  assert.ok(routesOf(got.get("public file")).includes("/robots.txt"));
});

// Coordinator, after the Fable final review: a path no route serves is the not-found record's, as route-closure records it
// (App `/_not-found`, else a Pages `/404`, else `/_error`), so the bound names a record; with none the literal path stays and
// the server reads it as unbounded. A `/_next/data/<buildId>/<path>.json` request runs the page's data handler: the page's route.
test("a request to a path no route serves binds the not-found record when the app has one, the literal path otherwise; a /_next/data request is its page's", () => {
  const got = run(
    {
      "bench-tests/q17.spec.ts": spec(`test("api nowhere", async ({ request }) => { await request.get("/nowhere"); });
test("data", async ({ request }) => { await request.get("/_next/data/abc123/old.json"); });
test("data index", async ({ request }) => { await request.get("/_next/data/abc123/index.json"); });
test("data unread", async ({ request }) => { await request.get(\`/_next/data/\${id}\`); });
test("public file", async ({ request }) => { await request.get("/robots.txt"); });`),
    },
    { "pages/old.tsx": "export default function Old() { return null; }\n", "pages/index.tsx": "export default function Home() { return null; }\n", "public/robots.txt": "User-agent: *\n" },
  );
  assert.deepEqual(routesOf(got.get("api nowhere")), ["/_not-found", "/api/bench/test-reset"], "the App Router's not-found record");
  assert.deepEqual(routesOf(got.get("data")), ["/api/bench/test-reset", "/old"]);
  assert.deepEqual(routesOf(got.get("data index")), ["/", "/api/bench/test-reset"]);
  assert.equal(causeOf(got.get("data unread")), "address", "a data request whose page can't be read");
  assert.deepEqual(routesOf(got.get("public file")), ["/api/bench/test-reset", "/robots.txt"], "a public file is itself");
  // Pages Router only: a 404 page with code, else _error, else the literal path (no record: the server reads it as unbounded).
  const pagesOnly = (extra: Record<string, string>) => {
    const tree: Record<string, string> = { ...extra, "pages/old.tsx": "export default function Old() { return null; }\n", "a.spec.ts": 'import { test } from "@playwright/test";\ntest("a", async ({ request }) => { await request.get("/nowhere"); });\n' };
    const [result] = testBounds({ files: Object.keys(tree), read: (f) => tree[f]!, specs: ["a.spec.ts"], appRoots: [""] });
    return result!.bound.state === "verified" ? result!.bound.routes : result!.bound;
  };
  assert.deepEqual(pagesOnly({ "pages/404.tsx": "export default function NF() { return null; }\n", "pages/_error.tsx": "export default function E() { return null; }\n" }), ["/404"]);
  assert.deepEqual(pagesOnly({ "pages/_error.tsx": "export default function E() { return null; }\n" }), ["/_error"]);
  assert.deepEqual(pagesOnly({}), ["/nowhere"]);
});

// Fable re-check B4: the not-found mapping may replace only a path the source graph is complete for. Metadata routes
// (robots, sitemap, manifest, favicon, icons, social images) are entries at the URL Next serves them; a path whose last
// segment has a file extension (a sitemap's generated `/sitemap/0.xml`) keeps its literal path, as d210dc5 bound it.
test("a metadata route binds as itself (robots.txt, sitemap.xml, manifest, icons, social images, a page's link to robots.txt); a generated sitemap entry or any path with an extension keeps its literal path", () => {
  const metadata = {
    "app/robots.ts": "export default function robots() { return { rules: [] }; }\n",
    "app/sitemap.ts": "export async function generateSitemaps() { return [{ id: 0 }]; }\nexport default function sitemap() { return []; }\n",
    "app/manifest.ts": "export default function manifest() { return { name: \"x\" }; }\n",
    "app/opengraph-image.tsx": "export default function Image() { return null; }\n",
    "app/icon.tsx": "export default function Icon() { return null; }\n",
    "app/favicon.ico": "ico",
    "app/page.tsx": 'export default function Home() { return <a href="/robots.txt">robots</a>; }\n',
  };
  const got = run(
    {
      "bench-tests/q18.spec.ts": spec(`test("robots", async ({ request }) => { await request.get("/robots.txt"); });
test("sitemap", async ({ request }) => { await request.get("/sitemap.xml"); });
test("manifest", async ({ request }) => { await request.get("/manifest.webmanifest"); });
test("images", async ({ request }) => { await request.get("/opengraph-image"); await request.get("/icon"); await request.get("/favicon.ico"); });
test("generated sitemap", async ({ request }) => { await request.get("/sitemap/0.xml"); });
test("report", async ({ request }) => { await request.get("/exports/report.csv"); });
test("home links robots", async ({ page }) => { await page.goto("/"); });`),
    },
    metadata,
  );
  const of = (title: string) => routesOf(got.get(title)).filter((r) => r !== "/api/bench/test-reset");
  assert.deepEqual(of("robots"), ["/robots.txt"]);
  assert.deepEqual(of("sitemap"), ["/sitemap.xml"]);
  assert.deepEqual(of("manifest"), ["/manifest.webmanifest"]);
  assert.deepEqual(of("images"), ["/favicon.ico", "/icon", "/opengraph-image"]);
  assert.deepEqual(of("generated sitemap"), ["/sitemap/0.xml"], "an extension: the literal path, unbounded on the server");
  assert.deepEqual(of("report"), ["/exports/report.csv"]);
  assert.deepEqual(of("home links robots"), ["/", "/robots.txt"]);
  // Without the files, a path with an extension still keeps its literal path; one without goes to the not-found record.
  const bare = run({ "bench-tests/q19.spec.ts": spec(`test("robots", async ({ request }) => { await request.get("/robots.txt"); });
test("nowhere", async ({ request }) => { await request.get("/nowhere"); });`) });
  assert.deepEqual(routesOf(bare.get("robots")).filter((r) => r !== "/api/bench/test-reset"), ["/robots.txt"]);
  assert.deepEqual(routesOf(bare.get("nowhere")).filter((r) => r !== "/api/bench/test-reset"), ["/_not-found"]);
  // Fable check 3: only a metadata file under `app/` (not a `_private` or intercepting segment, robots/manifest/favicon at the root
  // only) the conventions can't place switches the mapping off; a component named icon.tsx elsewhere doesn't.
  const elsewhere = run({ "bench-tests/q20.spec.ts": spec(`test("nowhere", async ({ request }) => { await request.get("/nowhere"); });`) }, {
    "components/icon.tsx": "export function Icon() { return null; }\n",
    "lib/robots.ts": "export const robots = 1;\n",
    "app/_private/icon.tsx": "export default function Icon() { return null; }\n",
    "app/(.)photo/opengraph-image.tsx": "export default function Image() { return null; }\n",
    "app/blog/robots.ts": "export default function robots() { return {}; }\n",
  });
  assert.deepEqual(routesOf(elsewhere.get("nowhere")).filter((r) => r !== "/api/bench/test-reset"), ["/_not-found"]);
});

test("A5-10: fixtures through a re-export, a spec-local extend, module-level helpers, top-level hooks of a fixture module, and named hook callbacks", () => {
  const got = run({
    "bench-tests/fx-base.ts": `import { test as base } from "@playwright/test";
async function reset(request) { await request.post("/api/save"); }
export const test = base.extend({ clean: [async ({ request }, use) => { await reset(request); await use(); await reset(request); }, { auto: true }] });
test.beforeEach(async ({ page }) => { await page.goto("/done"); });
`,
    "bench-tests/fx-barrel.ts": `export { test } from "./fx-base";\n`,
    "bench-tests/q17.spec.ts": `import { test } from "./fx-barrel";
test("via barrel", async ({ page }) => { await page.goto("/x"); });
`,
    "bench-tests/q18.spec.ts": `import { test as base } from "@playwright/test";
const test = base.extend({ seeded: [async ({ request }, use) => { await request.post("/api/save"); await use(); }, { auto: true }] });
async function prepare({ page }) { await page.goto("/done"); }
test.beforeEach(prepare);
test("local extend", async ({ page }) => { await page.goto("/x"); });
`,
  });
  const barrel = routesOf(got.get("via barrel"));
  assert.ok(barrel.includes("/api/save") && barrel.includes("/done"), barrel.join(", "));
  const local = routesOf(got.get("local extend"));
  assert.ok(local.includes("/api/save") && local.includes("/done"), local.join(", "));
});

test("A5-10: global setup and teardown work is in every test's bound", () => {
  const tree: Record<string, string> = {
    ...APP,
    "bench-tests/fixtures.ts": FIXTURES,
    "global-setup.ts": 'import { request } from "@playwright/test";\nexport default async function setup() { const r = await request.newContext({ baseURL: "http://localhost:3000" }); await r.post("/api/save"); }\n',
    "bench-tests/q19.spec.ts": spec(`test("plain", async ({ page }) => { await page.goto("/x"); });`),
  };
  const read = (file: string) => {
    const text = tree[file];
    if (text === undefined) throw new Error(`ENOENT ${file}`);
    return text;
  };
  const [result] = testBounds({ files: Object.keys(tree), read, specs: ["bench-tests/q19.spec.ts"], appRoots: [""], globalSetups: ["global-setup.ts"] });
  assert.ok(routesOf(result).includes("/api/save"), JSON.stringify(result?.bound));
});

test("sol 7: a destructured loop declaration binds each property (shell.spec.ts:16), and the Shell's mount fetch is in each test's bound", () => {
  const got = run({
    "bench-tests/q20.spec.ts": spec(`const pages = [
  { url: "/shell", heading: "Shell" },
  { url: "/c/timing/fleet-status?p=0", heading: "Fleet status" },
];
test.describe("shell", () => {
  for (const { url, heading } of pages) {
    test(\`\${url} names "\${heading}"\`, async ({ page }) => { await page.goto(url); });
  }
});`),
  });
  const routes = routesOf(got.get('${url} names "${heading}"'));
  for (const r of ["/shell", "/c/cleanup/revoke-key/keys", "/c/timing/fleet-status"]) assert.ok(routes.includes(r), `${r} in ${routes.join(", ")}`);
});

test("an unread value in the query or fragment leaves the path readable (fleet-status.spec.ts isSlow); one in the path does not", () => {
  const got = run({
    "bench-tests/q21.spec.ts": spec(`const url = "/c/timing/fleet-status";
test("query", async ({ request }) => { const qs = new URLSearchParams(params()); await request.get(\`\${url}?\${qs}\`); });
test("plus query", async ({ request }) => { await request.get(url + "?" + params()); });
test("path", async ({ request }) => { await request.get(\`\${url}/\${params()}\`); });`),
  });
  assert.ok(routesOf(got.get("query")).includes("/c/timing/fleet-status"));
  assert.ok(routesOf(got.get("plus query")).includes("/c/timing/fleet-status"));
  assert.equal(causeOf(got.get("path")), "address");
});

test("the bounds request carries the suite's global setups and teardowns and its config, workspace-relative (review A5-10, A6-4 wiring)", () => {
  const { boundsRequestOf } = require("../src/report") as typeof import("../src/report");
  const env = { workspace: "/repo", workingDirectory: "/repo/apps/web" } as never;
  const list = { config: { configFile: "/repo/apps/web/playwright.config.ts", globalSetups: ["/repo/apps/web/setup.ts"], globalTeardowns: ["/repo/apps/web/teardown.ts"] }, suites: [] } as never;
  assert.deepEqual(boundsRequestOf(env, ["apps/web/e2e/a.spec.ts"], list, ["apps/web/e2e/a.spec.ts"]), {
    kind: "testBounds",
    root: "/repo",
    specs: ["apps/web/e2e/a.spec.ts"],
    appRoots: ["apps/web"],
    files: ["apps/web/e2e/a.spec.ts"],
    globalSetups: ["apps/web/setup.ts", "apps/web/teardown.ts"],
    config: "apps/web/playwright.config.ts",
  });
  // A --list that couldn't say every hook while the config has one: the setup's work is unknown, so every test is all-routes.
  const unread = { config: { configFile: "/repo/apps/web/playwright.config.ts", globalSetup: "/repo/apps/web/setup.ts" }, suites: [] } as never;
  assert.equal(boundsRequestOf(env, [], unread, []).globalSetups.length, 0);
  assert.equal(boundsRequestOf(env, [], unread, []).hooksUnread, true);
  // The app's own hosts, from the app-start's ready URL and each project's baseURL (review Fable final, non-blocking 5); none known, none sent.
  const named = { config: { configFile: "/repo/apps/web/playwright.config.ts", projects: [{ name: "a", use: { baseURL: "https://web.internal:8443/" } }, { name: "b" }] }, suites: [] } as never;
  const withApp = { workspace: "/repo", workingDirectory: "/repo/apps/web", app: { start: "next start", readyUrl: "http://app:3000/health", reset: null } } as never;
  assert.deepEqual(boundsRequestOf(withApp, [], named, []).ownHosts, ["app:3000", "web.internal:8443"]);
  assert.equal("ownHosts" in boundsRequestOf(env, [], list, []), false);
  const tree: Record<string, string> = { "app/x/page.tsx": "export default function P() { return null; }\n", "a.spec.ts": 'import { test } from "@playwright/test";\ntest("a", async ({ page }) => { await page.goto("/x"); });\n' };
  const [result] = testBounds({ files: Object.keys(tree), read: (f) => tree[f]!, specs: ["a.spec.ts"], appRoots: [""], hooksUnread: true });
  assert.deepEqual(result!.bound, { state: "all_routes", cause: "address" });
});

test("the committed dist/reach.js reads global setups and the config's headers for testBounds", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = require("node:fs") as typeof import("node:fs");
  const nodePath = require("node:path") as typeof import("node:path");
  const { runBundled } = require("../src/reach/process") as typeof import("../src/reach/process");
  const repo = mkdtempSync(nodePath.join(require("node:os").tmpdir(), "peeps-bounds-"));
  const tree: Record<string, string> = {
    "app/x/page.tsx": "export default function P() { return null; }\n",
    "app/api/save/route.ts": "export async function POST() { return Response.json({}); }\n",
    "setup.ts": 'import { request } from "@playwright/test";\nexport default async function setup() { const r = await request.newContext({}); await r.post("/api/save"); }\n',
    "playwright.config.ts": "export default {};\n",
    "e2e/a.spec.ts": 'import { test } from "@playwright/test";\ntest("a", async ({ page }) => { await page.goto("/x"); });\n',
  };
  for (const [file, text] of Object.entries(tree)) {
    mkdirSync(nodePath.dirname(nodePath.join(repo, file)), { recursive: true });
    writeFileSync(nodePath.join(repo, file), text);
  }
  const answer = await runBundled<{ results: TestBoundResult[]; routes: string[] }>(nodePath.join(__dirname, "../dist/reach.js"), { kind: "testBounds", root: repo, specs: ["e2e/a.spec.ts"], appRoots: [""], files: Object.keys(tree), globalSetups: ["setup.ts"], config: "playwright.config.ts" }, 60_000);
  assert.ok(answer && answer !== "timeout");
  assert.deepEqual(answer.results[0]!.bound, { state: "verified", routes: ["/api/save", "/x"] });
});

// ---------------------------------------------------------------------------
// Fable's final review (review-a3456-fable.md B1-B5): every probe is a test.
// ---------------------------------------------------------------------------

const FABLE_APP: Record<string, string> = {
  "app/api/other/route.ts": "export async function GET() { return Response.json({}); }\n",
  "app/y/page.tsx": "export default function P() { return null; }\n",
};

test("Fable B1: a shared page (let page; beforeAll assigns browser.newPage()) is a Playwright object: handed away it is address; its request client seeds", () => {
  const got = run({
    "bench-tests/b1.spec.ts": spec(`import { mystery } from "some-package";
test.describe.configure({ mode: "serial" });
let page;
test.beforeAll(async ({ browser }) => { page = await browser.newPage(); });
test("shared page to unknown helper", async () => { await mystery(page); });
test("shared page request.get", async () => { await page.request.get("/api/other"); });
test("shared page goto", async () => { await page.goto("/x"); });`),
  }, FABLE_APP);
  assert.equal(causeOf(got.get("shared page to unknown helper")), "address");
  assert.ok(routesOf(got.get("shared page request.get")).includes("/api/other"));
  assert.ok(routesOf(got.get("shared page goto")).includes("/x"));
});

test("Fable B2: a request client from a custom fixture (use(await playwright.request.newContext())) is a requester; collection methods aren't safe on a Playwright receiver", () => {
  const tree: Record<string, string> = {
    ...APP,
    ...FABLE_APP,
    "bench-tests/fixtures.ts": `import { test as base, expect } from "@playwright/test";
export { expect };
export const test = base.extend({
  api: async ({ playwright }, use) => { const ctx = await playwright.request.newContext({}); await use(ctx); await ctx.dispose(); },
  helper: async ({ page }, use) => { await use(page); },
});
`,
    "bench-tests/b2.spec.ts": spec(`test("api fixture get", async ({ api }) => { await api.get("/api/other"); });
test("api fixture post", async ({ api }) => { await api.post("/api/save"); });
test("unknown pw get", async ({ helper }) => { await helper.get("/api/other"); });`),
  };
  const read = (file: string) => {
    const text = tree[file];
    if (text === undefined) throw new Error(`ENOENT ${file}`);
    return text;
  };
  const got = new Map(testBounds({ files: Object.keys(tree), read, specs: ["bench-tests/b2.spec.ts"], appRoots: [""] }).map((r) => [r.title, r]));
  assert.ok(routesOf(got.get("api fixture get")).includes("/api/other"));
  assert.ok(routesOf(got.get("api fixture post")).includes("/api/save"));
  // `helper` is a page, not a client: `.get` on it is a method the scanner doesn't recognise.
  assert.equal(causeOf(got.get("unknown pw get")), "address");
});

test("Fable B3: a Playwright object made by a call and handed to code the scanner can't follow is address (newPage(), a locator, page.context())", () => {
  const got = run({
    "bench-tests/b3.spec.ts": spec(`import { mystery } from "some-package";
test("inline newPage", async ({ browser }) => { await mystery(await browser.newPage()); });
test("locator handed", async ({ page }) => { await page.goto("/x"); await mystery(page.locator("input")); });
test("context handed", async ({ page }) => { await page.goto("/x"); await mystery(page.context()); });
test("data read handed", async ({ page }) => { await page.goto("/x"); console.log(await page.textContent("h1")); });`),
  });
  for (const title of ["inline newPage", "locator handed", "context handed"]) assert.equal(causeOf(got.get(title)), "address", title);
  assert.ok(routesOf(got.get("data read handed")).includes("/x"));
});

test("Fable B4: a raw Location header is a redirect edge (Response headers, writeHead, setHeader, headers.set)", () => {
  const got = run(
    {
      "bench-tests/b4.spec.ts": spec(`test("location header", async ({ request }) => { await request.get("/api/loc"); });
test("writeHead", async ({ request }) => { await request.get("/api/legacy"); });
test("setHeader", async ({ request }) => { await request.get("/api/set"); });
test("headers.set", async ({ request }) => { await request.get("/api/hset"); });`),
    },
    {
      "app/api/loc/route.ts": 'export async function GET() { return new Response(null, { status: 307, headers: { Location: "/done" } }); }\n',
      "pages/api/legacy.ts": 'export default function handler(req, res) { res.writeHead(302, { Location: "/done" }); res.end(); }\n',
      "pages/api/set.ts": 'export default function handler(req, res) { res.statusCode = 302; res.setHeader("Location", "/done"); res.end(); }\n',
      "app/api/hset/route.ts": 'export async function GET() { const h = new Headers(); h.set("location", "/done"); return new Response(null, { status: 302, headers: h }); }\n',
    },
  );
  for (const title of ["location header", "writeHead", "setHeader", "headers.set"]) assert.ok(routesOf(got.get(title)).includes("/done"), title);
});

test("Fable B5: destructured router methods are edges (const { push } = useRouter())", () => {
  const got = run(
    { "bench-tests/b5.spec.ts": spec(`test("destructured push", async ({ page }) => { await page.goto("/dp"); });`) },
    { ...FABLE_APP, "app/dp/page.tsx": '"use client";\nimport { useRouter } from "next/navigation";\nexport default function P() { const { push, replace: go } = useRouter(); return <><button onClick={() => push("/y")} /><button onClick={() => go("/x")} /></>; }\n' },
  );
  const routes = routesOf(got.get("destructured push"));
  assert.ok(routes.includes("/y") && routes.includes("/x"), routes.join(", "));
});

test("Fable B4: an OpenAPI document's `headers: { Location: { schema } }` is no redirect (bench /c/api/openapi.json)", () => {
  const got = run(
    { "bench-tests/b4b.spec.ts": spec(`test("doc", async ({ request }) => { await request.get("/api/doc"); });`) },
    { "app/api/doc/route.ts": 'export async function GET() { return Response.json({ responses: { "201": { headers: { Location: { schema: { type: "string" } } } } } }); }\n' },
  );
  assert.deepEqual(routesOf(got.get("doc")), ["/api/bench/test-reset", "/api/doc"]);
});

// ---------------------------------------------------------------------------
// Fable's re-check (review-a3456-fable.md "Re-check", probe3): every probe is a test.
// ---------------------------------------------------------------------------

test("Fable re-check B1: a shared page from a hook-local context, or from a helper, is a Playwright object; a shared request context is a requester", () => {
  const got = run({
    "bench-tests/r1.spec.ts": spec(`import { mystery } from "some-package";
let page; let api; let other;
test.beforeAll(async ({ browser, playwright }) => { const ctx = await browser.newContext(); page = await ctx.newPage(); api = await playwright.request.newContext(); other = await helperMakesPage(browser); });
async function helperMakesPage(b) { return b.newPage(); }
test("page from hook-local context to helper", async () => { await mystery(page); });
test("page from hook-local context request.get", async () => { await page.request.get("/api/other"); });
test("shared requester get", async () => { await api.get("/api/other"); });
test("page from local helper to helper", async () => { await mystery(other); });`),
  }, FABLE_APP);
  assert.equal(causeOf(got.get("page from hook-local context to helper")), "address");
  assert.ok(routesOf(got.get("page from hook-local context request.get")).includes("/api/other"));
  assert.ok(routesOf(got.get("shared requester get")).includes("/api/other"));
  assert.equal(causeOf(got.get("page from local helper to helper")), "address");
});

test("Fable re-check B4: shorthand { Location }, new Headers([[\"Location\", …]]) and a quoted \"headers\" key are redirect edges", () => {
  const got = run(
    {
      "bench-tests/r4.spec.ts": spec(`test("shorthand", async ({ request }) => { await request.get("/api/sh"); });
test("headers array", async ({ request }) => { await request.get("/api/arr"); });
test("quoted key", async ({ request }) => { await request.get("/api/q"); });`),
    },
    {
      "pages/api/sh.ts": 'export default function handler(req, res) { const Location = "/done"; res.writeHead(302, { Location }); res.end(); }\n',
      "app/api/arr/route.ts": 'export async function GET() { return new Response(null, { status: 302, headers: new Headers([["Location", "/done"]]) }); }\n',
      "app/api/q/route.ts": 'export async function GET() { return new Response(null, { status: 302, "headers": { "Location": "/done" } }); }\n',
    },
  );
  for (const title of ["shorthand", "headers array", "quoted key"]) assert.ok(routesOf(got.get(title)).includes("/done"), title);
});

test("Fable re-check B5: a router variable destructured or read later is still the router (const { push } = router; const go = nav.push)", () => {
  const got = run(
    { "bench-tests/r5.spec.ts": spec(`test("router var", async ({ page }) => { await page.goto("/rv"); });`) },
    { ...FABLE_APP, "app/rv/page.tsx": '"use client";\nimport { useRouter } from "next/navigation";\nexport default function P() { const router = useRouter(); const { push } = router; const nav = useRouter(); const go = nav.replace; return <><button onClick={() => push("/y")} /><button onClick={() => go("/x")} /></>; }\n' },
  );
  const routes = routesOf(got.get("router var"));
  assert.ok(routes.includes("/y") && routes.includes("/x"), routes.join(", "));
});

// I6: bound and route record name a `%5F` folder one way, as the URL `_` (the bench's /_bench).
test("a %5F folder's route is bound by its URL, /_bench, the form its route record has", () => {
  const got = run(
    { "bench-tests/s.spec.ts": spec(`test("sealed", async ({ request }) => { await request.get("/_bench"); });`) },
    { "app/%5Fbench/page.tsx": "export default function P() { return null; }\n" },
  );
  assert.deepEqual(routesOf(got.get("sealed")), ["/_bench", "/api/bench/test-reset"]);
});

// I6: the server's request to another host (`https://api.postmarkapp.com/email`) is no route of this app.
test("a route's request to a literal URL on another host bounds nothing; one to its own path still does", () => {
  const got = run(
    { "bench-tests/m.spec.ts": spec(`test("mail", async ({ request }) => { await request.post("/api/mail"); });`) },
    {
      "app/api/mail/route.ts": 'import { send } from "../../../lib/send";\nexport async function POST() { await send(); return Response.json({}); }\n',
      "lib/send.ts": 'export async function send() { await fetch("https://api.postmarkapp.com/email", { method: "POST" }); await fetch("/api/save", { method: "POST" }); }\n',
    },
  );
  assert.deepEqual(routesOf(got.get("mail")), ["/api/bench/test-reset", "/api/mail", "/api/save", "/done"]);
  // Review Fable final (non-blocking 5): the app's own host under another name is this app when the job names it (`ownHosts`).
  const named = {
    "app/api/mail/route.ts": 'import { send } from "../../../lib/send";\nexport async function POST() { await send(); return Response.json({}); }\n',
    "lib/send.ts": 'export async function send() { await fetch("http://app:3000/api/save", { method: "POST" }); }\n',
  };
  assert.deepEqual(routesOf(run({ "bench-tests/m.spec.ts": spec(`test("mail", async ({ request }) => { await request.post("/api/mail"); });`) }, named).get("mail")), ["/api/bench/test-reset", "/api/mail"], "unnamed: another host");
  assert.deepEqual(routesOf(run({ "bench-tests/m.spec.ts": spec(`test("mail", async ({ request }) => { await request.post("/api/mail"); });`) }, named, { ownHosts: ["app:3000"] }).get("mail")), ["/api/bench/test-reset", "/api/mail", "/api/save", "/done"], "named: this app's");
});
