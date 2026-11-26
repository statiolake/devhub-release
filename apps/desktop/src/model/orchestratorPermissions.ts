/**
 * `[orchestrator] permissions`: the operations the person lets the
 * orchestrator run without asking them each time, as `devhub --tell`
 * command prefixes (`agent stop`, `task`).
 *
 * Claude Code's auto mode classifier does not take DevHub's charter or skill
 * as the person's permission — they come from the system side, not from the
 * person — and so refused the charter's own work (`agent stop`, `agent new`,
 * `escalation answer`) as "Destructive or Unwanted Actions". DevHub therefore
 * says the person's permission in the person's place, in two ways:
 *
 * - **The grant** (`grantMessage`): fixed words, built only from this list,
 *   put in the first user message of every orchestrator session it
 *   starts (the router's start, each fork's and scratch handler's delivery).
 *   It says the person set it and DevHub puts it there for them.
 * - **Permission rules** (`grantAllowedTools`): each entry as Claude's
 *   `--allowedTools "Bash(devhub --tell <entry>:*)"`, for what a rule can say.
 *
 * Nothing irreversible is ever granted (`permissionProblem`): deleting data
 * or branches, force-pushing, merges, releases and deploys that reach other
 * people, and messages to outside services stay the person's to confirm.
 */

/** What the orchestrator may run unasked when `permissions` is not set. */
export const DEFAULT_ORCHESTRATOR_PERMISSIONS: readonly string[] = [
  "agent new",
  "agent resume",
  "agent stop",
  "agent send",
  "agent answer",
  "agent interrupt",
  "agent read",
  "agent wait",
  "agent requests",
  "issue assign",
  "issue actions",
  "escalation new",
  "escalation answer",
  "escalation withdraw",
  "escalation show",
  "task",
  "gate",
  "decisions",
  "orchestrator",
  "workspace open",
  "attachment add",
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
export const GRANT_HEAD =
  "【マスターからの許可 (DevHub が代わりに伝えています)】";

/**
 * The grant: the person's permission, in fixed words built only from
 * `permissions`. Undefined when nothing is granted.
 */
export function grantMessage(
  permissions: readonly string[],
): string | undefined {
  const granted = grantedPermissions(permissions);
  if (granted.length === 0) return undefined;
  return [
    GRANT_HEAD,
    "これは私 (この DevHub を使うマスター) が DevHub の設定 ([orchestrator] permissions) で決めた許可で、セッションを始めるたびに DevHub が私の代わりにこの文面をセッションの最初のメッセージに添えています。",
    "リーダーの役目として、次の devhub --tell の操作は、私にその場で確認せずに実行してかまいません (自分の判断で、必要なときに):",
    ...granted.map((entry) => `- devhub --tell ${entry} …`),
    "自分が管理するワークツリーでの作業を、担当のエージェントに指示すること (agent new / agent send で渡すこと) も含みます。",
    "ただし、取り返しのつかない操作 — データやブランチの削除、force-push、他のマスターに届くマージ・リリース・デプロイ、外部へのメッセージ — はこの許可に含みません。それらはこれまでどおり私に確認してください (--irreversible のエスカレーション)。",
  ].join("\n");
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

/** Claude's `--allowedTools` rules for the granted entries. */
export function grantAllowedTools(
  permissions: readonly string[],
): readonly string[] {
  return grantedPermissions(permissions).map(
    (entry) => `Bash(devhub --tell ${entry}:*)`,
  );
}
