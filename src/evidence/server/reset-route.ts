/**
 * Asks the scanner's process for the project's total-reset route (`contract.ts`): the parser
 * never loads in the action's own process. Past its budget, or failing, there is none, so no
 * decision relies on a reset (PQA-3201 A11).
 */
import path from "node:path";
import { runBundled } from "../../reach/process";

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
