/** What Peeps asks is checked before anything is done with it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { campaignRunCall, campaignSignInsCall, MAX_RUN_MS } from "../src/campaign/call";
import type { CampaignRunAnswer, CampaignRunCall } from "../src/campaign/edge/wire";
import { ANSWER_MAX_BYTES, fitted } from "../src/campaign/tools";
import { cookieHeader, parseStorageState, rolesOf, secretsOf, type StorageState } from "../src/campaign/sign-ins";

const app = { origin: "https://staging.example.com", allowedHosts: ["cdn.example.com", "10.0.0.7:8080"], shared: { neverDo: ["retry a run"] }, notWrites: ["\\.preview$"], answerWithinMs: 5000 };
const call: CampaignRunCall = { runId: "run-1", files: ["e2e/a.spec.ts"], app, edge: null, overlay: null, timeoutMs: 60_000 };
const place = { key: "POST /api/notes", after: 0 };

test("every kind of break in the contract is taken as it is", () => {
  const breaks: CampaignRunCall["edge"][] = [
    null,
    { kind: "refuse_write", requests: [place] },
    { kind: "refuse_read", requests: [place] },
    { kind: "lose_write", requests: [place], recorded: [{ runId: "run-0", index: 3 }] },
    { kind: "stale_read", requests: [place], recorded: [] },
    { kind: "ignore_action" },
    { kind: "hide_text", texts: [{ source: "Saved/", flags: "i", label: "Saved" }, { source: "a+", flags: "", label: "/a+/", regex: true }], from: null },
    { kind: "hide_text", texts: [], from: place },
    { kind: "let_in", refused: null, allowed: "owner" },
    { kind: "let_in", refused: "guest", allowed: "owner", hold: ["GET /api/me"] },
  ];
  for (const edge of breaks) assert.deepEqual(campaignRunCall({ ...call, edge }), { ...call, edge });
  const more = { ...call, overlay: { file: "e2e/b.spec.ts", text: "x" }, token: "https://storage.example.com/put?sig=abc" };
  assert.deepEqual(campaignRunCall(more), more);
});

test("a host is compared as the proxy sees it, in small letters", () => {
  assert.deepEqual(campaignRunCall({ ...call, app: { ...app, allowedHosts: ["API.Example.com:8443"] } }).app.allowedHosts, ["api.example.com:8443"]);
});

test("a run is given 14 minutes at the most", () => {
  assert.equal(campaignRunCall({ ...call, timeoutMs: 60 * 60_000 }).timeoutMs, MAX_RUN_MS);
  assert.equal(MAX_RUN_MS, 14 * 60_000);
});

for (const [what, patch, says] of [
  ["a run name that climbs out", { runId: "../x" }, /"runId"/],
  ["a run name with a dot", { runId: "a.b" }, /"runId"/],
  ["no file", { files: [] }, /"files"/],
  ["a file that is no text", { files: [7] }, /"files\[0\]"/],
  ["a missing field", { edge: undefined, files: undefined }, /"files"/],
  ["a field it does not know", { grep: "x" }, /does not know: grep/],
  ["an address with a path for an origin", { app: { ...app, origin: "https://staging.example.com/x" } }, /"app.origin"/],
  ["an origin that is no web address", { app: { ...app, origin: "file:///etc" } }, /"app.origin"/],
  ["a host with a scheme", { app: { ...app, allowedHosts: ["https://x.example"] } }, /"app.allowedHosts\[0\]"/],
  ["a pattern that does not compile", { app: { ...app, notWrites: ["("] } }, /"app.notWrites\[0\]" is not a valid regular expression/],
  ["no limit for an answer", { app: { ...app, answerWithinMs: 0 } }, /"app.answerWithinMs"/],
  ["a break it does not know", { edge: { kind: "melt" } }, /"edge.kind"/],
  ["a break with cookies in it", { edge: { kind: "let_in", refused: null, allowed: "a=b; c=d" } }, /"edge.allowed"/],
  ["a recorded answer given in full", { edge: { kind: "lose_write", requests: [], recorded: [{ method: "POST" }] } }, /"edge.recorded\[0\]"/],
  ["a place before the first", { edge: { kind: "stale_read", requests: [], recorded: [{ runId: "a", index: -1 }] } }, /"edge.recorded\[0\].index"/],
  ["a hidden text that does not compile", { edge: { kind: "hide_text", texts: [{ source: "(", flags: "", label: "x" }], from: null } }, /not a valid regular expression/],
  ["no time", { timeoutMs: 0 }, /"timeoutMs"/],
] as const) {
  test(`refused by name: ${what}`, () => {
    assert.throws(() => campaignRunCall({ ...call, ...patch } as never), says);
  });
}

test("an upload address that is not https is refused, and never said", () => {
  for (const token of ["http://storage.example.com/put?sig=abc", "sig=abc", 7])
    assert.throws(() => campaignRunCall({ ...call, token } as never), (error: Error) => /"token"/.test(error.message) && !error.message.includes("sig=abc"));
});

test("sign-ins are asked for by plain role ids, each once", () => {
  const ask = { app: { origin: app.origin }, roles: ["owner", "org-2_admin"] };
  assert.deepEqual(campaignSignInsCall(ask), ask);
  for (const roles of [[], ["a", "a"], ["../a"], ["a/b"], ["-a"], [""], "a"]) assert.throws(() => campaignSignInsCall({ ...ask, roles }), /"roles/);
});

// ---------------------------------------------------------------- the answer's size

const answer = (count: number, failure: string | null): CampaignRunAnswer => ({
  runId: "r", error: null, durationMs: 1, broken: 0, spoiled: null, heldBack: null, refusedRequests: null, report: null,
  results: Array.from({ length: count }, (_, i) => ({ file: `tests/${i}.spec.ts`, title: `test ${i}`, project: "", passed: failure === null, failure, failedAt: null, durationMs: 1 })),
  refusedHosts: Array.from({ length: 5000 }, (_, i) => `${i}.example.com`),
  slow: Array.from({ length: 5000 }, (_, i) => ({ what: `GET /${i}`, from: 0, to: i, over: true })),
});
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

test("an answer that is too long is cut to fit: first the texts, then the results, which it says", () => {
  const long = fitted(answer(200, "\u0000".repeat(20_000)));
  assert.ok(bytes(long) <= ANSWER_MAX_BYTES);
  assert.equal(long.results.length, 200);
  assert.equal(long.error, null);
  assert.ok(long.slow.some((wait) => wait.what === "GET /4999"), "the longest waits are the ones kept");

  const many = fitted(answer(20_000, "It failed."));
  assert.ok(bytes(many) <= ANSWER_MAX_BYTES);
  assert.match(many.error!, new RegExp(`^Only the first ${many.results.length} of 20000 results fit`));

  const small = { ...answer(2, "It failed."), refusedHosts: [], slow: [] };
  assert.deepEqual(fitted(small), small);
});

// ---------------------------------------------------------------- what a sign-in holds

const cookie = (name: string, more: object = {}) => ({ name, value: `${name}-value`, domain: "staging.example.com", path: "/", ...more });
const state = (cookies: object[], localStorage: object[] = []) => ({ cookies, origins: [{ origin: app.origin, localStorage }] }) as StorageState;

test("the cookie header holds what a browser sends the app's pages, and nothing else", () => {
  const made = state([
    cookie("host"),
    cookie("wide", { domain: ".example.com" }),
    cookie("secure", { secure: true }),
    cookie("lasting", { expires: 2_000 }),
    cookie("session", { expires: -1 }),
    cookie("over", { expires: 999 }),
    cookie("sibling", { domain: "id.example.com" }),
    cookie("lookalike", { domain: ".ging.example.com" }),
    cookie("refresh", { path: "/api/auth" }),
  ]);
  const names = (origin: string) => cookieHeader(made, origin, 1_000_000).split("; ").map((c) => c.split("=")[0]);
  assert.deepEqual(names("https://staging.example.com"), ["host", "wide", "secure", "lasting", "session"]);
  assert.deepEqual(names("http://staging.example.com"), ["host", "wide", "lasting", "session"]);
  assert.equal(cookieHeader(made, "https://other.example.org"), "");
});

test("a request was sent as every role all of whose cookies it holds, and nobody else", () => {
  const signIns = [
    { role: "owner", cookies: "session=o; org=1" },
    { role: "admin", cookies: "session=o" },
    { role: "guest", cookies: "session=g; org=1" },
    { role: "nobody", cookies: "" },
  ];
  assert.deepEqual(rolesOf("theme=dark; session=o;org=1", signIns), ["owner", "admin"]);
  assert.deepEqual(rolesOf("session=o2; org=1", signIns), []);
});

test("only Playwright's own shape is a sign-in", () => {
  assert.ok(parseStorageState(JSON.stringify(state([cookie("a")], [{ name: "k", value: "v" }]))));
  for (const text of ["", "{", "null", "[]", "{}", '{"cookies":[]}', '{"cookies":[{"name":"a"}],"origins":[]}', '{"cookies":[],"origins":[{"origin":"x"}]}'])
    assert.equal(parseStorageState(text), null, text);
});

test("whatever in a sign-in could be a token is a secret, inside JSON too; a setting, a name or an email address is not", () => {
  const tokens = ["cookie-value", "in-a-cookie", "in-the-storage-1", "in-a-database-16"];
  const words = ["dark", "true", "Dashboard", "en-US", "e2e-owner@example.com", "a note with several words"];
  const secrets = secretsOf({
    cookies: [cookie("a", { value: "cookie-value" }), cookie("b", { value: "%7B%22t%22%3A%22in-a-cookie%22%7D" }), cookie("theme", { value: "dark" })],
    origins: [
      {
        origin: app.origin,
        localStorage: [{ name: "auth", value: '{"access":"in-the-storage-1"}' }, ...words.map((value, i) => ({ name: `w${i}`, value }))],
        indexedDB: [{ records: [{ value: { idToken: "in-a-database-16", email: "e2e-owner@example.com" } }] }],
      },
    ],
  } as unknown as StorageState);
  for (const value of ["%7B%22t%22%3A%22in-a-cookie%22%7D", ...tokens]) assert.ok(secrets.includes(value), value);
  for (const value of words) assert.ok(!secrets.includes(value), value);
});
