/**
 * How an Agent's page and the group's take an Agent dragged onto them
 * (`docs/group-chat.md`, "Making a group of Agents"). What it would do is said
 * while it is in the air, by the rule main carries it out by (`groupingOf`), of
 * the Workspace's Agents as main has them.
 */

import { ok, refused, type Result } from "../../model/result";
import type { AgentId, WorkspaceId } from "../../model/ids";
import { failureStack } from "../../model/failure";
import { groupingOf, type GroupRoster } from "../../model/grouping";
import { failureWords, reportUnhandled } from "../failure";
import { shellBridge } from "../window/bridge";
import type { DraggedPage, PageOver, Taking } from "./registry";

/**
 * The answer main gave once for each drag and Workspace, kept as long as the
 * drag's page is.
 */
type Asked = { readonly kind: "asking" } | Result<GroupRoster>;
const ASKING: Asked = { kind: "asking" };
const asked = new WeakMap<DraggedPage, Map<string, Asked>>();

function rosterFor(workspaceId: WorkspaceId, drag: PageOver): Asked {
  const known = asked.get(drag.dragged) ?? new Map<string, Asked>();
  asked.set(drag.dragged, known);
  const now = known.get(workspaceId);
  if (now !== undefined) return now;
  known.set(workspaceId, ASKING);
  shellBridge()
    .groupRoster(workspaceId)
    .then(ok, (error: unknown) => {
      console.error(
        "[devhub] the group's Agents could not be asked",
        failureStack(error),
      );
      return refused(failureWords(error));
    })
    .then((answer) => {
      known.set(workspaceId, answer);
      drag.again();
    }, reportUnhandled);
  return ASKING;
}

const CANNOT = "グループにできません";

const agentDragged = ({ content }: DraggedPage): AgentId | undefined =>
  content.kind === "agent" ? content.agentId : undefined;

/** `onto` undefined: the group's own page. */
export function groupDrop(
  workspaceId: WorkspaceId,
  onto: AgentId | undefined,
): Taking<PageOver, PageOver> {
  return {
    over: (drag) => {
      const agentId = agentDragged(drag.dragged);
      // Only an Agent is anybody to talk with, and none with itself.
      if (agentId === undefined || agentId === onto) return undefined;
      const roster = rosterFor(workspaceId, drag);
      if (roster.kind === "asking")
        return {
          kind: "refused",
          refused: "グループにできるか確認しています…",
        };
      if (roster.kind === "refused")
        return { kind: "refused", refused: CANNOT, reason: roster.refusal };
      const grouping = groupingOf(roster.value, agentId, onto);
      return grouping.kind === "refused"
        ? { kind: "refused", refused: CANNOT, reason: grouping.reason }
        : {
            kind: "lands",
            effect: "move",
            mark: drag.element,
            says: grouping.says,
            ...(grouping.more === undefined ? {} : { more: grouping.more }),
          };
    },
    take: async ({ dragged }) => {
      const agentId = agentDragged(dragged);
      if (agentId !== undefined)
        await shellBridge().groupAgents(workspaceId, agentId, onto);
    },
  };
}
