/**
 * The orchestrator's work in the Sidebar: what is drawn under the Orchestrator
 * row, and under which status (`docs/orchestrator.md`, "The orchestrator's
 * work in the Sidebar").
 *
 * **What is there.** Two kinds of item, read off the snapshot and never
 * stored here:
 *
 * - the helpers: the Agents in the Orchestrator row's own Workspace but the
 *   orchestrator agent itself, and those shown in its conversation (its
 *   forks: `listedAgents`);
 * - the Workspaces the orchestrator manages (`managed`: the same flag as an
 *   Agent's, kept in `state.json`) — set when its side opened the folder,
 *   when one of its Agents was put under management, or by `workspace
 *   manage` and the row's Manage with Orchestrator — whoever's Agents are in
 *   them now, and with none. Only Scratch's managed Agents stay where they
 *   are, with their wash: Scratch is a row of its own.
 *
 * **Which status.** The board's task statuses, in the board's order. An item
 * is under the first that holds of the tasks its Agents are bound to (or, for
 * a Workspace, the open tasks with an agent that ran there, or with a start
 * prepared there that has not come up yet):
 *
 * 1. Needs answer — one of those tasks is 回答待ち (an open escalation, or a
 *    trouble on it);
 * 2. In progress — one is moving or due to (`stateLane`), or one of its Agents is at work (`working`,
 *    `background`, `waiting` on a prompt, `unknown` while it is read);
 * 3. Waiting — one is Waiting, or one of its Agents needs action with no task
 *    (stopped, bound to nothing: the △ says so);
 * 4. done (`closed`) — nothing about it is open: its tasks are done, or it
 *    has none. Not a lane of its own (the person: 「完了タスクは消して」):
 *    DevHub closes such a Workspace when nothing would be lost
 *    (`main/orchestrator/autoClose.ts`); until then, or when it is not safe,
 *    it is drawn in Waiting with 要整理 and the reason (`board.tidy`).
 *
 * Needing action (要対応) is not a place: it is the △ on the row
 * (`agentStates.needsAction`), wherever the row stands.
 */

import { agentAtTurn } from "./agentStatus.js";
import type {
  AgentWire,
  AppSnapshotWire,
  WorkspaceWire,
} from "../ipc/appShell.js";
import {
  listedAgents,
  orchestratorsAgent,
  sidebarWorkspaces,
} from "./sidebarOrder.js";
import { TASK_STATE_DISPLAY_WORDS, type TaskStateKind } from "./taskState.js";
import type { OrchestratorBoardWire } from "../ipc/orchestratorBoard.js";

export type LaneId = "ask" | "progress" | "waiting" | "closed";

export interface LaneSpec {
  readonly id: LaneId;
  /** The word of the state it is named after, as the board says it. */
  readonly title: string;
  /** What it means, for the tooltip. */
  readonly hint: string;
}

/** In the board's order: the lanes drawn (done is drawn in Waiting). */
export const LANES: readonly LaneSpec[] = [
  {
    id: "ask",
    title: TASK_STATE_DISPLAY_WORDS.answer,
    hint: "タスクにあなたの回答を待つ質問がある。",
  },
  {
    id: "progress",
    title: TASK_STATE_DISPLAY_WORDS.processing,
    hint: "タスクが進行中、またはエージェントが作業中。",
  },
  {
    id: "waiting",
    title: TASK_STATE_DISPLAY_WORDS.waiting,
    hint: "Orchestrator がタスクを保留中、またはまだタスクがない。",
  },
];

export type OrchestratorItem =
  | {
      readonly kind: "helper";
      /** `agent:<id>`: the item's identity across lanes and commits. */
      readonly key: string;
      readonly agent: AgentWire;
      /** The Orchestrator row's Workspace, which the helper runs in. */
      readonly workspace: WorkspaceWire;
      readonly lane: LaneId;
    }
  | {
      readonly kind: "workspace";
      /** `workspace:<id>`. */
      readonly key: string;
      readonly workspace: WorkspaceWire;
      readonly lane: LaneId;
    };

/** What of the board the lanes are read off: no delivery, no GitHub. */
export type LaneBoard = Pick<
  OrchestratorBoardWire,
  "tasks" | "agentStates" | "startsIn"
>;

/**
 * The lane of an item with these Agents, in this Workspace (a Workspace's
 * open tasks include those whose agent ran there and has stopped, and the one
 * a start prepared there is for).
 */
