/** Producer traces (PQA-3201 A6, FINAL §3.2): addresses a test follows, proven from the code that made them. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { testBounds, type TestBoundResult } from "../src/footprint/test-bound";

const FIXTURES = `import { test as base, expect } from "@playwright/test";
export { expect };
export const test = base.extend({});
`;

const APP: Record<string, string> = {
  // The lab: a response literal in a named field, through a JSON helper.
  "lib/public-origin.ts": "export function publicOrigin(req) { return new URL(req.url).origin; }\n",
  "lib/lab/http.ts": 'import { NextResponse } from "next/server";\nexport function labJson(body, status = 200) { return NextResponse.json({ ...body, machine: "m" }, { status }); }\n',
  "app/api/lab/reserve/route.ts":
    'import { labJson } from "../../../../lib/lab/http";\nimport { publicOrigin } from "../../../../lib/public-origin";\nexport async function POST(req) {\n  const camera = pick();\n  if (!camera) return labJson({ code: "NONE" }, 409);\n  return labJson({ deviceId: camera.id, deviceUrl: `${publicOrigin(req)}/lab/device/${camera.id}?lease=${camera.lease}` });\n}\n',
  "app/lab/device/[id]/page.tsx": "export default function P() { return null; }\n",
  "app/api/lab/devices/[id]/route.ts": "export async function GET() { return Response.json({}); }\n",
  "app/api/lab/devices/[id]/release/route.ts": "export async function POST() { return Response.json({}); }\n",
  // The manifest: a handler returning a module constant.
  "lib/manifest.ts": 'export const CHALLENGES = [{ id: "timing/fleet-status", n: 16 }, { id: "selectors/order-approval", n: 1 }, { id: "auth/sign-in", n: 2 }];\nexport const COMPUTED = CHALLENGES.map((c) => ({ id: c.id + "-x" }));\n',
  "app/api/bench/manifest/route.ts": 'import { NextResponse } from "next/server";\nimport { CHALLENGES, COMPUTED } from "../../../../lib/manifest";\nexport async function GET() { return NextResponse.json({ count: CHALLENGES.length, challenges: CHALLENGES, computed: COMPUTED }); }\n',
  "app/c/timing/fleet-status/page.tsx": "export default function P() { return null; }\n",
  "app/c/selectors/order-approval/page.tsx": "export default function P() { return null; }\n",
  "app/c/auth/sign-in/page.tsx": "export default function P() { return null; }\n",
  "app/c/other/page.tsx": "export default function P() { return null; }\n",
  // The mail: writer → store → reader, two hops.
  "lib/inbox.ts":
    "export function inbox() { return processState(\"inbox\", () => new Map()); }\nexport function deliver(box, email, link) { const kept = box.get(email) ?? []; kept.push({ link, sentAt: 1 }); box.set(email, kept); }\nexport async function waitForLink(box, email) { const messages = box.get(email) ?? []; const newest = messages.filter((m) => m.sentAt > 0).at(-1); return newest ? newest.link : null; }\n",
  "lib/magic-link-delivery.ts":
    'import { deliver } from "./inbox";\nexport async function issueMagicLink(box, email, origin, opts = {}) { const link = opts.link ?? `${origin}/c/auth/sign-in?token=${sign(email)}`; deliver(box, email, link); return { link }; }\n',
  "app/c/auth/single-use-link/sign-in/submit/route.ts":
    'import { issueMagicLink } from "../../../../../../lib/magic-link-delivery";\nimport { inbox } from "../../../../../../lib/inbox";\nconst BASE_PATH = "/c/auth/single-use-link";\nexport async function POST(req) { const origin = new URL(req.url).origin; const link = `${origin}${BASE_PATH}/verify?token=t`; await issueMagicLink(inbox(), "e", origin, { link }); return Response.redirect(`${origin}${BASE_PATH}/sent`, 303); }\n',
  "app/c/auth/single-use-link/verify/route.ts":
    'import { NextResponse } from "next/server";\nconst BASE_PATH = "/c/auth/single-use-link";\nexport async function GET(req) { const origin = new URL(req.url).origin; if (!ok(req)) return NextResponse.redirect(`${origin}${BASE_PATH}/sign-in`, 303); return NextResponse.redirect(`${origin}${BASE_PATH}`, 303); }\n',
  "app/c/auth/single-use-link/page.tsx": "export default function P() { return null; }\n",
  "app/c/auth/single-use-link/sign-in/page.tsx": "export default function P() { return null; }\n",
  "app/api/v1/mailosaur/wait-for-link/route.ts":
    'import { NextResponse } from "next/server";\nimport { inbox, waitForLink } from "../../../../../lib/inbox";\nexport async function POST(req) { const box = inbox(); const link = await waitForLink(box, "e"); if (!link) return NextResponse.json({ success: false }); return NextResponse.json({ success: true, link }); }\n',
};

function run(specs: Record<string, string>): Map<string, TestBoundResult> {
  const tree: Record<string, string> = { ...APP, "bench-tests/fixtures.ts": FIXTURES, ...specs };
  const read = (file: string) => {
    const text = tree[file];
    if (text === undefined) throw new Error(`ENOENT ${file}`);
    return text;
  };
  return new Map(testBounds({ files: Object.keys(tree), read, specs: Object.keys(specs), appRoots: [""] }).map((r) => [r.title, r]));
}

const spec = (body: string) => `import { test, expect } from "./fixtures";\n${body}\n`;

const verified = (r: TestBoundResult | undefined) => {
  assert.ok(r, "test found");
  assert.equal(r!.bound.state, "verified", JSON.stringify(r!.bound));
  return r!.bound.state === "verified" ? r!.bound.routes : [];
};

const LAB = `function reserve(request, data) { return request.post("/api/lab/reserve", { data }); }
async function lease(request) { const res = await reserve(request, {}); return res.json(); }`;

test("lab: a test following deviceUrl is bounded by /lab/device/*+ and the deviceId paths it composes", () => {
  const got = run({
    "bench-tests/lab.spec.ts": spec(`${LAB}
test("follows the url", async ({ page, request }) => {
  const held = await lease(request);
  await page.goto(held.deviceUrl);
  await request.post(\`/api/lab/devices/\${held.deviceId}/release\`);
  await page.goto(\`/lab/device/\${held.deviceId}\`);
});`),
  });
  const routes = verified(got.get("follows the url"));
  assert.ok(routes.includes("/lab/device/:id"), routes.join(", "));
  assert.ok(routes.includes("/api/lab/devices/:id/release"), routes.join(", "));
  assert.ok(routes.includes("/api/lab/reserve"), routes.join(", "));
  assert.ok(!routes.includes("/c/other"), routes.join(", "));
});

test("manifest sweep: the loop over a module constant's array field is bounded by exactly its ids' pages", () => {
  const got = run({
    "bench-tests/sweep.spec.ts": spec(`test("sweep", async ({ request }) => {
  const res = await request.get("/api/bench/manifest");
  const { challenges } = await res.json();
  for (const c of challenges) {
    const page = await request.get(\`/c/\${c.id}\`);
  }
});
test("computed", async ({ request }) => {
  const res = await request.get("/api/bench/manifest");
  const { computed } = await res.json();
  for (const c of computed) await request.get(\`/c/\${c.id}\`);
});`),
  });
  assert.deepEqual(verified(got.get("sweep")), ["/api/bench/manifest", "/c/auth/sign-in", "/c/selectors/order-approval", "/c/timing/fleet-status"]);
  // A mapped array the trace can't read stays all-routes, picked.
  assert.deepEqual(got.get("computed")?.bound, { state: "all_routes", cause: "response" });
});

test("mail: the link read back from the fake inbox is the union every writer delivers, with the verifier's redirects", () => {
  const got = run({
    "bench-tests/mail.spec.ts": spec(`async function readLink(request) {
  const res = await request.post("/api/v1/mailosaur/wait-for-link", { data: {} });
  return (await res.json()).link;
}
test("signs in", async ({ page, request }) => {
  const link = await readLink(request);
  await page.goto(link);
});
test("stops at the verifier", async ({ request }) => {
  const link = await readLink(request);
  await request.get(link, { maxRedirects: 0 });
});`),
  });
  const routes = verified(got.get("signs in"));
  for (const r of ["/c/auth/sign-in", "/c/auth/single-use-link/verify", "/c/auth/single-use-link/sign-in", "/c/auth/single-use-link"]) assert.ok(routes.includes(r), `${r} in ${routes.join(", ")}`);
  const stopped = verified(got.get("stops at the verifier"));
  assert.ok(stopped.includes("/c/auth/single-use-link/verify") && !stopped.includes("/c/auth/single-use-link/sign-in"), stopped.join(", "));
});

test("a test that only inspects a foreign link from a request with x-forwarded-host is bounded by the routes it posts to", () => {
  const got = run({
    "bench-tests/fwd.spec.ts": spec(`test("forwarded", async ({ request }) => {
  await request.post("/c/auth/single-use-link/sign-in/submit", { headers: { "x-forwarded-host": "bench.example.com" }, maxRedirects: 0 });
  const res = await request.post("/api/v1/mailosaur/wait-for-link", { data: {} });
  const { link } = await res.json();
  expect(link).toMatch(/bench\\.example\\.com/);
});`),
  });
  assert.deepEqual(verified(got.get("forwarded")), ["/api/v1/mailosaur/wait-for-link", "/c/auth/single-use-link/sign-in/submit"]);
});

test("an unresolvable producer makes the test all-routes (response), and its producer files are named", () => {
  const got = run({
    "bench-tests/u.spec.ts": spec(`test("unknown", async ({ page, request }) => {
  const res = await request.get("/api/nowhere");
  const { url } = await res.json();
  await page.goto(url);
});
test("known", async ({ page, request }) => {
  const held = await (await request.post("/api/lab/reserve")).json();
  await page.goto(held.deviceUrl);
});`),
  });
  assert.deepEqual(got.get("unknown")?.bound, { state: "all_routes", cause: "response" });
  assert.ok(got.get("known")!.producers.includes("app/api/lab/reserve/route.ts"), got.get("known")!.producers.join(", "));
});

test("app links built by a function: a local href(), a nav over a const list, a redirect helper with a literal path", () => {
  const tree = {
    "app/steps/page.tsx": 'import Link from "next/link";\nexport default function P({ sp }) { const href = (i) => { const q = new URLSearchParams(); q.set("step", String(i)); return `?${q}`; }; return <Link href={href(2)}>Continue</Link>; }\n',
    "app/d/settings/nav.tsx": 'import Link from "next/link";\nimport { withParam } from "../../../lib/params";\nconst AREAS = [{ id: "keys", href: "/d/settings/keys" }, { id: "team", href: "/d/settings/team" }];\nexport function Nav({ sp }) { return AREAS.map((a) => <Link key={a.id} href={`${a.href}${withParam(sp, {})}`}>x</Link>); }\n',
    "lib/params.ts": "export function withParam(sp, changes) { const out = new URLSearchParams(); const qs = out.toString(); return qs ? `?${qs}` : \"\"; }\nexport function redirectTo(req, path, params) { const origin = new URL(req.url).origin; const qs = params.toString(); return `${origin}${path}${qs ? `?${qs}` : \"\"}`; }\n",
    "app/d/settings/page.tsx": 'import { Nav } from "./nav";\nexport default function P() { return <Nav sp={{}} />; }\n',
    "app/d/settings/keys/page.tsx": "export default function P() { return null; }\n",
    "app/d/settings/team/page.tsx": "export default function P() { return null; }\n",
    "app/d/crm/page.tsx": "export default function P() { return null; }\n",
    "app/d/crm/add/route.ts": 'import { NextResponse } from "next/server";\nimport { redirectTo } from "../../../../lib/params";\nexport async function POST(req) { return NextResponse.redirect(redirectTo(req, "/d/crm", new URLSearchParams()), 303); }\n',
    "app/d/crm/form/page.tsx": 'export default function P() { return <form action="/d/crm/add" />; }\n',
  };
  const got = run({
    ...tree,
    "bench-tests/links.spec.ts": spec(`test("steps", async ({ page }) => { await page.goto("/steps"); });
test("nav", async ({ page }) => { await page.goto("/d/settings"); });
test("crm", async ({ page }) => { await page.goto("/d/crm/form"); });`),
  } as Record<string, string>);
  assert.deepEqual(verified(got.get("steps")), ["/steps"]);
  assert.deepEqual(verified(got.get("nav")), ["/d/settings", "/d/settings/keys", "/d/settings/team"]);
  assert.deepEqual(verified(got.get("crm")), ["/d/crm", "/d/crm/add", "/d/crm/form"]);
});

test("a link read only when a flag is on (cond ? link : undefined) still follows the trace", () => {
  const got = run({
    "bench-tests/cond.spec.ts": spec(`const on = process.env.FLAG === "1";
test("maybe", async ({ request }) => {
  const res = await request.post("/api/v1/mailosaur/wait-for-link", { data: {} });
  const link = on ? (await res.json()).link : undefined;
  if (link) await request.get(link, { maxRedirects: 0 });
});`),
  });
  assert.ok(verified(got.get("maybe")).includes("/c/auth/single-use-link/verify"));
});

test("a followed address whose producer reads the forwarded host is all-routes (response) when the test sends one; inspecting it stays bounded", () => {
  const forwardedApp = {
    "lib/public-origin.ts": 'export function publicOrigin(req) { const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host"); return host ? `https://${host}` : new URL(req.url).origin; }\n',
  };
  const tree = { ...APP, ...forwardedApp };
  const read = (file: string) => {
    const all: Record<string, string> = { ...tree, "bench-tests/fixtures.ts": FIXTURES, ...specs };
    const text = all[file];
    if (text === undefined) throw new Error(`ENOENT ${file}`);
    return text;
  };
  const specs: Record<string, string> = {
    "bench-tests/fwd2.spec.ts": spec(`test("follows a forwarded link", async ({ page, request }) => {
  const held = await (await request.post("/api/lab/reserve", { headers: { "x-forwarded-host": "evil.example.com" } })).json();
  await page.goto(held.deviceUrl);
});
test("inspects a forwarded link", async ({ request }) => {
  const held = await (await request.post("/api/lab/reserve", { headers: { "x-forwarded-host": "evil.example.com" } })).json();
  expect(held.deviceUrl).toContain("evil.example.com");
});
test("follows an own-host link", async ({ page, request }) => {
  const held = await (await request.post("/api/lab/reserve")).json();
  await page.goto(held.deviceUrl);
});`),
  };
  const got = new Map(testBounds({ files: [...Object.keys(tree), "bench-tests/fixtures.ts", ...Object.keys(specs)], read, specs: Object.keys(specs), appRoots: [""] }).map((r) => [r.title, r]));
  assert.deepEqual(got.get("follows a forwarded link")?.bound, { state: "all_routes", cause: "response" });
  assert.deepEqual(verified(got.get("inspects a forwarded link")), ["/api/lab/reserve"]);
  assert.ok(verified(got.get("follows an own-host link")).includes("/lab/device/:id"));
});

test("a cursor read from a response, only ever in the query, leaves the path bounded (challenges.spec.ts:2237 pagination)", () => {
  const got = run({
    "bench-tests/page.spec.ts": spec(`test("pages", async ({ request }) => {
  let cursor = null;
  do {
    const res = await request.get(\`/c/other?v=1\${cursor ? \`&cursor=\${cursor}\` : ""}\`);
    const body = await res.json();
    cursor = body.nextCursor;
  } while (cursor);
});`),
  });
  assert.ok(verified(got.get("pages")).includes("/c/other"));
});

// ---------------------------------------------------------------------------
// Review fixes (review-a456-opus A6-*, review-a456-sol 8-10): every probe is a test.
// ---------------------------------------------------------------------------

const causeOf = (r: TestBoundResult | undefined) => {
  assert.ok(r, "test found");
  const b = r!.bound;
  return b.state === "verified" ? `verified: ${b.routes.join(", ")}` : b.cause;
};

/** A link component whose `slug` is read from its callers: the cards page calls it with "other". */
const CARD = {
  "lib/card.tsx": 'import Link from "next/link";\nexport function cardLink(slug) { return <Link href={`/c/${slug}`}>x</Link>; }\n',
  "app/cards/page.tsx": 'import { cardLink } from "../../lib/card";\nexport default function P() { return cardLink("other"); }\n',
  "bench-tests/a.spec.ts": spec(`test("cards", async ({ page }) => { await page.goto("/cards"); });`),
};

