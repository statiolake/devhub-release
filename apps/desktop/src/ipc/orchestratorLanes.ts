/**
 * The orchestrator's work in the Sidebar: what is drawn under the Orchestrator
 * row, and in which place (`docs/orchestrator.md`, "The orchestrator's work in
 * the Sidebar"), read off the snapshot and the board and never stored here.
 */

import type { WorkspaceId } from "../model/ids.js";
import { mayBeAtTurn } from "../model/agentStatus.js";
import type { AgentWire, AppSnapshotWire, WorkspaceWire } from "./appShell.js";
import {
	agentsOfRow,
	orchestratorsAgent,
	sidebarWorkspaces,
} from "../model/sidebarOrder.js";
import {
	TASK_STATE_DISPLAY_WORDS,
	type TaskStateKind,
} from "../model/taskState.js";
import type { OrchestratorBoardWire } from "./orchestratorBoard.js";

export type LaneId = "ask" | "progress" | "waiting";

export interface LaneSpec {
	readonly id: LaneId;
	readonly title: string;
	readonly hint: string;
}

export const LANES: readonly LaneSpec[] = [
	{
		id: "ask",
		title: TASK_STATE_DISPLAY_WORDS.answer,
		hint: "タスクにあなたの回答を待つ質問がある。",
	},
	{
		id: "progress",
		title: TASK_STATE_DISPLAY_WORDS.processing,
		hint: `タスクが${TASK_STATE_DISPLAY_WORDS.processing}、またはエージェントが作業中。`,
	},
	{
		id: "waiting",
		title: TASK_STATE_DISPLAY_WORDS.waiting,
		hint: "Orchestrator がタスクを保留中、またはまだタスクがない。",
	},
];

export type OrchestratorItem = {
	/** Its identity across lanes and commits: `agent:<id>`, `workspace:<id>`. */
	readonly key: string;
	/** Itself; a helper's, the Orchestrator row's, which it runs in. */
	readonly workspace: WorkspaceWire;
	readonly lane: LaneId;
} & (
	| { readonly kind: "helper"; readonly agent: AgentWire }
	| { readonly kind: "workspace" }
);

export type LaneBoard = Pick<
	OrchestratorBoardWire,
	"tasks" | "agentStates" | "startsIn"
>;

export function laneOf(
	agents: readonly Pick<AgentWire, "id" | "drawn">[],
	workspaceId: WorkspaceId | undefined,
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
		agents.some(({ drawn: { status } }) => mayBeAtTurn(status))
	)
		return "progress";
	return "waiting";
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
	}
}

/**
 * The helpers first, as they are listed in their Workspace, then the Workspaces
 * the orchestrator opened, in the order they arrive in. A lane keeps that
 * order.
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
	// Scratch never is managed: an agent of the orchestrator's in it is drawn
	// here, in Scratch's item.
	const managed = sides.scratch.agents.some(orchestratorsAgent)
		? [...sides.managed, sides.scratch]
		: sides.managed;
	const helpers: OrchestratorItem[] =
		orchestrator === undefined
			? []
			: agentsOfRow(
					orchestrator.agents,
					undefined,
					snapshot.orchestratorAgentId,
				).map((agent) => ({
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

/** In the board's order; an empty lane has no heading. */
export function groupByLane<T>(
	items: readonly T[],
	laneOfItem: (item: T) => LaneId,
): readonly LaneGroup<T>[] {
	return LANES.map((lane) => ({
		lane,
		items: items.filter((item) => laneOfItem(item) === lane.id),
	})).filter((group) => group.items.length > 0);
}
