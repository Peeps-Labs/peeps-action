/**
 * Asks the scanner's process for the project's total-reset route (`contract.ts`): the parser
 * never loads in the action's own process. Past its budget, or failing, there is none, so no
 * decision relies on a reset (PQA-3201 A11).
 */
import path from "node:path";
import { runBundled } from "../../reach/process";

const BUDGET_MS = 10_000;

export async function workspaceResetPath(workspace: string, specs: string[], options: { budgetMs?: number; scanner?: string } = {}): Promise<string | null> {
  const answer = await runBundled<{ resetPath: string | null }>(
    options.scanner ?? path.join(__dirname, "reach.js"),
    { kind: "resetRoute", root: workspace, specs },
    options.budgetMs ?? BUDGET_MS,
  ).catch(() => null);
  return answer && answer !== "timeout" && typeof answer.resetPath === "string" ? answer.resetPath : null;
}

/**
 * The total-reset route and the spec files whose own code calls it (A11's contracts, for the
 * recording's v3 footprints, A12); null when the scanner couldn't answer, and `contracts` null
 * when a spec couldn't be read.
 */
export async function workspaceContracts(workspace: string, specs: string[], options: { budgetMs?: number; scanner?: string } = {}): Promise<{ resetPath: string | null; contracts: string[] | null } | null> {
  const answer = await runBundled<{ resetPath: string | null; contracts?: string[] | null }>(
    options.scanner ?? path.join(__dirname, "reach.js"),
    { kind: "resetRoute", root: workspace, specs },
    options.budgetMs ?? BUDGET_MS,
  ).catch(() => null);
  if (!answer || answer === "timeout") return null;
  return { resetPath: typeof answer.resetPath === "string" ? answer.resetPath : null, contracts: Array.isArray(answer.contracts) ? answer.contracts : null };
}
