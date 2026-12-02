import { request as httpRequest } from "node:http";
import { test, expect, type APIRequestContext } from "./fixtures";
import { CANONICAL_DRAFT } from "../lib/draft-store";

/**
 * Every test starts from seeded server state (bench-tests/fixtures.ts resets it
 * before each one), so nothing one test leaves can reach the next.
 *
 * These are the proof. The first test dirties every store, resets explicitly
 * and checks each one is back to its seed, then dirties them all again and
 * ends. The second makes no reset call of its own: only the automatic one can
 * have cleaned up after the first.
 *
 * A new store goes through lib/process-state.ts and is added to STORES here.
 */
const STORES = [
  "draft",
  "fake-inbox",
  "fleet-api",
  "lab",
  "request-counters",
  "single-use-links",
  "variant-override",
];

const admin = { "x-bench-admin-token": process.env.BENCH_ADMIN_TOKEN ?? "" };
const labAuth: Record<string, string> = process.env.BENCH_LAB_TOKEN
  ? { authorization: `Bearer ${process.env.BENCH_LAB_TOKEN}` }
  : {};
const fakeInboxOn = process.env.BENCH_FAKE_INBOX === "1";

const INBOX = "fresh-state@example.test";
const SIGN_IN = "fresh-state-single-use@example.test";

/** Writes to every store. Returns the firmware job it created. */
async function dirtyEveryStore(request: APIRequestContext) {
  const variant = await request.post("/api/bench/variant", {
    data: { variant: "role-stripped" },
  });
  expect(variant.ok()).toBe(true);

  const draft = await request.post("/c/cleanup/shared-draft/save", {
    data: { text: "Left behind by an earlier test." },
  });
  expect(draft.ok()).toBe(true);

  const order = await request.post("/c/api/work-orders", {
    data: { robotId: "RR-C20-0007", task: "Recalibrate lidar" },
  });
  expect(order.status()).toBe(201);

  const job = await request.post("/c/api/firmware-jobs", {
    data: { model: "RR-C20", firmware: "2.1.0" },
  });
  expect(job.status()).toBe(201);

  const lease = await request.post("/api/lab/reserve", {
    data: { model: "RR-C20", firmware: "2.0.0", ttlSeconds: 600 },
    headers: labAuth,
  });
  expect(lease.status(), await lease.text()).toBe(200);

  expect((await request.get("/c/timing/dispatch-board")).ok()).toBe(true);

  const signIn = await request.post("/c/auth/single-use-link/sign-in/submit", {
    form: { email: SIGN_IN },
    maxRedirects: 0,
  });
  expect(signIn.status()).toBe(303);

  await sendMagicLink(request, INBOX);

  return { jobId: (await job.json()).id as string };
}

async function expectSeed(request: APIRequestContext) {
  const variant = await (await request.get("/api/bench/variant")).json();
  expect(variant.variant).toBe("baseline");
  const timeline = await (await request.get("/api/bench/timeline")).json();
  expect(timeline.timeline).toEqual([]);

  const draft = await (await request.get("/api/bench/draft")).json();
  expect(draft.text).toBe(CANONICAL_DRAFT);

  expect(await (await request.get("/c/api/work-orders")).json()).toEqual([]);
  expect(await (await request.get("/c/api/firmware-jobs")).json()).toEqual([]);

  const lab = await (
    await request.get("/api/lab/inventory", { headers: admin })
  ).json();
  expect(lab.count).toBe(8);
  for (const device of lab.devices) expect(device.state).toBe("available");

  // The page advances the counter before it prints it: 1 is the first request.
  const board = await (await request.get("/c/timing/dispatch-board")).text();
  expect(board.replaceAll("<!-- -->", "")).toContain(
    'data-field="tick">request 1 ·',
  );

  if (fakeInboxOn) {
    expect(await waitForLink(request, INBOX, 300)).toEqual({
      success: false,
      error: "TIMEOUT",
    });
  }
}

async function sendMagicLink(request: APIRequestContext, email: string) {
  const mail = await request.post("/api/auth/magic-link", { form: { email } });
  expect(mail.ok()).toBe(true);
  // Anything else and the link went to a real mail provider, not the fake inbox.
  expect((await mail.json()).delivered).toBe("logged");
}

