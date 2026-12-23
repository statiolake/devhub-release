/**
 * What a page host's グループ tab and main say to each other
 * (`docs/group-chat.md`): the Workspace's group chat, and what the person
 * did on it (`GROUP_CALLS`: the tab is one of its page host's, whose
 * instance asks); and what the window asks to put Agents together, wherever
 * they are drawn (`GROUPING_CALLS`).
 */

import type { AgentStatus } from "../model/agentStatus.js";
import type { GroupEntry } from "../model/group.js";
import type { GroupRoster } from "../model/grouping.js";
import { call, family, state } from "./calls.js";
import {
	agent,
	type PageGiven,
	kinds,
	optional,
	type Taken,
	takes,
	text,
	whole,
	workspace,
} from "./takes.js";

/**
 * A Workspace's group chat as its グループ tab draws it
 * (`docs/group-chat.md`): the members, the log, who holds the floor and who
 * is due, what is held for the person, and the control's budget.
 */
export interface GroupWire {
	readonly workspaceId: string;
	readonly members: readonly GroupMemberWire[];
	/** The Workspace's agents not in the group: each joins, or says why not. */
	readonly others: readonly {
		readonly agentId: string;
		readonly name: string;
		/** Why it cannot join (a terminal, the orchestrator's); absent: it can. */
		readonly refusal?: string;
	}[];
	readonly log: readonly GroupEntry[];
	/** The turn handed out, by handle. */
	readonly floor?: {
		readonly agentId: string;
		readonly handle: string;
		/**
		 * `waiting`: its message waits for it to be at its prompt — `busy`
		 * at work on its own, `asking` the person something; `answering`:
		 * its group turn runs.
		 */
		readonly state: "waiting" | "busy" | "asking" | "answering";
		/** Its message is not written yet: the person may skip it. */
		readonly skippable: boolean;
	};
	/** The turns due after it, by handle, in order. */
	readonly queue: readonly string[];
	/** 指名 held for the person: `asker → asked`. */
	readonly held: readonly string[];
	/** Turns 指名 may still start this round. */
	readonly left: number;
	/** The control's value: the budget a round starts with. */
	readonly budget: number;
	/** A 発言 came while the tab was not on screen. */
	readonly unread: boolean;
}

export interface GroupMemberWire {
	readonly agentId: string;
	readonly handle: string;
	readonly name: string;
	readonly kind: string;
	readonly status: AgentStatus;
}

/** Something the person did on the グループ tab. */
const groupAction = kinds("kind", {
	send: { text },
	join: { agentId: agent },
	leave: { agentId: agent },
	rename: { agentId: agent, handle: text },
	skip: {},
	continue: { by: whole },
	stop: {},
	budget: { budget: whole },
	/** Show the member's pane (its whole turn). */
	"open-agent": { agentId: agent },
	/** The tab is on screen: what came is read. */
	read: {},
});
export type GroupAction = PageGiven<Taken<typeof groupAction>>;

export const GROUP_CALLS = family(
	"group",
	{
		onGroup: state<GroupWire>(),
		/** A `send` main refuses was not sent, and its answer says why. */
		groupAct: call<(action: GroupAction) => void, [Taken<typeof groupAction>]>({
			heard: takes(["action", groupAction]),
		}),
	},
	"pageHost",
);

/** Agents put together as a group (`docs/group-chat.md`, "Making a group of Agents"). */
export const GROUPING_CALLS = family(
	"grouping",
	{
		/** The Workspace's Agents as its group has them: what a drag's words are made of. */
		groupRoster: call<(workspaceId: string) => GroupRoster>({
			heard: takes(["workspaceId", workspace]),
		}),
		/**
		 * The Agent joins the group of the Workspace, together with `onto`
		 * when that is another Agent, and the group is shown; what undoes it
		 * is on the notice that says so. Refused, with why, as `groupingOf` is.
		 */
		groupAgents: call<
			(workspaceId: string, agentId: string, onto: string | undefined) => void
		>({
			heard: takes(
				["workspaceId", workspace],
				["agentId", agent],
				["onto", optional(agent)],
			),
		}),
		/** The person picks which Agent `agentId` is put together with. */
		chooseGrouping: call<(agentId: string) => void>({
			heard: takes(["agentId", agent]),
		}),
	},
	"window",
);
