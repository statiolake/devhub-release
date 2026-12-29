/**
 * `[orchestrator] permissions`: the operations the person lets the
 * orchestrator run without asking them each time, as `devhub --tell`
 * command prefixes (`agent stop`, `task`).
 *
 * Claude Code's auto mode classifier does not take DevHub's charter or skill
 * as the person's permission — they come from the system side, not from the
 * person — and so refused the charter's own work (`agent stop`, `agent new`,
 * `escalation screen`) as "Destructive or Unwanted Actions". DevHub therefore
 * states the person's permission (`grantMessage`): fixed words, built only
 * from this list, put in the first user message of every orchestrator
 * session it starts (the router's start, each fork's delivery). It is
 * DevHub's own statement of the fact — the master set this permission in
 * the settings — never the person's speech passed on.
 *
 * Not as `--allowedTools` rules: the devhub CLI has dangerous commands too
 * (driving the browser), so the classifier still judges each call, the grant
 * in hand.
 *
 * Nothing irreversible is ever granted (`permissionProblem`): deleting data
 * or branches, force-pushing, merges, releases and deploys that reach other
 * people, and messages to outside services stay the person's to confirm.
 */

import { withAdded } from "./injectedTexts.js";
import { VERB_CARDS, type VerbCard } from "./verbCards.js";

/**
 * What the orchestrator may run unasked when `permissions` is not set: what
 * the verbs' cards say it may (`VerbCard.unasked`), in their order.
 */
export const DEFAULT_ORCHESTRATOR_PERMISSIONS: readonly string[] = [
  ...new Set(
    (Object.values(VERB_CARDS) as VerbCard[]).flatMap(({ unasked, spelled }) =>
      unasked === undefined
        ? []
        : // Another form of a verb (`agent wait --any`) goes by its words.
          [unasked === true ? spelled.replace(/ --.*$/u, "") : unasked],
    ),
  ),
];

/**
 * Words that make an entry irreversible or outward-facing, which the grant
 * never carries whatever the person wrote.
 */
export const IRREVERSIBLE_WORDS = [
  "delete",
  "remove",
  "rm",
  "force",
  "push",
  "merge",
  "release",
  "deploy",
  "publish",
  "send-external",
];

/** An entry's words: how many spaces are between them says nothing. */
const wordsOf = (entry: string): string[] => entry.trim().split(/\s+/);

/** Why an entry cannot be granted; undefined when it can. */
export function permissionProblem(entry: string): string | undefined {
  const words = wordsOf(entry);
  if (
    entry.trim() === "" ||
    !words.every((word) => /^[a-z][a-z-]*$/.test(word))
  )
    return `"${entry}" は devhub --tell のコマンドではありません。小文字の語で書いてください（例: "agent stop"）。`;
  const bad = words.find((word) => IRREVERSIBLE_WORDS.includes(word));
  if (bad !== undefined)
    return `"${entry}" は取り消せないか、ほかの人に届く操作（"${bad}"）なので、前もって許可できません。必要になるたびに、エージェントがエスカレーションで確認します。`;
  return undefined;
}

/** The entries that can be granted, trimmed, in order, once each. */
export function grantedPermissions(
  permissions: readonly string[],
): readonly string[] {
  const kept: string[] = [];
  for (const entry of permissions) {
    const one = wordsOf(entry).join(" ");
    if (permissionProblem(one) === undefined && !kept.includes(one))
      kept.push(one);
  }
  return kept;
}

/** The marker the grant starts with, so it is said once per message. */
export const GRANT_HEAD = "【マスターの許可】";

/**
 * The grant: the person's permission, in fixed words built only from
 * `permissions`. Undefined when nothing is granted.
 */
export function grantMessage(
  permissions: readonly string[],
): string | undefined {
  const granted = grantedPermissions(permissions);
  if (granted.length === 0) return undefined;
  return `${GRANT_HEAD}([orchestrator] permissions) 次の devhub --tell の操作は、マスターに確認せずに必要なときに実行してよい: ${granted.join(" / ")}。取り返しのつかない操作 (データやブランチの削除、force-push、マージ・リリース・デプロイ、外部への連絡) は含まない: それらはエスカレーションで聞く。`;
}

/** `text` with the grant after it (`withAdded`), unless it already has it. */
export function withPermissionGrant(
  text: string,
  permissions: readonly string[],
): string {
  const grant = grantMessage(permissions);
  if (grant === undefined || text.includes(GRANT_HEAD)) return text;
  return withAdded(text, grant);
}
