// How a person's phrase ("retry a run") is matched against what an action is
// called ("runs.retry", "The owner retries the run").

const SMALL_WORDS = new Set(
  "a an the and or of to in on at for from by with it its this that any all".split(
    " ",
  ),
);

/** "organizationAdmin.inviteMember" as "organization-admin/invite-member". */
export const inWords = (name: string) =>
  name
    .replace(/([a-z\d])([A-Z])|([A-Z])(?=[A-Z][a-z])/g, "$1$3-$2")
    .toLowerCase()
    .replace(/\./g, "/")
    .replace(/_/g, "-");

/**
 * "retries" and "retry" are one word, as are "runs" and "running". "generated"
 * is not "generate": it says how a thing came to be.
 */
const stem = (word: string) =>
  word
    .replace(/ies$/, "y")
    .replace(/(?<=ss|sh|ch|us|[xz])es$/, "")
    .replace(/(?<=\p{L}{2})(?<!s)s$/u, "")
    .replace(/(?<=\p{L}{3})ing$/u, "")
    .replace(/(?<=\p{L}{3})e$/u, "")
    .replace(/([^aeiou\d])\1$/, "$1");

/** What a text says, without the words that carry nothing. */
export const mainWords = (text: string): string[] =>
  (inWords(text).match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((w) => !SMALL_WORDS.has(w))
    .map(stem);

/** Whether a text holds every main word of a phrase, in any order. */
export function saysPhrase(text: string, phrase: string): boolean {
  const said = mainWords(text);
  const words = mainWords(phrase);
  return words.length > 0 && words.every((w) => said.includes(w));
}