async function waitForLink(
  request: APIRequestContext,
  email: string,
  timeoutMs: number,
) {
  const res = await request.post("/api/v1/mailosaur/wait-for-link", {
    data: { email, timeoutMs, sentAfter: 0 },
  });
  return (await res.json()) as { success: boolean; link?: string; error?: string };
}

async function reset(request: APIRequestContext): Promise<string[]> {
  const res = await request.post("/api/bench/test-reset", { headers: admin });
  expect(res.status()).toBe(200);
  return (await res.json()).cleared;
}

test.describe("fresh state before every test", () => {
  test("the reset puts every store back to its seed", async ({ request }) => {
    const { jobId } = await dirtyEveryStore(request);
    // A single-use link that would sign in once, if the store still knew it.
    const signInLink = fakeInboxOn
      ? (await waitForLink(request, SIGN_IN, 10_000)).link
      : undefined;

    const res = await request.post("/api/bench/test-reset", { headers: admin });
    expect(res.status()).toBe(200);
    expect(res.headers()["cache-control"]).toBe("no-store");
    expect((await res.json()).cleared).toEqual(STORES);

    await expectSeed(request);
    // The stores `cleared` names, seen through what they do, too.
    const job = await request.get(`/c/api/firmware-jobs/${jobId}`);
    expect(job.status(), "the firmware job is gone").toBe(404);
    if (signInLink) {
      const redeem = await request.get(signInLink, { maxRedirects: 0 });
      expect(
        redeem.headers()["x-bench-link-rejected"],
        "a link issued before the reset no longer signs in",
      ).toBe("superseded");
    }

    // Left dirty on purpose: the next test must not see any of it.
    await dirtyEveryStore(request);
  });

  test("the next test starts from seed without resetting anything itself", async ({
    request,
  }) => {
    await expectSeed(request);
    expect(
      test.info().annotations.find((a) => a.type === "fresh-state"),
      "the fixture records the reset it made",
    ).toBeDefined();
  });

  test("a request context the test never disposes is disposed after it", async ({
    playwright,
    baseURL,
  }) => {
    const left = await playwright.request.newContext({ baseURL });
    expect((await left.get("/api/health")).ok()).toBe(true);
  });

  test("the next test finds no request context but its own", async ({
    playwright,
    request,
  }) => {
    // Playwright's own list of open API request contexts (see fixtures.ts).
    const open = (playwright.request as unknown as { _contexts: Set<APIRequestContext> })
      ._contexts;
    expect([...open].filter((c) => c !== request)).toHaveLength(0);
  });

  test("the reset refuses a missing or wrong admin token", async ({
    request,
  }) => {
    test.skip(
      !process.env.BENCH_ADMIN_TOKEN,
      "start the bench with BENCH_ADMIN_TOKEN",
    );
    const save = await request.post("/c/cleanup/shared-draft/save", {
      data: { text: "Kept by a refused reset." },
    });
    expect(save.ok()).toBe(true);

    const missing = await request.post("/api/bench/test-reset");
    expect(missing.status()).toBe(404);
    const wrong = await request.post("/api/bench/test-reset", {
      headers: { "x-bench-admin-token": "not-the-token" },
    });
    expect(wrong.status()).toBe(404);

    const draft = await (await request.get("/api/bench/draft")).json();
    expect(draft.text, "a refused reset clears nothing").toBe(
      "Kept by a refused reset.",
    );
  });
});

/**
 * A request can still be running when the next test's reset comes: a handler
 * waiting on its body, or a poll a test left behind. Each handler takes its
 * store before its first await, so whatever it does next lands in the store
 * the reset dropped, never in the next test's.
 *
 * The reset's `cleared` list is how these tests see the handler take its
 * store: they reset until it names that store, so the reset that does is the
 * one that dropped it. No sleeping on the handler.
 */
