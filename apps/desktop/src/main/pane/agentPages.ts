/**
 * An Agent, as a kind of page: owned by its pane, so closing the pane stops it.
 * The orchestrator agent, shown on its own row, and one shown in its parent's
 * conversation (`AppModel.parentOf`) are no page of a tree. Which Agents have a
 * pane is the model's (`seated`, `model/workspacePages.ts`).
 *
 * One may stop at once while stopping it interrupts nothing
 * (`interruptsNothing`, the rule its own row's Stop asks by); the person's own
 * close of it alone is its row's question.
 */

import type { AgentProfileChoice } from "../../model/profileChoices.js";
import type { UnreadProfile } from "../../model/pastSession.js";
import { GO_TO_OPEN_AGENT } from "../../model/noticeWords.js";
import { newAgentRow } from "../../model/agentProfile.js";
import { closingAgent } from "../../model/ongoingWork.js";
import type { Agent } from "../../model/agent.js";
import type {
	AgentId,
	AgentProfileId,
	SessionId,
	WorkspaceId,
} from "../../model/ids.js";
import { agentStops } from "../../model/closing.js";
import type { PanePlace } from "../../model/layoutTree.js";
import type { AgentStartOn } from "../../model/paneCommands.js";
import type { PageOf } from "../../model/page.js";
import {
	pageOfAgent,
	type WorkspacePages,
} from "../../model/workspacePages.js";
import type { PageKindPort } from "./ports.js";
import type { SessionRowWire } from "../../ipc/sessions.js";
import { Refusal } from "../../model/refusal.js";

/** As the picker's row says it. */
export interface AgentSession {
	readonly profileId: AgentProfileId;
	readonly title: string;
	/**
	 * What the CLI calls it where `title` is an Agent's name, the profile's name
	 * and the branch it was last on.
	 */
	readonly detail: string;
	readonly row: SessionRowWire;
	/** An Agent that is open is on it. */
	readonly open: boolean;
}

/** As the picker says it. */
export interface UnreadSessions extends UnreadProfile {
	/** The profile's name. */
	readonly cli: string;
}

/** `problem`: what keeps a new Agent from starting on it. */
export interface OfferedProfile
	extends Pick<AgentProfileChoice, "id" | "label"> {
	readonly problem?: string;
}

export interface WorkspaceSessions {
	readonly sessions: readonly AgentSession[];
	readonly unread: readonly UnreadSessions[];
}

export interface AgentPagesHost {
	agent(agentId: AgentId): Agent | undefined;
	pages(workspaceId: WorkspaceId): WorkspacePages;
	/** Without asking: its pane's close asked. */
	stop(agentId: AgentId): void;
	/** As its row does (`CloseQuestions.closeAgent`). */
	askStop(agentId: AgentId): void;
	/** Those the new-Agent question lists. */
	profiles(workspaceId: WorkspaceId): Promise<readonly OfferedProfile[]>;
	/**
	 * Those that ran in the Workspace's folder and can be gone on with there,
	 * newest first; one profile's failure hides no other's sessions.
	 */
	sessions(workspaceId: WorkspaceId): Promise<WorkspaceSessions>;
	/** The open Agent on this session, gone to; false: none is on it. */
	goTo(sessionId: SessionId): boolean;
	/** Its pane at `place`. */
	start(
		workspaceId: WorkspaceId,
		start: AgentStartOn,
		place: PanePlace,
	): Promise<AgentId>;
}

export function agentPages(host: AgentPagesHost): PageKindPort<"agent"> {
	const shown = ({ content }: PageOf<"agent">) => host.agent(content.agentId);
	return {
		kind: "agent",
		// Every page of the kind is the model's, and so are its panes.
		pages: (_workspaceId, known) =>
			Promise.resolve(
				known.flatMap((page) => {
					const agent = shown(page);
					return agent === undefined ? [] : [{ page, label: agent.name }];
				}),
			),
		nameOf: (page) => shown(page)?.name,
		refusal(_workspaceId, { page }) {
			const agent = shown(page);
			if (agent === undefined) return undefined;
			const ongoing = closingAgent(agent);
			const stops = agentStops(agent, ongoing);
			if (stops === undefined) return undefined;
			return { ...stops, agent: ongoing };
		},
		// A new Agent of the same profile; the rest of its start, the defaults.
		same(_workspaceId, { page }) {
			const agent = shown(page);
			if (agent === undefined)
				throw new Refusal(
					`このワークスペースにエージェント ${page.content.agentId} はありません。`,
				);
			return {
				kind: "new",
				start: { kind: "agent", agent: { profile: agent.profile.id } },
			};
		},
		// One per profile the person's menu shows; the rest of its start, the
		// defaults (a GUI wherever the kind has one, the profile's model).
		async variants(workspaceId) {
			return (await host.profiles(workspaceId)).map((profile) => ({
				word: profile.id,
				...newAgentRow(profile.label),
				...(profile.problem === undefined
					? {}
					: { unavailable: profile.problem }),
				start: { kind: "agent" as const, agent: { profile: profile.id } },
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
					word: `resume:${one.profileId}:${one.row.sessionId}`,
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
					start: {
						kind: "agent" as const,
						agent: { profile: one.profileId, resume: one.row.sessionId },
					},
					goes: () => host.goTo(one.row.sessionId),
				})),
				// A profile whose sessions could not be read is a row that says
				// so, never a missing source; but for one whose command is not on
				// the machine, which its row of `variants` says already.
				...unread
					.filter(({ profile }) => !marked.has(profile))
					.map((one) => ({
						word: `resume:${one.profile}:unread`,
						label: `以前のセッション: ${one.cli}`,
						english: `Earlier Sessions: ${one.cli}`,
						unavailable: one.reason,
						start: { kind: "agent" as const, agent: { profile: one.profile } },
					})),
			];
		},
		making: {
			kind: "by-model",
			async make(workspaceId, { agent: start }, place) {
				const { profile } = start;
				if (profile === undefined)
					throw new Refusal(
						"新しいエージェントにはプロファイルが必要です: --profile <id> か、選択肢の行 (--choose) で指定してください。",
					);
				const agentId = await host.start(
					workspaceId,
					{ ...start, profile },
					place,
				);
				const page = pageOfAgent(host.pages(workspaceId), agentId);
				if (page === undefined)
					throw new Refusal("エージェントは始まりましたが、もう閉じています。");
				return page.id;
			},
		},
		askEnd: ({ content }) => {
			host.askStop(content.agentId);
		},
		end(_workspaceId, page) {
			if (shown(page) !== undefined) host.stop(page.content.agentId);
			return Promise.resolve();
		},
	};
}