export function laneOf(
  agents: readonly Pick<AgentWire, "id" | "drawn">[],
  workspaceId: string | undefined,
  board: LaneBoard,
): LaneId {
  const states = board.agentStates;
  /** The task a start prepared in it is for: it has work to come, on the board or not. */
  const startFor =
    workspaceId === undefined ? undefined : board.startsIn?.[workspaceId];
  const bound = new Set(agents.map((agent) => states[agent.id]?.taskId));
  const lanes = new Set(
    board.tasks
      .filter(
        (task) =>
          bound.has(task.id) ||
          task.id === startFor ||
          (workspaceId !== undefined &&
            task.agents.some((agent) => agent.workspaceId === workspaceId)),
      )
      .map((task) => stateLane(task.state.kind)),
  );
  if (lanes.has("ask")) return "ask";
  if (
    lanes.has("progress") ||
    startFor !== undefined ||
    agents.some(
      ({ drawn: { status } }) => agentAtTurn(status) || status === "unknown",
    )
  )
    return "progress";
  if (
    lanes.has("waiting") ||
    agents.some(
      (agent) =>
        states[agent.id]?.needsAction !== undefined ||
        states[agent.id]?.notManaged !== undefined,
    )
  )
    return "waiting";
  return "closed";
}

/**
 * The lane of a task's state. A lane is an order of rows, not a word: what
 * nobody has to answer and nothing holds stands with what moves, a task 放置
 * too, its row wearing the △.
 */
function stateLane(state: TaskStateKind): LaneId {
  switch (state) {
    case "answer":
      return "ask";
    case "waiting":
    case "unread":
      return "waiting";
    case "processing":
    case "direct":
    case "checking":
    case "neglected":
      return "progress";
    case "done":
      return "closed";
  }
}

/**
 * Everything under the Orchestrator row, each with its lane: the helpers
 * first, as they are listed in their Workspace, then the Workspaces the
 * orchestrator opened, in the order they arrive in. A lane keeps that order.
 */
export function orchestratorItems(
  snapshot: Pick<
    AppSnapshotWire,
    | "workspaces"
    | "scratchWorkspaceId"
    | "orchestratorWorkspaceId"
    | "orchestratorAgentId"
  >,
  board: LaneBoard,
): readonly OrchestratorItem[] {
  const sides = sidebarWorkspaces(snapshot);
  const { orchestrator } = sides;
  // Every agent the orchestrator runs is under its row: Scratch never is
  // managed, but an agent of the orchestrator's in it is drawn here, in
  // Scratch's item, and Scratch's own row keeps the person's.
  const managed = sides.scratch.agents.some(orchestratorsAgent)
    ? [...sides.managed, sides.scratch]
    : sides.managed;
  const helpers: OrchestratorItem[] =
    orchestrator === undefined
      ? []
      : listedAgents(orchestrator.agents)
          .filter((agent) => agent.id !== snapshot.orchestratorAgentId)
          .map((agent) => ({
            kind: "helper",
            key: `agent:${agent.id}`,
            agent,
            workspace: orchestrator,
            lane: laneOf([agent], undefined, board),
          }));
  const workspaces: OrchestratorItem[] = managed.map((workspace) => ({
    kind: "workspace",
    key: `workspace:${workspace.id}`,
    workspace,
    // The orchestrator's agents in it: an agent of the person's own, or
    // one in direct talk, is drawn among the person's rows
    // (`holdsOwnAgents`), and is not the orchestrator's work.
    lane: laneOf(
      workspace.agents.filter(
        (agent) =>
          agent.id !== snapshot.orchestratorAgentId &&
          orchestratorsAgent(agent),
      ),
      workspace.id,
      board,
    ),
  }));
  return [...helpers, ...workspaces];
}

export interface LaneGroup<T> {
  readonly lane: LaneSpec;
  readonly items: readonly T[];
}

/**
 * The lanes with something in them, in the board's order, each with its items
 * in the order given. An empty lane has no heading.
 */
export function groupByLane<T>(
  items: readonly T[],
  laneOfItem: (item: T) => LaneId,
): readonly LaneGroup<T>[] {
  return LANES.map((lane) => ({
    lane,
    items: items.filter((item) => shownLane(laneOfItem(item)) === lane.id),
  })).filter((group) => group.items.length > 0);
}

/** The lane an item is drawn in: done (`closed`) is drawn in Waiting, 要整理. */
export function shownLane(lane: LaneId): LaneId {
  return lane === "closed" ? "waiting" : lane;
}