test("A6-1: callers through a barrel, a namespace import or a reference make the parameter unknown (a *+ segment), never the direct callers alone", () => {
  const direct = verified(run(CARD).get("cards"));
  assert.ok(direct.includes("/c/other") && !direct.includes("/c/timing/fleet-status"), direct.join(", "));
  const cases: Record<string, Record<string, string>> = {
    barrel: { "lib/index.ts": 'export { cardLink } from "./card";\n', "app/x/page.tsx": 'import { cardLink } from "../../lib";\nexport default function P() { return cardLink("timing/fleet-status"); }\n' },
    namespace: { "app/x/page.tsx": 'import * as h from "../../lib/card";\nexport default function P() { return h.cardLink("timing/fleet-status"); }\n' },
    reference: { "app/x/page.tsx": 'import { cardLink } from "../../lib/card";\nexport default function P() { return ["timing/fleet-status"].map(cardLink); }\n' },
  };
  for (const [name, callers] of Object.entries(cases)) {
    const routes = verified(run({ ...CARD, ...callers }).get("cards"));
    assert.ok(routes.includes("/c/timing/fleet-status"), `${name}: ${routes.join(", ")}`);
  }
});

test("A6-2: a store's writers are found by its identity across modules; a writer that isn't a literal, or the store passed away, is unknown; an unrelated .get is no store", () => {
  const base = {
    "app/c/[id]/page.tsx": "export default function P() { return null; }\n",
    "lib/box.ts": "export const box = new Map();\nexport function put(k, link) { box.set(k, { link }); }\n",
    "app/api/read/route.ts": 'import { box } from "../../../lib/box";\nexport async function GET() { return Response.json({ link: box.get("k").link }); }\n',
    "app/api/w1/route.ts": 'import { put } from "../../../lib/box";\nexport async function POST() { put("k", "/c/a"); return Response.json({}); }\n',
    "bench-tests/s.spec.ts": spec(`test("follow", async ({ page, request }) => { const { link } = await (await request.get("/api/read")).json(); await page.goto(link); });`),
  };
  const ok = run(base).get("follow");
  assert.ok(causeOf(ok).startsWith("verified") && (ok!.bound as { routes: string[] }).routes.includes("/c/:id"), causeOf(ok));
  // A writer in another module that imports the store: its value is in the union.
  const other = run({ ...base, "app/api/w2/route.ts": 'import { box } from "../../../lib/box";\nexport async function POST() { box.set("k", { link: "/c/timing/fleet-status" }); return Response.json({}); }\n' }).get("follow");
  assert.ok((other!.bound as { routes: string[] }).routes.includes("/c/timing/fleet-status"), causeOf(other));
  // A writer whose value isn't a literal the trace reads.
  assert.equal(causeOf(run({ ...base, "app/api/w2/route.ts": 'import { box } from "../../../lib/box";\nexport async function POST(req) { box.set("k", await req.json()); return Response.json({}); }\n' }).get("follow")), "response");
  // The store handed to code the trace doesn't read.
  assert.equal(causeOf(run({ ...base, "app/api/w2/route.ts": 'import { box } from "../../../lib/box";\nimport { fill } from "some-package";\nexport async function POST() { fill(box); return Response.json({}); }\n' }).get("follow")), "response");
  // `params.get(…)` on an unknown is no store, whatever a module writes elsewhere.
  const params = run({
    "app/api/q/route.ts": 'export async function GET(req) { const params = new URL(req.url).searchParams; const other = []; other.push({ link: "/c/a" }); return Response.json({ link: params.get("link") }); }\n',
    "bench-tests/q.spec.ts": spec(`test("follow", async ({ page, request }) => { const { link } = await (await request.get("/api/q")).json(); await page.goto(link); });`),
  }).get("follow");
  assert.equal(causeOf(params), "response");
});

