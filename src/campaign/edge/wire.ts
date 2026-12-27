/**
 * What Peeps asks a campaign's job on a runner, and what the job answers, over
 * the agent bridge. Both sides hold this file (see `root-hash.ts`), and a job
 * whose copy differs is turned away when it attaches.
 *
 * A call is kept with the session, so nothing in one is a secret: a sign-in is
 * named by its role and a recorded answer by its place in the run that
 * recorded it, and the job looks both up in what it has itself.
 */
import type { Wait } from "./breaking-proxy";
import type { EdgeBreak } from "./edge-break";
import type { SharedApp } from "./request-rules";

/** What a job says of itself when it attaches, as `runnerInfo.campaign`. */
export interface CampaignJob {
  protocol: 1;
  edgeHash: string;
}

/** A request an earlier run of the same job saw: its place in `exchanges.json`. */
export interface RecordedAt {
  runId: string;
  index: number;
}

type Replaying = Extract<EdgeBreak, { recorded: unknown }>;
type LetIn = Extract<EdgeBreak, { kind: "let_in" }>;
type WithoutSecrets<T> = T extends { recorded: unknown }
  ? Omit<T, "recorded"> & { recorded: RecordedAt[] }
  : never;
export type WireBreak =
  | Exclude<EdgeBreak, Replaying | LetIn>
  | WithoutSecrets<Replaying>
  /** Roles in place of cookies; `refused` is null for a visitor. */
  | (Omit<LetIn, "refused" | "allowed"> & {
      refused: string | null;
      allowed: string;
    });

/** The app a run may reach, and what it may do there. */
export interface WireApp {
  origin: string;
  /** Besides the app's own, as `host[:port]`. */
  allowedHosts: string[];
  /** Set for an app other people use too. */
  shared: SharedApp | null;
  /** Regular expressions for paths that take a POST and change nothing. */
  notWrites: string[];
  answerWithinMs: number;
}

/** `campaign_run`: these specs, once, one test at a time, behind the proxy. */
export interface CampaignRunCall {
  /** Peeps' name for this run, new for each call. */
  runId: string;
  /** Specs, from the repository's root. */
  files: string[];
  app: WireApp;
  edge: WireBreak | null;
  /** A file that is in the checkout for this run only, and wasn't there. */
  overlay: { file: string; text: string } | null;
  timeoutMs: number;
  /**
   * A signed address to put the run's report at, a tar.gz of `report.json`, the
   * traces, `exchanges.json` and `waits.json`; without one the job sends none.
   * Traces are named from the archive's root. A run cut short has no `report.json`.
   * The bridge keeps an argument of this name apart and empties it as it is taken.
   */
  token?: string;
}

export interface CampaignRunAnswer {
  runId: string;
  /**
   * In the order Playwright ran them, a setup project's tests among them; empty
   * when it never got to one. A spec has a result for each project it runs in.
   */
  results: {
    /** From the repository's root. */
    file: string;
    /** The test's own, without its describes'. */
    title: string;
    /** Playwright's name for its project; "" for one without a name. */
    project: string;
    passed: boolean;
    /** The first failure, with colours taken out, cut to fit. */
    failure: string | null;
    /** Epoch milliseconds of the failure; null when it passed or never said. */
    failedAt: number | null;
    durationMs: number;
  }[];
  /**
   * Why this is not a whole run, whatever `results` holds: a spec that doesn't
   * load, the time ran out, or more results than an answer takes.
   */
  error: string | null;
  durationMs: number;
  broken: number;
  spoiled: string | null;
  heldBack: string | null;
  refusedHosts: string[];
  refusedRequests: string | null;
  /** Only those over `answerWithinMs`; the report has every one. */
  slow: Wait[];
  /** Null when none was asked for, or it was too big to send. */
  report: { bytes: number; sha256: string } | null;
}

/**
 * `campaign_sign_ins`: a sign-in for each role, made by the repository's own
 * `.peeps/campaign/sign-in`. Its answer is emptied as it is read.
 */
export interface CampaignSignInsCall {
  app: Pick<WireApp, "origin">;
  /** Role ids of the campaign's settings, without the visitor. */
  roles: string[];
}
export interface CampaignSignInsAnswer {
  signIns: {
    role: string;
    /** Playwright's `storageState`, as JSON; null when it could not be made. */
    storageState: string | null;
    /** What the repository's script said, when it could not. */
    problem: string | null;
  }[];
}
