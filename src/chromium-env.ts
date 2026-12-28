/**
 * Keeps the Chromium of Playwright 1.57 to 1.60 from crashing as it starts on
 * Linux.
 *
 * Those builds (Chromium 143 to 148) set `FC_FONTATIONS=1` from a pool thread
 * while other threads read the environment. When the environment has no room for
 * one more variable, glibc moves it and frees the old copy under the reader, and
 * the launch fails with "Target page, context or browser has been closed". With
 * the variable already set, Chromium's own write replaces it in place. "1" is
 * the value it sets, so the browser renders the same.
 *
 * Playwright 1.61 (Chromium 149) and later set it before any other thread
 * starts. Playwright older than 1.57 was not checked.
 */
export const CHROMIUM_ENV_VAR = "FC_FONTATIONS";

/** Any value prevents the crash, so one the job already has is kept. */
export function presetChromiumEnv(env: NodeJS.ProcessEnv): void {
  env[CHROMIUM_ENV_VAR] ??= "1";
}