test("A6-3: concat unions its arguments; request.fetch traces the handler of its method; encodeURIComponent of a value with / is unknown (a *+ segment); a shadowed name and a reassigned let are every value", () => {
  const got = run({
    "app/c/[id]/page.tsx": "export default function P() { return null; }\n",
    "lib/lists.ts": 'export const A = [{ id: "a" }];\nexport const B = [{ id: "timing/fleet-status" }];\n',
    "app/api/concat/route.ts": 'import { A, B } from "../../../lib/lists";\nexport async function GET() { return Response.json({ items: A.concat(B) }); }\n',
    "app/api/m/route.ts": 'export async function GET() { return Response.json({ link: "/c/a" }); }\nexport async function POST() { return Response.json({ link: "/c/timing/fleet-status" }); }\n',
    "app/api/enc/route.ts": 'export async function GET() { return Response.json({ link: `/c/${encodeURIComponent("timing/fleet-status")}` }); }\n',
    "app/api/shadow/route.ts": 'export async function GET() { const link = "/c/a"; { const link = "/c/timing/fleet-status"; void link; } return Response.json({ link }); }\n',
    "app/api/let/route.ts": 'export async function GET(req) { let link = "/c/a"; if (req.flag) link = "/c/timing/fleet-status"; return Response.json({ link }); }\n',
    "app/api/write/route.ts": 'export async function GET(req) { const body = { link: "/c/a" }; body.link = req.other; return Response.json(body); }\n',
    "bench-tests/e.spec.ts": spec(`test("concat", async ({ request }) => { const { items } = await (await request.get("/api/concat")).json(); for (const i of items) await request.get(\`/c/\${i.id}\`); });
test("method", async ({ page, request }) => { const { link } = await (await request.fetch("/api/m", { method: "POST" })).json(); await page.goto(link); });
test("encoded", async ({ page, request }) => { const { link } = await (await request.get("/api/enc")).json(); await page.goto(link); });
test("let", async ({ page, request }) => { const { link } = await (await request.get("/api/let")).json(); await page.goto(link); });
test("shadow", async ({ page, request }) => { const { link } = await (await request.get("/api/shadow")).json(); await page.goto(link); });
test("write", async ({ page, request }) => { const { link } = await (await request.get("/api/write")).json(); await page.goto(link); });`),
  });
  assert.ok(verified(got.get("concat")).includes("/c/timing/fleet-status"), causeOf(got.get("concat")));
  const method = verified(got.get("method"));
  assert.ok(method.includes("/c/timing/fleet-status") && !method.includes("/c/:id"), method.join(", "));
  // Unknown, so a *+ segment: the two-segment page is in, never only /c/[id] for "timing%2Ffleet-status".
  assert.ok(verified(got.get("encoded")).includes("/c/timing/fleet-status"), causeOf(got.get("encoded")));
  const reassigned = verified(got.get("let"));
  assert.ok(reassigned.includes("/c/timing/fleet-status") && reassigned.includes("/c/:id"), reassigned.join(", "));
  assert.equal(causeOf(got.get("write")), "response");
  assert.ok(verified(got.get("shadow")).includes("/c/:id"), causeOf(got.get("shadow")));
});

