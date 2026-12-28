/**
 * The Peeps action — the runner side of Peeps.
 *
 * Modes:
 *   inventory   post `playwright test --list` (pytest: `pytest --collect-only`;
 *               Appium: a mocha load of the WebdriverIO specs) to Peeps (what
 *               the repo's tests are)
 *   run         run the tests Peeps asked for and report them
 *   report      run this workflow's own tests and report them
 *   agent       host tools for a Peeps agent session
 *   attach-start, attach-finish
 *               report the workflow's own Playwright run, its command and
 *               reporters unchanged (`attach.ts`); never fail the job
 *   load        refuses and exits 1 in this release: load testing isn't
 *               available yet
 *   ci          the default; means `report`. A workflow_dispatch from Peeps
 *               always names its mode explicitly, so there is nothing to
 *               decide from the event here.
 */

import { readRunnerEnv, resolveMode, type RunnerEnv } from "./env";
import { runInventory } from "./inventory";
import { PeepsClient } from "./peeps";
import { runReport } from "./report";
import { runDispatched } from "./run";
import { exportDispatchedVariables, exportWorkflowVariables } from "./shared-variables";
import { runAgent } from "./agent";
import { runAppiumDispatched, runAppiumInventory, runAppiumReport } from "./appium";
import {
  ATTACH_FINISH_DEADLINE_MS,
  ATTACH_START_DEADLINE_MS,
  runAttachFinish,
  runAttachStart,
  runAttachStep,
} from "./attach";
import { warnIfBrowsersMissing } from "./browser-check";
import { presetChromiumEnv } from "./chromium-env";
import { PREVIEW_URL_VAR, dispatchedPreviewUrl, headSha, previewBaseUrl, takeGithubToken } from "./preview";
import { takeMatrixLeg } from "./three-sets";
import {
  resolveFramework,
  runPytestDispatched,
  runPytestInventory,
  runPytestReport,
} from "./pytest";

/**
 * Whether this ref is the repository's default branch. Falls back to the old
 * main/master guess when the default branch is not known: the event payload
 * did not say, or on Peeps runners PEEPS_DEFAULT_BRANCH was not passed.
 */
function onDefaultBranch(env: RunnerEnv): boolean {
  if (env.defaultBranch) return env.ref === `refs/heads/${env.defaultBranch}`;
  return env.ref === "refs/heads/main" || env.ref === "refs/heads/master";
}

