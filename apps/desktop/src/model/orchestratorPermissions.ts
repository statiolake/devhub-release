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

/**
 * What the orchestrator may run unasked when `permissions` is not set: every
 * leader command of `devhub --tell` (its usage's orchestrator section) and
 * the agent and issue work the charter gives it. A command DevHub retired
 * is never here; `orchestratorPermissions.test.ts` holds the list to the
 * CLI both ways.
 */
export const DEFAULT_ORCHESTRATOR_PERMISSIONS: readonly string[] = [
  "agent new",
  "agent resume",
  "agent stop",
  "agent send",
  "agent forward",
  "agent answer",
  "agent interrupt",
  // Not `agent goal`: a goal keeps another Agent working on its own until it
  // is met. Granted only where the person lists it; whether the default
  // carries it is theirs to decide (`docs/orchestrator.md`, "The person's
  // permission").
  "agent read",
  "agent wait",
  "agent requests",
  "issue assign",
  "issue actions",
  "escalation new",
  "escalation screen",
  "escalation reraise",
  "escalation withdraw",
  "escalation show",
  "escalation list",
  "escalation edit",
  // A trouble on DevHub: every verb of the noun, each by name like the
  // escalation's, so a renamed verb fails the test rather than staying
  // granted under a word the CLI no longer reads (statiolake/devhub#255).
  "trouble new",
  "trouble list",
  "trouble show",
  "trouble edit",
  "trouble separate",
  "trouble resolve",
  "trouble pass",
  // The leader's memory: read, a line rewritten or forgotten (never
  // `delete`, a word the grant never carries).
  "memory show",
  "memory edit",
  "memory forget",
  // `task gate …` is under `task`: there is no `gate` verb.
  "task",
  "orchestrator",
  "board",
  "status",
  "workspace open",
  "link agent",
];

/**
 * Words that make an entry irreversible or outward-facing, which the grant
 * never carries whatever the person wrote.
 */
const IRREVERSIBLE = [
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

/** Why an entry cannot be granted; undefined when it can. */
export function permissionProblem(entry: string): string | undefined {
  const words = entry.trim().split(/\s+/);
  if (
    entry.trim() === "" ||
    !words.every((word) => /^[a-z][a-z-]*$/.test(word))
  )
    return `"${entry}" is not a devhub --tell command (lowercase words, like "agent stop")`;
  const bad = words.find((word) => IRREVERSIBLE.includes(word));
  if (bad !== undefined)
    return `"${entry}" is irreversible or reaches other people ("${bad}"), which stays the person's to confirm`;
  return undefined;
}

/** The entries that can be granted, trimmed, in order, once each. */
export function grantedPermissions(
  permissions: readonly string[],
): readonly string[] {
  const kept: string[] = [];
  for (const entry of permissions) {
    const one = entry.trim().split(/\s+/).join(" ");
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

/**
 * `text` with the grant after it, unless it already has it: after, so a
 * message that invokes a skill (`/make-progress …`) still starts with it.
 */
export function withGrant(
  text: string,
  permissions: readonly string[],
): string {
  const grant = grantMessage(permissions);
  if (grant === undefined || text.includes(GRANT_HEAD)) return text;
  return `${text}\n\n---\n\n${grant}`;
}
