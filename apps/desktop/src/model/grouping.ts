/**
 * What putting an Agent together with another, or into the group, does
 * (`docs/group-chat.md`, "Making a group of Agents"): the one rule, and its
 * words, which the drag says before it is let go, the quick pick says on
 * each row, and main carries out.
 *
 * A Workspace has one group. So two Agents of whom neither is in it are
 * made a group while it has no member, and otherwise join the ones who are
 * there; one who is in it brings the other in. Who may join is
 * `GroupService`'s to say (`refusal`), here as on the group's own page.
 */

import type { AgentId } from "./ids.js";

/** A Workspace's Agents as its group has them: who is in it, and who is not, with why one cannot be. */
export interface GroupRoster {
  readonly members: readonly GroupRosterAgent[];
  readonly others: readonly (GroupRosterAgent & {
    /** Why it cannot join (a terminal, the orchestrator\'s); absent: it can. */
    readonly refusal?: string;
  })[];
}

export interface GroupRosterAgent {
  readonly agentId: AgentId;
  readonly name: string;
}

export type GroupingPlan =
  | {
      readonly kind: "joins";
      /** Who joins, in the order they do: the one that was there first. */
      readonly joining: readonly GroupRosterAgent[];
      /** What it will do, before it is done. */
      readonly says: string;
      /** Who is in the group already, when somebody is. */
      readonly more?: string;
      /** The same, done. */
      readonly done: string;
    }
  | { readonly kind: "refused"; readonly reason: string };

const NOT_HERE =
  "このワークスペースのエージェントではありません。グループに入れるのは、同じワークスペースのエージェントだけです。";

/** Put `agentId` together with `onto`: another Agent, or (undefined) the group itself. */
export function groupingOf(
  roster: GroupRoster,
  agentId: AgentId,
  onto: AgentId | undefined,
): GroupingPlan {
  const ids = onto === undefined ? [agentId] : [onto, agentId];
  const joining: GroupRosterAgent[] = [];
  const names: string[] = [];
  for (const id of ids) {
    const member = roster.members.find((one) => one.agentId === id);
    if (member !== undefined) {
      names.push(member.name);
      continue;
    }
    const other = roster.others.find((one) => one.agentId === id);
    if (other === undefined) return { kind: "refused", reason: NOT_HERE };
    if (other.refusal !== undefined)
      return { kind: "refused", reason: `${other.name}: ${other.refusal}` };
    names.push(other.name);
    joining.push({ agentId: other.agentId, name: other.name });
  }
  if (joining.length === 0)
    return {
      kind: "refused",
      reason:
        onto === undefined
          ? `${names.join(" と ")} は、もうこのグループにいます。`
          : `${names.join(" と ")} は、もう同じグループにいます。`,
    };
  const who = joining.map((one) => one.name).join(" と ");
  if (roster.members.length === 0 && joining.length > 1)
    return {
      kind: "joins",
      joining,
      says: `グループにする: ${who}`,
      done: `${who} をグループにしました。`,
    };
  return {
    kind: "joins",
    joining,
    says: `グループに入れる: ${who}`,
    ...(roster.members.length === 0
      ? {}
      : {
          more: `いまのメンバー: ${roster.members.map((one) => one.name).join("、")}`,
        }),
    done: `${who} をグループに入れました。`,
  };
}