test("A6-3: past 64 values a producer's value is unknown (a *+ segment), never its first 64", () => {
  const list = [...Array.from({ length: 64 }, (_, i) => `"p${i}"`), '"timing/fleet-status"'].join(", ");
  const got = run({
    "app/api/many/route.ts": `const IDS = [${list}];\nexport async function GET(req) { return Response.json({ links: IDS.map((id) => \`/c/\${id}\`) }); }\n`,
    "lib/ids.ts": `export const IDS = [${list}];\n`,
    "app/api/many2/route.ts": `import { IDS } from "../../../lib/ids";\nexport async function GET(req) { const id = IDS[0]; return Response.json({ link: \`/c/\${req.a ? id : IDS.at(-1)}/\${IDS.find((x) => x === req.b)}\` }); }\n`,
    "bench-tests/m.spec.ts": spec(`test("many", async ({ page, request }) => { const { link } = await (await request.get("/api/many2")).json(); await page.goto(link); });`),
  });
  const routes = verified(got.get("many"));
  assert.ok(routes.includes("/c/timing/fleet-status"), routes.join(", "));
});

test("A6-4: host reads by headers[\"host\"], a constant header name and nextUrl.origin; forwarded headers from a beforeEach, test.use or the config; a localhost URL is no header", () => {
  const app = {
    "app/c/[id]/page.tsx": "export default function P() { return null; }\n",
    "lib/origin.ts": 'const H = "x-forwarded-host";\nexport function originOf(req) { return `https://${req.headers.get(H)}`; }\nexport function originBracket(req) { return `https://${req.headers["host"]}`; }\n',
    "app/api/h1/route.ts": 'import { originOf } from "../../../lib/origin";\nexport async function GET(req) { return Response.json({ link: `${originOf(req)}/c/a` }); }\n',
    "app/api/h2/route.ts": 'import { originBracket } from "../../../lib/origin";\nexport async function GET(req) { return Response.json({ link: `${originBracket(req)}/c/a` }); }\n',
    "app/api/h3/route.ts": 'export async function GET(req) { return Response.json({ link: `${req.nextUrl.origin}/c/a` }); }\n',
  };
  const follow = (route: string) => `async ({ page, request }) => { const { link } = await (await request.get("${route}")).json(); await page.goto(link); }`;
  const got = run({
    ...app,
    "bench-tests/h.spec.ts": spec(`test.describe("hooked", () => {
  test.beforeEach(async ({ page }) => { await page.setExtraHTTPHeaders({ "x-forwarded-host": "evil.example.com" }); });
  test("h1 hooked", ${follow("/api/h1")});
  test("h2 hooked", ${follow("/api/h2")});
  test("h3 hooked", ${follow("/api/h3")});
});
test.describe("used", () => {
  test.use({ extraHTTPHeaders: { host: "evil.example.com" } });
  test("h1 used", ${follow("/api/h1")});
});
test("h1 plain", async ({ page, request }) => { const base = "http://localhost:3000"; void base; const { link } = await (await request.get("/api/h1")).json(); await page.goto(link); });`),
  });
  for (const title of ["h1 hooked", "h2 hooked", "h3 hooked", "h1 used"]) assert.equal(causeOf(got.get(title)), "response", title);
  assert.ok(verified(got.get("h1 plain")).includes("/c/:id"));
  // The config's own extraHTTPHeaders.
  const tree: Record<string, string> = { ...APP, ...app, "bench-tests/fixtures.ts": FIXTURES, "playwright.config.ts": 'export default { use: { extraHTTPHeaders: { "X-Forwarded-Host": "evil.example.com" } } };\n', "bench-tests/c.spec.ts": spec(`test("h1 config", ${follow("/api/h1")});`) };
  const read = (file: string) => {
    const text = tree[file];
    if (text === undefined) throw new Error(`ENOENT ${file}`);
    return text;
  };
  const [configured] = testBounds({ files: Object.keys(tree), read, specs: ["bench-tests/c.spec.ts"], appRoots: [""], config: "playwright.config.ts" });
  assert.equal(causeOf(configured), "response");
});

