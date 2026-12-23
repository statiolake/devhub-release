/**
 * Why a collection's entry (a workspace source, a profile), with what is typed
 * in one of its fields, or a table of the settings, is not one, and what a
 * filesystem source can look for.
 */

import type {
  ConfigPart,
  DeclaredKey,
  Entries,
} from "../model/configTables/declare";
import { wrongIn } from "../model/configTables/fileValues";
import type { WorkspaceKind } from "../model/configTables/workspaceSources";
import { diagnosticReason } from "../model/diagnosticReason";
import { samePath } from "../model/tomlPath";

/**
 * Why `next` cannot be the entry at `at` of `part`, whose entries are
 * `entries`: the first thing its declaration refuses, in the words of a
 * refused save; undefined: it can. What was wrong of it before is not what is
 * typed now. `another`: what the entries are called.
 */
export function entryProblem<T>(
  part: ConfigPart & Entries,
  entries: readonly T[],
  at: number,
  next: T,
  another: string,
): string | undefined {
  const wrong = wrongIn(part, withEntryAt(entries, at, next), [part.name]);
  if (wrong === undefined) return undefined;
  const before = wrongIn(part, entries, [part.name]);
  if (before !== undefined && samePath(before.path, wrong.path))
    return undefined;
  // Which two they are is said for the file, by their places in it.
  return wrong.refusal.code === "duplicate_identity"
    ? `その識別子はほかの${another}で使われています。`
    : diagnosticReason(wrong.refusal);
}

/** Why `value` cannot be what the settings have as `part`, in the words of a refused save; undefined: it can. */
export function partProblem(
  part: DeclaredKey,
  value: unknown,
): string | undefined {
  const wrong = wrongIn(part, value, []);
  return wrong === undefined ? undefined : diagnosticReason(wrong.refusal);
}

/** `list` with `one` at `at`, which is one past the last for a new one (`TokenList`). */
export function withEntryAt<T>(
  list: readonly T[],
  at: number,
  one: T,
): readonly T[] {
  return [...list.slice(0, at), one, ...list.slice(at + 1)];
}

/**
 * The four things a filesystem source can look for.
 *
 * The config allows any non-empty set of kinds *except* one mixing `directory`
 * with a git kind — the loader refuses that combination outright. Three
 * independent checkboxes could therefore be ticked into a config that could not
 * be saved, with the refusal arriving later and naming `kinds`. A popup over
 * the four sets that are actually legal cannot express the illegal one at all,
 * which is the difference between validating a mistake and not offering it.
 */
export type MatchChoice =
  | "directory"
  | "git_repository"
  | "git_worktree"
  | "git_both";

export const MATCH_CHOICES: readonly (readonly [MatchChoice, string])[] = [
  ["directory", "すべてのフォルダ"],
  ["git_repository", "Git リポジトリ"],
  ["git_worktree", "Git ワークツリー"],
  ["git_both", "Git リポジトリとワークツリー"],
];

export function workspaceKindsOf(choice: MatchChoice): WorkspaceKind[] {
  return choice === "git_both" ? ["git_repository", "git_worktree"] : [choice];
}

export function choiceOf(kinds: readonly WorkspaceKind[]): MatchChoice {
  const git = kinds.filter((kind) => kind !== "directory");
  if (git.length === 2) return "git_both";
  if (git.length === 1) return git[0] as MatchChoice;
  return "directory";
}
