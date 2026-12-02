import { test, expect, type APIRequestContext } from "./fixtures";

/**
 * 16 · timing/fleet-status — the challenge's claim is that `?seed=&p=` gives a
 * REPRODUCIBLE slow rate: the same seed walks the same fast/slow sequence over
 * `n`, on every run and every build. The contract test in challenges.spec.ts
 * covers only p=0 and p=1; these pin the sequence itself.
 *
 * The sequences are pinned literally, not recomputed from lib/seeded.ts, so a
 * change to the generator that reshuffles every seed fails here instead of
 * silently changing which loads a benchmark run saw as slow.
 */
const url = "/c/timing/fleet-status";
const MS = 1_200;

/** Load draw `n` and say whether the server held it for the delay. */
async function isSlow(
  request: APIRequestContext,
  params: Record<string, string | number>,
): Promise<boolean> {
  const qs = new URLSearchParams(
    Object.entries(params).map(([k, v]) => [k, String(v)]),
  );
  const t0 = Date.now();
  const res = await request.get(`${url}?${qs}`);
  const elapsed = Date.now() - t0;
  expect(res.status()).toBe(200);
  expect(await res.text()).toContain("Telemetry loaded");
  return elapsed >= MS;
}

test.describe("16 · timing/fleet-status · seeded sequence", () => {
  test("seed 42 at p=0.3 is slow on exactly draws 4, 6, 10, 14 and 18 of 20", async ({
    request,
  }) => {
    test.setTimeout(60_000);
    const slow: number[] = [];
    for (let n = 0; n < 20; n++) {
      if (await isSlow(request, { seed: 42, p: 0.3, ms: MS, n })) slow.push(n);
    }
    expect(slow).toEqual([4, 6, 10, 14, 18]);
  });

  test("walking the same draws twice gives the same answers", async ({ request }) => {
    const walk = async () => {
      const out: boolean[] = [];
      for (const n of [3, 4, 5, 6]) {
        out.push(await isSlow(request, { seed: 42, p: 0.3, ms: MS, n }));
      }
      return out;
    };
    const first = await walk();
    expect(first).toEqual([false, true, false, true]);
    expect(await walk()).toEqual(first);
  });

  test("another seed walks another sequence", async ({ request }) => {
    const out: boolean[] = [];
    for (let n = 0; n < 4; n++) {
      out.push(await isSlow(request, { seed: 7, p: 0.3, ms: MS, n }));
    }
    expect(out).toEqual([true, true, false, false]);
  });

  test("with no parameters the page is draw 0 of seed 42 at p=0.3: fast", async ({
    page,
  }) => {
    const t0 = Date.now();
    await page.goto(url);
    expect(Date.now() - t0).toBeLessThan(5_000);
    await expect(page.getByText("Telemetry loaded")).toBeVisible();
    await expect(page.locator('[data-region="fleet"] tr')).toHaveCount(3);
  });
});