test("sol 8: a producer's base from the environment can carry a path prefix: a followed link through it is all-routes (response)", () => {
  const got = run({
    "app/api/env/route.ts": 'export async function GET() { return Response.json({ link: `${process.env.PUBLIC_BASE}/c/a` }); }\n',
    "bench-tests/v.spec.ts": spec(`test("env", async ({ page, request }) => { const { link } = await (await request.get("/api/env")).json(); await page.goto(link); });`),
  });
  assert.equal(causeOf(got.get("env")), "response");
});

test("sol 9: a caller whose inline argument is the evidence is named among the producers (the mail link's submit route)", () => {
  const got = run({
    "bench-tests/mail.spec.ts": spec(`test("signs in", async ({ page, request }) => { const { link } = await (await request.post("/api/v1/mailosaur/wait-for-link", { data: {} })).json(); await page.goto(link); });`),
  });
  const producers = got.get("signs in")!.producers;
  assert.ok(producers.includes("app/c/auth/single-use-link/sign-in/submit/route.ts") && producers.includes("lib/magic-link-delivery.ts"), producers.join(", "));
});

test("sol 10: a scan nested in another's read callback leaves the outer scan's tracer and headers alone", () => {
  const tree: Record<string, string> = { ...APP, "bench-tests/fixtures.ts": FIXTURES, "bench-tests/lab.spec.ts": spec(`${LAB}\ntest("follows", async ({ page, request }) => { const held = await lease(request); await page.goto(held.deviceUrl); });`) };
  const inner: Record<string, string> = { "app/api/other/route.ts": 'export async function GET() { return Response.json({ deviceUrl: "/c/other" }); }\n', "bench-tests/i.spec.ts": spec(`test("inner", async ({ request }) => { await request.get("/api/other", { headers: { host: "x" } }); });`), "bench-tests/fixtures.ts": FIXTURES };
  let nested = false;
  const read = (file: string) => {
    if (!nested && file === "bench-tests/lab.spec.ts") {
      nested = true;
      testBounds({ files: Object.keys(inner), read: (f) => inner[f] ?? (() => { throw new Error(f); })(), specs: ["bench-tests/i.spec.ts"], appRoots: [""] });
    }
    const text = tree[file];
    if (text === undefined) throw new Error(`ENOENT ${file}`);
    return text;
  };
  const [outer] = testBounds({ files: Object.keys(tree), read, specs: ["bench-tests/lab.spec.ts"], appRoots: [""] });
  assert.ok(verified(outer).includes("/lab/device/:id"));
  assert.ok(outer!.producers.includes("app/api/lab/reserve/route.ts"), outer!.producers.join(", "));
});

