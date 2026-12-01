/**
 * A second reporter on the action's own `--list` run: each project's `dependencies` and
 * `teardown`, and the `use.baseURL` and `use.extraHTTPHeaders` the harness binds, which
 * Playwright's JSON report leaves out of `config.projects`. Server evidence
 * needs them to keep a setup or teardown project's files out of runs of their own
 * (PQA-3201 PR 3). Bundled to `dist/list-projects.js`; dependency-free.
 */
import { writeFileSync } from "node:fs";
import type { FullConfig, Reporter } from "@playwright/test/reporter";

export default class ListProjects implements Reporter {
  onBegin(config: FullConfig): void {
    const file = process.env.PEEPS_PROJECTS_FILE;
    if (!file) return;
    // PQA-3201 A2: what the harness binds of each project's `use`, as resolved.
    const projects = config.projects.map((project) => ({
      name: project.name,
      dependencies: project.dependencies,
      teardown: project.teardown,
      use: { baseURL: project.use?.baseURL, extraHTTPHeaders: project.use?.extraHTTPHeaders },
    }));
    writeFileSync(file, JSON.stringify(projects), { mode: 0o600 });
  }

  printsToStdio(): boolean {
    return false;
  }
}
