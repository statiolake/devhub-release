/**
 * An Agent, as a kind of page (`ports.ts`, `PageKindPort`): its page
 * is one of the Workspace's Agents (the app model's), owned by its pane —
 * closing the pane stops it, and it is never shown twice. Which Agents have
 * a pane, and the pane of one that was given none, are the model's
 * (`model/agentSeats.ts`); the orchestrator agent, shown on its own row, and
 * one shown in its parent's conversation (`AppModel.parentOf`) are no page of
 * a tree.
 *
 * A new one is asked for like any page: a row of the picker for each
 * profile the menu shows (`variants`), made at once with the defaults, or
 * on the line with `agent new`'s flags (`pane split --kind agent --profile
 * <id>`, `--name`, `--model`). The model is told where its pane goes, and lays it
 * out with the Agent (`create_agent`'s `place`).
 *
 * An Agent may stop at once while stopping it interrupts nothing
 * (`interruptsNothing`, the one rule its own row's Stop asks by); otherwise
 * the close is refused with what it would interrupt, and `--force` stops it
 * anyway. The person's own close of it alone is its row's question.
 */

import { GO_TO_OPEN_AGENT } from "../../model/noticeWords.js";
import { agentIdWritten } from "../../model/ids.js";
import { newAgentRow } from "../../model/agentProfile.js";
import { closingAgent } from "../../model/ongoingWork.js";
import { type Agent, interruptsNothing } from "../../model/agent.js";
import type {
	SessionId,
	AgentId,
	WorkspaceId,
	AgentProfileId,
} from "../../model/ids.js";
import { agentStops } from "../../model/closing.js";
import type { PanePlace } from "../../model/layoutTree.js";
import type { AgentStart } from "../../model/paneCommands.js";
import type { PageKindPort, PageEntry } from "./ports.js";
import type { SessionRowWire } from "../../ipc/sessions.js";
import { Refusal } from "../../model/refusal.js";

/** An earlier session of a profile's CLI, as the picker's row says it. */
export interface AgentSession {
	readonly profile: AgentProfileId;
	readonly title: string;
	/** What the CLI calls it where `title` is an Agent's name, the profile's name and the branch it was last on. */
	readonly detail: string;
	readonly row: SessionRowWire;
	/** An open Agent is on it. */
	readonly open: boolean;
}

/** A profile whose earlier sessions could not be read, and why. */
export interface UnreadSessions {
	readonly profile: AgentProfileId;
	/** The profile's name. */
	readonly cli: string;
	readonly reason: string;
}

/** A profile a new Agent may start on, with what is wrong with it. */
export interface OfferedProfile {
	readonly id: AgentProfileId;
	readonly label: string;
	readonly problem?: string;
}

/** A Workspace's past sessions, and those that could not be read. */
export interface WorkspaceSessions {
	readonly sessions: readonly AgentSession[];
	readonly unread: readonly UnreadSessions[];
}

/** What the Agent kind needs of the app. */
export interface AgentPagesHost {
	/**
	 * The Workspace's Agents, but the orchestrator agent and those shown in
	 * their parent's conversation.
	 */
	agents(workspaceId: WorkspaceId): readonly Agent[];
	/** Close the Agent without asking: its pane's close asked. */
	stop(agentId: AgentId): void;
	/** Close it as its row does, asking first (`CloseQuestions.closeAgent`). */
	askStop(agentId: AgentId): void;
	/**
	 * The profiles a new Agent may start from in the Workspace, as the
	 * new-Agent question lists them, and what keeps one from starting there.
	 */
	profiles(workspaceId: WorkspaceId): Promise<readonly OfferedProfile[]>;
	/**
	 * The earlier sessions of the profiles' CLIs that ran in the Workspace's
	 * folder and can be gone on with there, newest first; and the profiles
	 * whose sessions could not be read, each with why (one profile's
	 * failure hides no other's sessions).
	 */
	sessions(workspaceId: WorkspaceId): Promise<WorkspaceSessions>;
	/** The open Agent on this session, gone to; false: no open Agent is on it. */
	goTo(session: SessionId): boolean;
	/** Start a new Agent in the Workspace, its pane at `place`: its id. */
	start(
		workspaceId: WorkspaceId,
		start: AgentStart & { readonly profile: string },
		place: PanePlace,
	): Promise<AgentId>;
}