async function main(): Promise<void> {
  // First, before anything can spawn: no test process, inventory or agent
  // tool may inherit the repository token (preview.ts).
  const githubToken = takeGithubToken(process.env);
  // And the job's matrix leg (A13): read, then out of the environment children copy.
  const matrixLeg = takeMatrixLeg(process.env);
  // Every process the action starts copies this environment, so any browser gets it.
  presetChromiumEnv(process.env);
  // The attach steps sit in the customer's own workflow, around their own test step, so
  // nothing in them may fail the job: not even an environment Peeps cannot read.
  const requested = resolveMode(process.env).trim();
  // The attach steps keep their own selection, from before load testing: INPUT_MODE first,
  // on GitLab too, so a GitLab attach step with PEEPS_MODE=ci stays an attach step.
  const attach = (process.env["INPUT_MODE"] ?? process.env.PEEPS_MODE ?? "").trim();
  if (attach === "attach-start" || attach === "attach-finish") {
    const deadline = Number(process.env.PEEPS_ATTACH_DEADLINE_MS) ||
      (attach === "attach-start" ? ATTACH_START_DEADLINE_MS : ATTACH_FINISH_DEADLINE_MS);
    await runAttachStep(async () => {
      const env = readRunnerEnv();
      if (attach === "attach-start") await runAttachStart(env);
      else await runAttachFinish(env, new PeepsClient(env));
    }, deadline);
    // A request Peeps never answered would otherwise hold the step open.
    process.exit(0);
  }
  // Load testing isn't available yet, so this mode refuses here: before the environment is
  // read, Peeps or OIDC is asked anything, variables are exported, the framework is resolved
  // or a browser probe spawns (test/load-refusal.test.ts). After the attach steps, which
  // never fail the job even when a GitLab job sets PEEPS_MODE=load (test/attach.test.ts).
  if (requested === "load") {
    console.error("::error::Load testing isn't available for this repository yet.");
    process.exit(1);
  }

  const env = readRunnerEnv();
  const peeps = new PeepsClient(env);
  // `ci` means `report`: a push or pull request reports its own run, and on the
  // default branch that run also refreshes the inventory. Peeps names the mode
  // explicitly on every workflow_dispatch it makes.
  const mode = env.mode === "ci" ? "report" : env.mode;
  console.log(
    `[peeps] mode=${mode} repo=${env.repository ?? "?"} sha=${env.sha?.slice(0, 7) ?? "?"} ref=${env.ref ?? "?"} peeps=${env.peepsUrl}`,
  );

  // The environment's "Send to CI" variables, masked, before any test is
  // listed or collected: a run Peeps started names its batch, a run the
  // workflow started its `peeps-environment` input (shared-variables.ts).
  if (mode === "run") env.sharedSecrets = await exportDispatchedVariables(env, peeps);
  if (mode === "report") env.sharedSecrets = await exportWorkflowVariables(env, peeps);

  // `preview: vercel` on a pull request: test that pull request's own preview.
  const previewUrl = await previewBaseUrl(mode, process.env, githubToken);
  if (previewUrl) process.env.BASE_URL = previewUrl;
  // A job Peeps started (a heal, a run): the checked-out commit's preview, for
  // where Peeps sends no BASE_URL (environment.ts).
  const dispatched = await dispatchedPreviewUrl(mode, process.env, githubToken, () => headSha(env.workspace));
  if (dispatched) process.env[PREVIEW_URL_VAR] = dispatched;

  // A pytest or Appium suite takes its own path through every mode that runs
  // tests; a Playwright one falls through to the switch below, exactly as before.
  const framework = mode === "agent" ? "playwright" : resolveFramework(env);
  if (framework === "pytest" || framework === "appium") {
    console.log(`[peeps] framework=${framework}`);
    const path =
      framework === "pytest"
        ? { inventory: runPytestInventory, report: runPytestReport, run: runPytestDispatched }
        : { inventory: runAppiumInventory, report: runAppiumReport, run: runAppiumDispatched };
    switch (mode) {
      case "inventory":
        await path.inventory(env, peeps);
        return;
      case "report":
        if (onDefaultBranch(env)) {
          await path.inventory(env, peeps).catch((error: unknown) =>
            console.log(`[peeps] inventory skipped: ${String(error)}`),
          );
        }
        await path.report(env, peeps);
        return;
      case "run":
        await path.run(env, peeps);
        return;
      default:
        throw new Error(`unknown mode ${mode}`);
    }
  }

  // Every mode but inventory launches browsers (`--list` launches none).
  // A pytest or Appium agent session never starts Node Playwright, so its
  // browsers are not this check's business.
  const agentFramework = mode === "agent" ? resolveFramework(env) : null;
  if (mode !== "inventory" && agentFramework !== "pytest" && agentFramework !== "appium") {
    await warnIfBrowsersMissing(env.workingDirectory, env.platform);
  }

  switch (mode) {
    case "inventory":
      await runInventory(env, peeps);
      return;
    case "report":
      // A run on the default branch is also the freshest inventory there is.
      // The branch comes from the event payload rather than being guessed:
      // hardcoding main/master silently skipped this for every repository that
      // uses anything else, and Peeps mirrors only the default branch, so those
      // customers never got a runner-side inventory at all.
      if (onDefaultBranch(env)) {
        await runInventory(env, peeps).catch((error: unknown) =>
          console.log(`[peeps] inventory skipped: ${String(error)}`),
        );
      }
      await runReport(env, peeps, { matrixLeg });
      return;
    case "run":
      await runDispatched(env, peeps);
      return;
    case "agent":
      await runAgent(env, peeps);
      return;
    default:
      throw new Error(`unknown mode ${mode}`);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`::error::${message}`);
  process.exit(1);
});
