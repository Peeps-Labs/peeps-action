/** What the proxy can break, as plain data: it is planned elsewhere. */
import type { Exchange, TextPattern } from "./exchange";

export interface Occurrence {
  key: string;
  /** How many of that key come before it. */
  after: number;
}

export type EdgeBreak =
  | { kind: "refuse_write"; requests: Occurrence[] }
  | { kind: "lose_write"; requests: Occurrence[]; recorded: Exchange[] }
  /** Answered as it was before the test acted. */
  | { kind: "stale_read"; requests: Occurrence[]; recorded: Exchange[] }
  | { kind: "refuse_read"; requests: Occurrence[] }
  /**
   * Nothing at the edge: the trigger is done to an app that ignores it. Only
   * for an outcome no request brings, and only when no other break says more.
   */
  | { kind: "ignore_action" }
  | {
      kind: "hide_text";
      /** Hidden in the scripts from the start: a page can draw it again from there. */
      texts: TextPattern[];
      /** The first answer to hide it in too; null when only scripts hold it. */
      from: Occurrence | null;
    }
  | {
      kind: "let_in";
      /** The refused person's cookies; null for a visitor with none. */
      refused: string | null;
      allowed: string;
      /** Reads of the refused person's that are never answered, as when the app is slow. */
      hold?: string[];
    };