test("A6-2: a wrapper over a keyed registry is the store's identity only while no other call of the registry can name its key", () => {
  const base = {
    "app/c/[id]/page.tsx": "export default function P() { return null; }\n",
    "lib/state.ts": "export function processState(key, init) { return (globalThis[key] ??= init()); }\n",
    "lib/q.ts": 'import { processState } from "./state";\nexport function queue() { return processState("q", () => new Map()); }\nexport function other() { return processState("other", () => new Map()); }\n',
    "app/api/w/route.ts": 'import { queue, other } from "../../../lib/q";\nexport async function POST(req) { queue().set("k", { link: "/c/a" }); other().set("k", { link: req.anything }); return Response.json({}); }\n',
    "app/api/read/route.ts": 'import { queue } from "../../../lib/q";\nexport async function GET() { return Response.json({ link: queue().get("k").link }); }\n',
    "bench-tests/r.spec.ts": spec(`test("follow", async ({ page, request }) => { const { link } = await (await request.get("/api/read")).json(); await page.goto(link); });`),
  };
  assert.ok(verified(run(base).get("follow")).includes("/c/:id"));
  const shared = { ...base, "app/api/w2/route.ts": 'import { processState } from "../../../lib/state";\nexport async function POST(req) { processState("q", () => new Map()).set("k", { link: req.anything }); return Response.json({}); }\n' };
  assert.equal(causeOf(run(shared).get("follow")), "response");
});

