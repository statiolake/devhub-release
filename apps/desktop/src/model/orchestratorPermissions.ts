/**
 * `[orchestrator] permissions`: the operations the person lets the orchestrator
 * run without asking them each time, as `devhub --tell` command prefixes
 * (`docs/orchestrator.md`, "The person's permission: `[orchestrator]
 * permissions`").
 *
 * The grant is DevHub's own statement of the fact that the master set this
 * permission, never the person's speech passed on.
 *
 * Nothing irreversible is ever granted (`permissionProblem`).
 */

import {
  IRREVERSIBLE,
  IRREVERSIBLE_IS,
  IRREVERSIBLE_WORDS,
} from "./irreversibleActs.js";
import { withAdded } from "./injectedTexts.js";
import { VERB_CARDS, type VerbCard } from "./verbCards.js";

/** When `permissions` is not set, in the order of the verbs' cards. */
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

/** How many spaces are between them says nothing. */
const wordsOf = (entry: string): string[] => entry.trim().split(/\s+/);

/** Undefined when it can be granted. */
export function permissionProblem(entry: string): string | undefined {
  const words = wordsOf(entry);
  if (
    entry.trim() === "" ||
    !words.every((word) => /^[a-z][a-z-]*$/.test(word))
  )
    return `"${entry}" は devhub --tell のコマンドではありません。小文字の語で書いてください（例: "agent stop"）。`;
  const bad = words.find((word) => IRREVERSIBLE_WORDS.includes(word));
  if (bad !== undefined)
    return `"${entry}" は${IRREVERSIBLE_IS}操作（"${bad}"）なので、前もって許可できません。必要になるたびに、エージェントがエスカレーションで確認します。`;
  return undefined;
}

/** Trimmed, in order, once each. */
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

/** Said once per message. */
export const GRANT_HEAD = "【マスターの許可】";

/**
 * The person's permission, in fixed words built only from `permissions`.
 * Undefined when nothing is granted.
 */
export function grantMessage(
  permissions: readonly string[],
): string | undefined {
  const granted = grantedPermissions(permissions);
  if (granted.length === 0) return undefined;
  return `${GRANT_HEAD}([orchestrator] permissions) 次の devhub --tell の操作は、マスターに確認せずに必要なときに実行してよい: ${granted.join(" / ")}。取り返しのつかない操作 (${IRREVERSIBLE.ja}) は含まない: それらはエスカレーションで聞く。`;
}

/** Unless `text` already has it. */
export function withPermissionGrant(
  text: string,
  permissions: readonly string[],
): string {
  const grant = grantMessage(permissions);
  if (grant === undefined || text.includes(GRANT_HEAD)) return text;
  return withAdded(text, grant);
}