test.describe("fresh state · requests that outlive a reset", () => {
  /** Resets until one clears `store`: the waiting handler took it, and that reset dropped it. */
  async function resetOnceTaken(request: APIRequestContext, store: string) {
    await expect
      .poll(() => reset(request), {
        message: `the handler takes the ${store} store before its first await`,
        timeout: 5_000,
      })
      .toContain(store);
  }

  /**
   * A POST whose body arrives only when `finish` is called. Until then the
   * route handler runs as far as its first await on the body.
   */
  function heldPost(url: string, contentType: string, body: string) {
    const req = httpRequest(url, {
      method: "POST",
      headers: {
        "content-type": contentType,
        "content-length": Buffer.byteLength(body),
      },
    });
    const response = new Promise<{ status: number; body: string }>(
      (resolve, reject) => {
        req.on("error", reject);
        req.on("response", (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => (text += chunk));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
        });
      },
    );
    req.write(body.slice(0, 1));
    return {
      finish() {
        req.end(body.slice(1));
        return response;
      },
    };
  }

  test("a draft save still sending its body writes into the draft the reset dropped", async ({
    request,
    baseURL,
  }) => {
    const save = heldPost(
      `${baseURL}/c/cleanup/shared-draft/save`,
      "application/json",
      JSON.stringify({ text: "Saved across a reset." }),
    );
    await resetOnceTaken(request, "draft");

    expect((await save.finish()).status).toBe(200);
    const draft = await (await request.get("/api/bench/draft")).json();
    expect(draft.text).toBe(CANONICAL_DRAFT);
  });

  test.describe("the fake inbox (BENCH_FAKE_INBOX=1)", () => {
    test.skip(!fakeInboxOn, "start the bench with BENCH_FAKE_INBOX=1");

    test("a magic link still sending its form delivers into the inbox the reset dropped", async ({
      request,
      baseURL,
    }) => {
      const email = "fresh-state-held-form@example.test";
      const send = heldPost(
        `${baseURL}/api/auth/magic-link`,
        "application/x-www-form-urlencoded",
        new URLSearchParams({ email }).toString(),
      );
      await resetOnceTaken(request, "fake-inbox");

      const sent = await send.finish();
      expect(sent.status).toBe(200);
      expect(JSON.parse(sent.body).delivered).toBe("logged");
      expect(await waitForLink(request, email, 300)).toEqual({
        success: false,
        error: "TIMEOUT",
      });
    });

    test("a wait-for-link still sending its body reads the inbox the reset dropped", async ({
      request,
      baseURL,
    }) => {
      const email = "fresh-state-held-poll@example.test";
      const poll = heldPost(
        `${baseURL}/api/v1/mailosaur/wait-for-link`,
        "application/json",
        JSON.stringify({ email, timeoutMs: 500, sentAfter: 0 }),
      );
      await resetOnceTaken(request, "fake-inbox");
      await sendMagicLink(request, email);

      expect(JSON.parse((await poll.finish()).body)).toEqual({
        success: false,
        error: "TIMEOUT",
      });
      const next = await waitForLink(request, email, 2_000);
      expect(next.success, JSON.stringify(next)).toBe(true);
    });

    test("a poll left running reads the inbox the reset dropped, not the next test's mail", async ({
      playwright,
      request,
      baseURL,
    }) => {
      const email = "fresh-state-leftover-poll@example.test";
      // Its own context, never disposed until the end, so nothing aborts it.
      const leftover = await playwright.request.newContext({ baseURL });
      const poll = leftover.post("/api/v1/mailosaur/wait-for-link", {
        data: { email, timeoutMs: 3_000, sentAfter: 0 },
      });
      await resetOnceTaken(request, "fake-inbox");
      await sendMagicLink(request, email);

      expect(await (await poll).json()).toEqual({
        success: false,
        error: "TIMEOUT",
      });
      const next = await waitForLink(request, email, 2_000);
      expect(next.success, JSON.stringify(next)).toBe(true);
      await leftover.dispose();
    });

    test("a poll whose caller went away stops, and takes no later mail", async ({
      playwright,
      request,
      baseURL,
    }) => {
      const email = "fresh-state-abandoned-poll@example.test";
      const pollMs = 2_000;
      const started = Date.now();
      const gone = await playwright.request.newContext({ baseURL });
      // The caller gives up after 500 ms. The server answers an error at
      // once, so timing out means it was still polling.
      await expect(
        gone.post("/api/v1/mailosaur/wait-for-link", {
          data: { email, timeoutMs: pollMs, sentAfter: 0 },
          timeout: 500,
        }),
      ).rejects.toThrow(/Timeout 500ms exceeded/);
      await gone.dispose();
      await sendMagicLink(request, email);

      // Until its own deadline the abandoned poll checks every 250 ms. Had it
      // kept going, it would have taken the mail by then.
      const deadline = started + pollMs + 500;
      await new Promise((r) => setTimeout(r, Math.max(0, deadline - Date.now())));
      const next = await waitForLink(request, email, 300);
      expect(next.success, JSON.stringify(next)).toBe(true);
    });
  });
});