// ---------------------------------------------------------------------------
// Fable's final review (review-a3456-fable.md B6, B7): every probe is a test.
// ---------------------------------------------------------------------------

test("Fable B6: a proven origin's host is one value or a literal: `https://${host}${prefix}/x` can carry a path prefix (response); a literal host with a computed port stays proven", () => {
  const got = run({
    "app/x/page.tsx": "export default function P() { return null; }\n",
    "app/api/pref/route.ts": 'export async function GET(req) { const host = req.headers.get("x-real-host") ?? "h"; return Response.json({ link: `https://${host}${req.basePathComputed}/x` }); }\n',
    "app/api/port/route.ts": 'export async function GET() { return Response.json({ link: `http://127.0.0.1:${process.env.PORT}/x` }); }\n',
    "bench-tests/o.spec.ts": spec(`test("host then prefix", async ({ page, request }) => { const { link } = await (await request.get("/api/pref")).json(); await page.goto(link); });
test("literal host, computed port", async ({ page, request }) => { const { link } = await (await request.get("/api/port")).json(); await page.goto(link); });`),
  });
  assert.equal(causeOf(got.get("host then prefix")), "response");
  assert.ok(verified(got.get("literal host, computed port")).includes("/x"));
});

test("Fable B7: a write through an element read from a store (Object.assign, a found element, a for-of value, a forEach parameter) is an unknown writer", () => {
  const store = {
    "app/c/[id]/page.tsx": "export default function P() { return null; }\n",
    "lib/box.ts": "export const box = new Map();\nexport function put(k, link) { box.set(k, { link }); }\n",
    "app/api/read/route.ts": 'import { box } from "../../../lib/box";\nexport async function GET() { return Response.json({ link: box.get("k").link }); }\n',
    "app/api/w1/route.ts": 'import { put } from "../../../lib/box";\nexport async function POST() { put("k", "/c/a"); return Response.json({}); }\n',
  };
  const follow = spec(`test("follow", async ({ page, request }) => { const { link } = await (await request.get("/api/read")).json(); await page.goto(link); });`);
  assert.ok(verified(run({ ...store, "bench-tests/g.spec.ts": follow }).get("follow")).includes("/c/:id"));
  const arrayStore = {
    ...store,
    "lib/box.ts": "export const box = [];\nexport function put(k, link) { box.push({ k, link }); }\n",
    "app/api/read/route.ts": 'import { box } from "../../../lib/box";\nexport async function GET() { return Response.json({ link: box.find((m) => m.k === "k").link }); }\n',
  };
  const cases: Record<string, Record<string, string>> = {
    "Object.assign": { ...store, "app/api/w2/route.ts": 'import { box } from "../../../lib/box";\nexport async function POST(req) { Object.assign(box.get("k"), { link: req.anything }); return Response.json({}); }\n' },
    "found element": { ...arrayStore, "app/api/w2/route.ts": 'import { box } from "../../../lib/box";\nexport async function POST(req) { const m = box.find((x) => x.k === "k"); m.link = req.anything; return Response.json({}); }\n' },
    "for-of value": { ...store, "app/api/w2/route.ts": 'import { box } from "../../../lib/box";\nexport async function POST(req) { for (const [k, v] of box) v.link = req.anything; return Response.json({}); }\n' },
    "forEach parameter": { ...arrayStore, "app/api/w2/route.ts": 'import { box } from "../../../lib/box";\nexport async function POST(req) { box.forEach((m) => { m.link = req.anything; }); return Response.json({}); }\n' },
  };
  for (const [name, tree] of Object.entries(cases)) assert.equal(causeOf(run({ ...tree, "bench-tests/g.spec.ts": follow }).get("follow")), "response", name);
});

test("Fable B7: a test file handing a module list's element to its own assertions isn't a writer the app sees (the bench manifest sweep)", () => {
  const got = run({
    "harness/app-history.test.mjs": 'import { CHALLENGES } from "../lib/manifest";\nfor (const c of CHALLENGES) assert.ok(c, "x");\n',
    "bench-tests/sweep2.spec.ts": spec(`test("sweep", async ({ request }) => { const { challenges } = await (await request.get("/api/bench/manifest")).json(); for (const c of challenges) await request.get(\`/c/\${c.id}\`); });`),
  });
  assert.deepEqual(verified(got.get("sweep")), ["/api/bench/manifest", "/c/auth/sign-in", "/c/selectors/order-approval", "/c/timing/fleet-status"]);
});

