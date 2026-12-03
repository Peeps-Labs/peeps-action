import {
  test as base,
  expect,
  type APIRequestContext,
  type BrowserContext,
} from "@playwright/test";
import { MAIL_PROVIDER_ENV } from "../lib/mail-route";

/**
 * Every spec imports `test` and `expect` from here, never from
 * @playwright/test: this `test` resets the server's state before every test.
 *
 * The bench keeps all its state in process memory (lib/process-state.ts), and
 * one server serves the whole suite. Without the reset a test inherits whatever
 * earlier tests left: a variant override, a leased camera, a saved draft, a
 * work order. Then whether it passes depends on which tests ran before it, and
 * a run that leaves some tests out can pass or fail for reasons its own tests
 * never touched.
 *
 * Lint keeps it that way (eslint.config.mjs): `test` only from here, by that
 * name; specs import only from here, node:* and ../lib/ (which can't import
 * Playwright); no `.use` and no `.extend` (but expect.extend) outside this
 * file; no `.configure`, which could turn retries back on; no
 * test.beforeAll/afterAll, no worker fixtures and no module-level containers,
 * since state they hold would outlive one test.
 *
 * Only these names leave this file: a wildcard re-export of @playwright/test
 * would hand specs its unextended `_baseTest` too.
 */
export { expect };
export type { APIRequestContext, APIResponse, Page } from "@playwright/test";

// The contract tests run against the fake inbox. With a mail provider in this
// env as well, a server Playwright starts (webServer inherits it) or one
// started from the same shell would send real mail; refuse before any test
// runs. The server refuses too (chooseDelivery in lib/mail-route.ts).
const mailInEnv = MAIL_PROVIDER_ENV.filter((name) => process.env[name]);
if (process.env.BENCH_FAKE_INBOX === "1" && mailInEnv.length > 0) {
  throw new Error(
    `Refusing to run the contract tests: BENCH_FAKE_INBOX=1 and ${mailInEnv.join(", ")} set. ` +
      "They would send real mail. Unset the mail provider variables for the test run and the server.",
  );
}

const admin = { "x-bench-admin-token": process.env.BENCH_ADMIN_TOKEN ?? "" };

const RESET_FAILED = [
  "POST /api/bench/test-reset must answer 200 before every test, so no test sees another's leftovers.",
  "A 404 means the server was started without BENCH_TEST_RESET=1, or with a different BENCH_ADMIN_TOKEN.",
  "playwright.config.ts sets BENCH_TEST_RESET=1 on the server it starts, but reuseExistingServer reuses one",
  "already on :3200: stop it, or restart it with BENCH_TEST_RESET=1. Every test fails until the reset answers.",
].join("\n");

/** Playwright's own lists of open browser and API request contexts (see the teardown below). */
type OpenContexts = { _allContexts?: () => BrowserContext[] };
type OpenRequests = { _contexts?: Set<APIRequestContext> };

export const test = base.extend<{ freshState: void }>({
  freshState: [
    async ({ request, playwright }, use, testInfo) => {
      // Marked failed until the reset answers, so the reporter can tell a
      // failed reset from a test that never came through here.
      const mark = {
        type: "fresh-state-failed",
        description: "POST /api/bench/test-reset did not answer 200",
      };
      testInfo.annotations.push(mark);
      const res = await request.post("/api/bench/test-reset", {
        headers: admin,
      });
      expect(res.status(), RESET_FAILED).toBe(200);
      const { cleared } = (await res.json()) as { cleared: string[] };
      // Proof the reset ran (bench-tests/fresh-state-reporter.ts checks it).
      mark.type = "fresh-state";
      mark.description = cleared.length
        ? `cleared ${cleared.join(", ")}`
        : "nothing to clear";

      await use();

      // Contexts the test opened and never closed: their pages could still
      // send requests into the next test's fresh state. The test's own
      // `context` is already closed by now; auto fixtures tear down last.
      // Asking for `browser` here would launch Chromium for API-only tests
      // too, so this reads the contexts Playwright already has open, the way
      // its own runner finds leftovers (ArtifactsRecorder in playwright/lib).
      const open = (playwright as unknown as OpenContexts)._allContexts;
      if (typeof open !== "function") {
        throw new Error(
          "Playwright no longer has _allContexts(): bench-tests/fixtures.ts needs another way to close contexts a test left open.",
        );
      }
      await Promise.all(open.call(playwright).map((c) => c.close()));

      // The same for API request contexts the test made with
      // playwright.request.newContext(), whose requests could still be
      // running. Its own `request` tears down after this fixture, so it stays.
      const requests = (playwright.request as unknown as OpenRequests)._contexts;
      if (!(requests instanceof Set)) {
        throw new Error(
          "Playwright no longer has request._contexts: bench-tests/fixtures.ts needs another way to dispose request contexts a test left open.",
        );
      }
      await Promise.all(
        [...requests].filter((c) => c !== request).map((c) => c.dispose()),
      );
    },
    { auto: true },
  ],
});