export function agentPages(host: AgentPagesHost): PageKindPort {
	const find = (workspaceId: WorkspaceId, page: string) =>
		host.agents(workspaceId).find((one) => one.id === page);
	return {
		of: "agent",
		modelLays: true,
		pages(workspaceId) {
			return Promise.resolve(
				host
					.agents(workspaceId)
					.map((one): PageEntry => ({ id: one.id, label: one.name })),
			);
		},
		nameOf: (workspaceId, page) => find(workspaceId, page)?.name,
		refusal(workspaceId, page) {
			const agent = find(workspaceId, page.id);
			if (agent === undefined) return undefined;
			const ongoing = closingAgent(agent);
			const stops = agentStops({
				status: agent.status,
				interruptsNothing: interruptsNothing(agent),
				ongoing,
			});
			if (stops === undefined) return undefined;
			return { ...stops, agent: ongoing };
		},
		// A new Agent of the same profile; the rest of its start, the defaults.
		same(workspaceId, page) {
			const agent = find(workspaceId, page.id);
			if (agent === undefined)
				throw new Refusal(
					`このワークスペースにエージェント ${page.id} はありません。`,
				);
			return { kind: "new", of: "agent", agent: { profile: agent.profile.id } };
		},
		// One per profile the person's menu shows; the rest of its start, the
		// defaults (a GUI wherever the kind has one, the profile's model).
		async variants(workspaceId) {
			return (await host.profiles(workspaceId)).map((profile) => ({
				of: "agent" as const,
				id: profile.id,
				...newAgentRow(profile.label),
				...(profile.problem === undefined
					? {}
					: { unavailable: profile.problem }),
				what: {
					kind: "new" as const,
					of: "agent" as const,
					agent: { profile: profile.id },
				},
			}));
		},
		// An earlier session of any profile, gone on with in a new Agent; one an
		// open Agent is on is that Agent's, and its row goes there.
		async resumable(workspaceId) {
			const [{ sessions, unread }, profiles] = await Promise.all([
				host.sessions(workspaceId),
				host.profiles(workspaceId),
			]);
			const marked = new Set(
				profiles
					.filter((each) => each.problem !== undefined)
					.map(({ id }) => id),
			);
			return [
				...sessions.map((one) => ({
					of: "agent" as const,
					id: `resume:${one.profile}:${one.row.session}`,
					// The name leads, as in the other lists of sessions
					// (`sessionDetail`): what choosing it does is said after it.
					label: one.title,
					english: one.open
						? `Go to Open Agent: ${one.title}`
						: `Resume Agent: ${one.title}`,
					detail: [
						one.open ? GO_TO_OPEN_AGENT : "エージェントを再開",
						one.detail,
					].join(" · "),
					session: one.row,
					what: {
						kind: "new" as const,
						of: "agent" as const,
						agent: { profile: one.profile, resume: one.row.session },
					},
					goes: () => host.goTo(one.row.session),
				})),
				// A profile whose sessions could not be read is a row that says
				// so, never a missing source; but for one whose command is not on
				// the machine, which its row of `variants` says already.
				...unread
					.filter(({ profile }) => !marked.has(profile))
					.map((one) => ({
						of: "agent" as const,
						id: `resume:${one.profile}:unread`,
						label: `以前のセッション: ${one.cli}`,
						english: `Earlier Sessions: ${one.cli}`,
						unavailable: one.reason,
						what: {
							kind: "new" as const,
							of: "agent" as const,
							agent: { profile: one.profile },
						},
					})),
			];
		},
		make(workspaceId, request) {
			const profile = request.agent?.profile;
			if (profile === undefined)
				return Promise.reject(
					new Refusal(
						"新しいエージェントにはプロファイルが必要です: --profile <id> か、選択肢の行 (--choose) で指定してください。",
					),
				);
			return host.start(
				workspaceId,
				{ ...request.agent, profile },
				request.place,
			);
		},
		askEnd: (page) => {
			const agentId = agentIdWritten(page);
			if (agentId !== undefined) host.askStop(agentId);
		},
		end(workspaceId, page) {
			const agent = find(workspaceId, page);
			if (agent !== undefined) host.stop(agent.id);
			return Promise.resolve();
		},
	};
}
