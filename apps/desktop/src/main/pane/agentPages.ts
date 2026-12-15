/**
 * An Agent, as a kind of page (`ports.ts`, `PageKindPort`): its page
 * is one of the Workspace's Agents (the app model's), owned by its pane —
 * closing the pane stops it, and it is never shown twice. The model keeps
 * every Agent placed (`AppModel.placeAgent`); the orchestrator agent, shown
 * on its own row, is no page of a tree.
 *
 * A new one is asked for like any page: a row of the picker for each
 * profile the menu shows (`variants`), made at once with the defaults, or
 * on the line with `agent new`'s flags (`pane split --kind agent --profile
 * <id>`, `--gui`/`--tui`, `--name`, `--model`). The model is told the Agent's pane is being made for it, so
 * it gives it none of its own (`create_agent`'s `placed`).
 *
 * An Agent may stop at once while stopping it interrupts nothing
 * (`interruptsNothing`, the one rule its own row's Stop asks by); otherwise
 * the close is refused with what it would interrupt, and `--force` stops it
 * anyway.
 */

import type { AgentStatus } from "../../model/domain.js";
import type { AgentStart } from "../../model/paneCommands.js";
import type { EndLoss, PageKindPort, PageEntry } from "./ports.js";
import type { SessionRowWire } from "../../ipc/contract.js";

/** An Agent, as the port reads it from the model. */
export interface AgentReading {
	readonly id: string;
	readonly label: string;
	readonly status: AgentStatus;
	/** Whether stopping it now interrupts nothing (`interruptsNothing`). */
	readonly interruptsNothing: boolean;
	/** The profile it started from, by id. */
	readonly profile: string;
}

/** An earlier session of a profile's CLI, as the picker's row says it. */
export interface AgentSession {
	readonly profile: string;
	readonly title: string;
	/** The profile's name and the branch it was last on. */
	readonly detail: string;
	readonly row: SessionRowWire;
}

/** A profile whose earlier sessions could not be read, and why. */
export interface UnreadSessions {
	readonly profile: string;
	/** The profile's name. */
	readonly cli: string;
	readonly reason: string;
}

/** What the Agent kind needs of the app. */
export interface AgentPagesHost {
	/** The Workspace's Agents, but the orchestrator agent. */
	agents(workspaceId: string): readonly AgentReading[];
	/** Stop the Agent without asking: its pane's close asked. */
	stop(agentId: string): void;
	/** The profiles a new Agent may start from, as the new-Agent question lists them. */
	profiles(): readonly { readonly id: string; readonly label: string }[];
	/**
	 * The earlier sessions of the profiles' CLIs that ran in the Workspace's
	 * folder and can be gone on with there, newest first; and the profiles
	 * whose sessions could not be read, each with why (one profile's
	 * failure hides no other's sessions).
	 */
	sessions(workspaceId: string): Promise<{
		readonly sessions: readonly AgentSession[];
		readonly unread: readonly UnreadSessions[];
	}>;
	/** Start a new Agent in the Workspace whose pane the tree is making: its id. */
	start(
		workspaceId: string,
		start: AgentStart & { readonly profile: string },
	): Promise<string>;
}

/** What stopping an Agent in `status` would interrupt, said to each reader. */
function interrupted(status: AgentStatus): EndLoss {
	switch (status) {
		case "working":
			return { said: "a turn is in progress", shown: "進行中のターン" };
		case "background":
			return {
				said: "something it started still runs in the background",
				shown: "バックグラウンドで動いている処理",
			};
		case "waiting":
			return {
				said: "it is waiting for an answer",
				shown: "回答を待っている質問",
			};
		case "error":
			return {
				said: "it stopped on an error that only its screen shows",
				shown: "画面にだけ表示されているエラー",
			};
		case "unknown":
			return {
				said: "nobody has read its screen, so whether it is busy is not known",
				shown: "画面をまだ読んでいないため、作業中かもしれない処理",
			};
		case "idle":
			return { said: "it is idle", shown: "待機中のエージェント" };
	}
}

export function agentPages(host: AgentPagesHost): PageKindPort {
	const find = (workspaceId: string, page: string) =>
		host.agents(workspaceId).find((one) => one.id === page);
	return {
		of: "agent",
		pages(workspaceId) {
			return Promise.resolve(
				host
					.agents(workspaceId)
					.map((one): PageEntry => ({ id: one.id, label: one.label })),
			);
		},
		refusal(workspaceId, page) {
			const agent = find(workspaceId, page.id);
			if (agent === undefined || agent.interruptsNothing) return undefined;
			return interrupted(agent.status);
		},
		// A new Agent of the same profile; the rest of its start, the defaults.
		same(workspaceId, page) {
			const agent = find(workspaceId, page.id);
			if (agent === undefined)
				throw new Error(`there is no Agent ${page.id} in this Workspace.`);
			return { kind: "new", of: "agent", agent: { profile: agent.profile } };
		},
		// One per profile the person's menu shows; the rest of its start, the
		// defaults (`agents.default_presentation`, the profile's model).
		variants() {
			return host.profiles().map((profile) => ({
				of: "agent" as const,
				id: profile.id,
				label: `新しいエージェント: ${profile.label}`,
				english: `New Agent: ${profile.label}`,
				what: {
					kind: "new" as const,
					of: "agent" as const,
					agent: { profile: profile.id },
				},
			}));
		},
		// An earlier session of any profile, gone on with in a new Agent.
		async resumable(workspaceId) {
			const { sessions, unread } = await host.sessions(workspaceId);
			return [
				...sessions.map((one) => ({
					of: "agent" as const,
					id: `resume:${one.profile}:${one.row.session}`,
					label: `エージェントを再開: ${one.title}`,
					english: `Resume Agent: ${one.title}`,
					detail: one.detail,
					session: one.row,
					what: {
						kind: "new" as const,
						of: "agent" as const,
						agent: { profile: one.profile, resume: one.row.session },
					},
				})),
				// A profile whose sessions could not be read is a row that says
				// so, never a missing source.
				...unread.map((one) => ({
					of: "agent" as const,
					id: `resume:${one.profile}:unread`,
					label: `以前のセッション: ${one.cli}`,
					english: `Earlier Sessions: ${one.cli}`,
					unavailable: `読み取れませんでした: ${one.reason}`,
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
					new Error(
						"a new Agent needs its profile: --profile <id>, or a row of the picker (--choose)",
					),
				);
			return host.start(workspaceId, { ...request.agent, profile });
		},
		end(workspaceId, page) {
			if (find(workspaceId, page) !== undefined) host.stop(page);
			return Promise.resolve();
		},
	};
}
