/**
 * Asks the scanner's process for the project's total-reset route (`contract.ts`): the parser
 * never loads in the action's own process. Past its budget, or failing, there is none, so no
 * decision relies on a reset (PQA-3201 A11).
 */
import path from "node:path";
import { runBundled } from "../../reach/process";
import type { TestEffects } from "./bound-types";

const BUDGET_MS = 10_000;

export async function workspaceResetPath(workspace: string, specs: string[], options: { budgetMs?: number; scanner?: string } = {}): Promise<string | null> {
  return (await workspaceFixtureFacts(workspace, specs, options)).resetPath;
}

/** The project's reset route and whether its fixture's teardown is proven (`contract.ts`); unread, neither. */
export async function workspaceFixtureFacts(workspace: string, specs: string[], options: { budgetMs?: number; scanner?: string } = {}): Promise<{ resetPath: string | null; teardownProven: boolean }> {
  const answer = await runBundled<{ resetPath: string | null; teardownProven?: boolean }>(
    options.scanner ?? path.join(__dirname, "reach.js"),
    { kind: "resetRoute", root: workspace, specs },
    options.budgetMs ?? BUDGET_MS,
  ).catch(() => null);
  if (!answer || answer === "timeout" || typeof answer.resetPath !== "string") return { resetPath: null, teardownProven: false };
  return { resetPath: answer.resetPath, teardownProven: answer.teardownProven === true };
}

/**
 * The total-reset route, the spec files whose own code calls it (A11's contracts) and each
 * spec's direct store effects, for the recording's v3 footprints (A12); null when the scanner
 * couldn't answer. `contracts` is null when the reset route isn't resolved or a spec or fixture
 * module couldn't be read; `direct` null when the effects couldn't be read in time. Read from the
 * tracked files as they are before the tests run, when given (review sol 4).
 */
export async function workspaceContracts(
  workspace: string,
  specs: string[],
  options: { budgetMs?: number; scanner?: string; files?: string[] } = {},
): Promise<{ resetPath: string | null; teardownProven: boolean; resetBlind: boolean; contracts: string[] | null; direct: Record<string, TestEffects> | null } | null> {
  const answer = await runBundled<{ resetPath: string | null; teardownProven?: boolean; resetBlind?: boolean; contracts?: string[] | null; direct?: Record<string, TestEffects> | null }>(
    options.scanner ?? path.join(__dirname, "reach.js"),
    { kind: "resetRoute", root: workspace, specs, direct: true, ...(options.files ? { files: options.files } : {}), deadlineMs: Math.max(1_000, (options.budgetMs ?? BUDGET_MS) - 2_000) },
    options.budgetMs ?? BUDGET_MS,
  ).catch(() => null);
  if (!answer || answer === "timeout") return null;
  const resetPath = typeof answer.resetPath === "string" ? answer.resetPath : null;
  const direct = answer.direct && typeof answer.direct === "object" ? answer.direct : null;
  return { resetPath, teardownProven: resetPath !== null && answer.teardownProven === true, resetBlind: resetPath !== null && answer.resetBlind === true, contracts: Array.isArray(answer.contracts) ? answer.contracts : null, direct };
}
