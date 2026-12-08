/**
 * What a value in `config.toml` has to be, said in the window's own words.
 *
 * The authority is `model/config.ts`: it validates the whole file before any of
 * it is adopted, and a value that gets past this module still has to get past
 * that one. This module exists because the loader lives in the main process and
 * imports `node:fs`, so the Settings page cannot call it — and because a
 * refusal that arrives after a round trip, phrased as a diagnostic code, is not
 * something a person can act on while they are still typing.
 *
 * Two statements of one rule is exactly the arrangement that rots. So it is not
 * left to trust: `rules.test.ts` runs every sentence here against the real
 * validator over a corpus of values and fails if the two ever disagree about
 * what is acceptable. Add a rule here, add it to the corpus.
 *
 * The sentences are also what a refused save says (`ruleMessage`), so the field
 * and the notice cannot describe the same rule two different ways.
 */

import {
  dateTemplateAmbiguity,
  dateTemplateBracketsBalance,
} from "../model/dateTemplate";

export const ID_RULE =
  "識別子は小文字で始め、小文字、数字、ダッシュ、アンダースコアを使う — 64 文字以内。";

export const DUPLICATE_RULE =
  "2 つの項目が同じ識別子です。識別子はそれぞれ一意にしてください。";

export const RUNTIME_RULE =
  "ランタイムは PATH から探すコマンド名か、絶対パス（または ~/ で始まるパス）です。空にはできません。";

export const SOCKET_RULE =
  "tmux のソケット名には英字、数字、ドット、ダッシュ、アンダースコアを使い、64 文字以内で、空にはできません。";

export const TMUX_ARGUMENT_RULE =
  "使える tmux のオプションは -u と -2 だけ。ほかのオプションでは DevHub が別のサーバーを向く可能性がある。";

export const WORKSPACE_PATH_RULE =
  "フォルダは絶対パス、または ~/ で始まるパス（または ~ だけ）。";

export const SCRATCH_DAILY_RULE =
  "scratch.daily は日付トークン（YYYY、MM、DD、…。[text] はそのままの文字列）で 1 日 1 フォルダを指す絶対パスか ~/ のパス（例: ~/junk/YYYYMMDD）。";

export const RESUME_MESSAGE_RULE =
  "使用量の上限リセット後に送るメッセージは空にできず、ヌル文字も使えません。";

export const PROJECT_DIRECTORY_RULE =
  "projects.directory は絶対パス、または ~/ で始まるパス（または ~ だけ）で、書いたとおりに使う。";

export const DATE_TEMPLATE_RULE =
  "日付のパスの角括弧は開きと閉じが対になっていること。括弧内の文字列はそのまま使う。";

/**
 * The rule for a word with a token in it.
 *
 * Named separately from `DATE_TEMPLATE_RULE` because it is a different
 * mistake, and the sentence that helps is different: the brackets are not
 * unbalanced, they are missing.
 */
export const DATE_TOKEN_RULE =
  "日付でないフォルダ名は角括弧で囲む: `summaries` は `mm` を含むので展開されてしまうが、`[summaries]` ならそのまま使う。";

export const EXCLUDE_NAME_RULE =
  "除外する名前は単なるフォルダ名: スラッシュやワイルドカードは使えません。";

export const DISPLAY_NAME_RULE = "名前は空にできません。";

export const ENVIRONMENT_NAME_RULE =
  "変数名は英字かアンダースコアで始め、英字、数字、アンダースコアを使う。";

export const TEXT_RULE = "その値にヌル文字は使えません。";

const hasNull = (value: string): boolean => value.includes("\0");

export function idProblem(value: string): string | undefined {
  return /^[a-z][a-z0-9_-]{0,63}$/.test(value) ? undefined : ID_RULE;
}

export function runtimeProblem(value: string): string | undefined {
  if (hasNull(value)) return TEXT_RULE;
  const valid =
    value.startsWith("/") ||
    value === "~" ||
    value.startsWith("~/") ||
    (value.length > 0 && !value.includes("/"));
  return valid ? undefined : RUNTIME_RULE;
}

export function socketProblem(value: string): string | undefined {
  const valid =
    value.length > 0 && value.length <= 64 && /^[A-Za-z0-9_.-]+$/.test(value);
  return valid ? undefined : SOCKET_RULE;
}

/** An empty field is the unset key (derive the folder from the sources), not a value. */
export function projectDirectoryProblem(value: string): string | undefined {
  if (hasNull(value)) return TEXT_RULE;
  const valid =
    value.length === 0 ||
    value.startsWith("/") ||
    value === "~" ||
    value.startsWith("~/");
  return valid ? undefined : PROJECT_DIRECTORY_RULE;
}

export function workspacePathProblem(value: string): string | undefined {
  if (hasNull(value)) return TEXT_RULE;
  const valid =
    value.length > 0 &&
    value !== "~user" &&
    (value.startsWith("/") || value === "~" || value.startsWith("~/"));
  return valid ? undefined : WORKSPACE_PATH_RULE;
}

/**
 * A dated path: a workspace path, plus balanced brackets, plus no word with a
 * token hiding in it.
 *
 * Three rules rather than one because they are three different mistakes, and
 * the sentence that helps is different for each: "that is not a full path",
 * "you opened a bracket and did not close it", and "that folder name is about
 * to turn into a date". All three are the rules the loader applies, read from
 * the same functions, so the field cannot accept a value the file would
 * refuse.
 */
export function dateTemplateProblem(value: string): string | undefined {
  const path = workspacePathProblem(value);
  if (path !== undefined) return path;
  if (!dateTemplateBracketsBalance(value)) return DATE_TEMPLATE_RULE;
  return dateTemplateAmbiguity(value) === undefined
    ? undefined
    : DATE_TOKEN_RULE;
}

export function excludeNameProblem(value: string): string | undefined {
  const valid =
    value.length > 0 &&
    !hasNull(value) &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !/[*?[\]{}]/.test(value);
  return valid ? undefined : EXCLUDE_NAME_RULE;
}

export function displayNameProblem(value: string): string | undefined {
  if (hasNull(value)) return TEXT_RULE;
  return value.trim().length === 0 ? DISPLAY_NAME_RULE : undefined;
}

export function environmentNameProblem(value: string): string | undefined {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value)
    ? undefined
    : ENVIRONMENT_NAME_RULE;
}

/** Command arguments and agent arguments: anything but a null byte. */
export function argumentProblem(value: string): string | undefined {
  return hasNull(value) ? TEXT_RULE : undefined;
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

export type WorkspaceKind = "directory" | "git_repository" | "git_worktree";

export function kindsOf(choice: MatchChoice): WorkspaceKind[] {
  return choice === "git_both" ? ["git_repository", "git_worktree"] : [choice];
}

export function choiceOf(kinds: readonly WorkspaceKind[]): MatchChoice {
  const git = kinds.filter((kind) => kind !== "directory");
  if (git.length === 2) return "git_both";
  if (git.length === 1) return git[0] as MatchChoice;
  return "directory";
}