test("Fable B7: an element pushed into another collection here (byFamily's m.get(k).push(c)) is followed there; a write through that collection is unknown", () => {
  const base = {
    "lib/manifest.ts": 'export const CHALLENGES = [{ id: "timing/fleet-status", family: "t" }, { id: "selectors/order-approval", family: "s" }, { id: "auth/sign-in", family: "a" }];\nexport function byFamily() { const m = new Map(); for (const c of CHALLENGES) { if (!m.has(c.family)) m.set(c.family, []); m.get(c.family).push(c); } return m; }\n',
    "bench-tests/sweep3.spec.ts": spec(`test("sweep", async ({ request }) => { const { challenges } = await (await request.get("/api/bench/manifest")).json(); for (const c of challenges) await request.get(\`/c/\${c.id}\`); });`),
  };
  assert.deepEqual(verified(run(base).get("sweep")), ["/api/bench/manifest", "/c/auth/sign-in", "/c/selectors/order-approval", "/c/timing/fleet-status"]);
  const mutated = { ...base, "lib/manifest.ts": base["lib/manifest.ts"].replace("m.get(c.family).push(c);", "m.get(c.family).push(c); m.get(c.family)[0].id = String(Math.random());") };
  assert.equal(causeOf(run(mutated).get("sweep")), "response");
});

test("Fable re-check B7: copies of a store's elements are the store's (a spread, Array.from, Object.values/entries): a write through them, or a copy written back with a new value, is an unknown writer", () => {
  const store = {
    "app/c/[id]/page.tsx": "export default function P() { return null; }\n",
    "lib/box.ts": "export const box = new Map();\nexport function put(k, link) { box.set(k, { link }); }\n",
    "app/api/read/route.ts": 'import { box } from "../../../lib/box";\nexport async function GET() { return Response.json({ link: box.get("k").link }); }\n',
    "app/api/w1/route.ts": 'import { put } from "../../../lib/box";\nexport async function POST() { put("k", "/c/a"); return Response.json({}); }\n',
  };
  const follow = spec(`test("follow", async ({ page, request }) => { const { link } = await (await request.get("/api/read")).json(); await page.goto(link); });`);
  const w2 = (body: string) => ({ ...store, "app/api/w2/route.ts": `import { box } from "../../../lib/box";\nexport async function POST(req) { ${body} return Response.json({}); }\n` });
  assert.ok(verified(run({ ...store, "bench-tests/g.spec.ts": follow }).get("follow")).includes("/c/:id"));
  for (const [name, body] of Object.entries({
    "spread then forEach write": "[...box.values()].forEach((v) => { v.link = req.anything; });",
    "Array.from then write": "Array.from(box.values())[0].link = req.anything;",
    "copy written back": 'const copy = [...box.get("k")]; copy.push({ link: req.anything }); box.set("k", copy);',
  })) assert.equal(causeOf(run({ ...w2(body), "bench-tests/g.spec.ts": follow }).get("follow")), "response", name);
  const objectStore = {
    ...store,
    "lib/box.ts": "export const box = {};\nexport function put(k, link) { box[k] = { link }; }\n",
    "app/api/read/route.ts": 'import { box } from "../../../lib/box";\nexport async function GET() { return Response.json({ link: Object.values(box)[0].link }); }\n',
    "app/api/w2/route.ts": 'import { box } from "../../../lib/box";\nexport async function POST(req) { for (const v of Object.values(box)) v.link = req.anything; return Response.json({}); }\n',
  };
  assert.equal(causeOf(run({ ...objectStore, "bench-tests/g.spec.ts": follow }).get("follow")), "response", "Object.values on an object store");
});

test("Fable re-check B7: an element rendered in JSX ({family}) is read, not a writer (bench app/_bench byFamily)", () => {
  const got = run({
    "lib/manifest.ts": 'export const CHALLENGES = [{ id: "timing/fleet-status", family: "t" }, { id: "selectors/order-approval", family: "s" }, { id: "auth/sign-in", family: "a" }];\nexport function byFamily() { const m = new Map(); for (const c of CHALLENGES) { if (!m.has(c.family)) m.set(c.family, []); m.get(c.family).push(c); } return m; }\n',
    "app/bench/page.tsx": 'import { byFamily } from "../../lib/manifest";\nconst LABELS = { t: "Timing" };\nexport default function P() { const families = byFamily(); return <>{[...families.entries()].map(([family, list]) => <section key={family}>{LABELS[family]}{family}{list.length}</section>)}</>; }\n',
    "bench-tests/sweep4.spec.ts": spec(`test("sweep", async ({ request }) => { const { challenges } = await (await request.get("/api/bench/manifest")).json(); for (const c of challenges) await request.get(\`/c/\${c.id}\`); });`),
  });
  assert.deepEqual(verified(got.get("sweep")), ["/api/bench/manifest", "/c/auth/sign-in", "/c/selectors/order-approval", "/c/timing/fleet-status"]);
});
