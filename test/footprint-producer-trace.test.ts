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
