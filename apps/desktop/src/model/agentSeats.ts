/**
 * Where a Workspace's Agents are in its layout. Every Agent has one pane
 * (`docs/decisions/layout.md`), but the orchestrator agent, shown in the
 * Orchestrator row's locked tab, and one shown in its parent's conversation
 * (`AppModel.parentOf`). Which those are follows from the Agents there are
 * and from who leads, so it is worked out as the layout is read (`seated`),
 * never written into it when one of them changes. Pure.
 */

import {
  lockedPair,
  putInNewTab,
  withoutLocked,
  withoutPages,
} from "./layoutTree.js";
import {
  paneHolding,
  type LayoutTab,
  allPanes,
  type WorkspaceLayout,
} from "./layoutShape.js";
import { pageId, type PageId } from "./pageId.js";
import { pageHeld } from "./pageKinds.js";

/**
 * - `pane`: it has one.
 * - `may`: it has the one it was given, and none of its own accord: a session
 *   of DevHub's own that nobody's conversation shows, until it is selected,
 *   and an Agent whose pane was closed with it, while its close runs.
 * - `none`: it is shown elsewhere.
 */
export type AgentSeat = "pane" | "may" | "none";

/** The Orchestrator row's locked tab in a Workspace. */
export type LockedTab =
  /** It is this Workspace's, with its leader, if there is one. */
  | { readonly kind: "own"; readonly leader: string | undefined }
  /** It is another Workspace's: there is none here. */
  | { readonly kind: "none" }
  /** Main has not said whose it is: what the layout has stands. */
  | { readonly kind: "unsaid" };

/** The locked tab's panes that show no Agent: one Workspace has them at a time. */
const BOARD_PANE = pageId("rboard000");
const NO_LEADER_PANE = pageId("rleader00");

/**
 * The id of the pane an Agent is given: the same whenever it is worked out,
 * so a pane nobody has moved yet is one pane from one reading to the next.
 */
export function agentPaneId(agentId: string): PageId {
  // The last 40 bits of a UUID's, in eight of `a-z0-9` (`isPageId`).
  const bits = Number.parseInt(agentId.replace(/-/gu, "").slice(-10), 16);
  return `r${bits.toString(36).padStart(8, "0")}` as PageId;
}

/** `layout`, as it was last arranged, with every Agent where it is now. */
export function seated(
  layout: WorkspaceLayout | undefined,
  seats: ReadonlyMap<string, AgentSeat>,
  locked: LockedTab,
  /** What the locked tab is called. */
  name: string,
): WorkspaceLayout | undefined {
  let next = layout;
  // The panes of Agents that are gone, or are shown elsewhere now. The
  // locked tab's stay: what they show is its own rule.
  if (next !== undefined) {
    const inLocked = new Set(
      next.tabs.flatMap((tab) =>
        tab.locked === true ? allPanes(alone(tab)).map((one) => one.id) : [],
      ),
    );
    next = withoutPages(
      next,
      (ref, pane) =>
        ref.of === "agent" &&
        !inLocked.has(pane) &&
        (seats.get(pageHeld(ref)) ?? "none") === "none",
    );
  }
  if (locked.kind === "own")
    next = lockedPair(
      next,
      [
        { id: BOARD_PANE, of: "board" },
        locked.leader === undefined
          ? { id: NO_LEADER_PANE, of: "agent" }
          : {
              id: agentPaneId(locked.leader),
              of: "agent",
              page: locked.leader,
            },
      ],
      name,
    );
  else if (locked.kind === "none" && next !== undefined)
    next = withoutLocked(next);
  // (Those nobody has arranged yet are in the order of their rows.)
  for (const [id, seat] of seats)
    if (
      seat === "pane" &&
      (next === undefined || paneHolding(next, "agent", id) === undefined)
    )
      next = putInNewTab(
        next,
        { id: agentPaneId(id), of: "agent", page: id },
        false,
      );
  return next;
}

function alone(tab: LayoutTab): WorkspaceLayout {
  return { tabs: [tab], active: 0 };
}
