/**
 * The Agents of tasks that have stopped: what is in the way of going on with
 * each, kept on its record and on the board; one gone on with by the person;
 * and its conversation, read without its CLI.
 */

import { requestedOnMachine } from "../../model/location.js";
import {
	type SessionId,
	agentId as parseAgentId,
	type AgentId,
} from "../../model/ids.js";
import { isFollowedKind } from "../../model/agentProfile.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { noTaskAgent } from "../orchestrator/taskPlan.js";
import { noticeOf, type Notices } from "./notices.js";
import type { LateServices } from "./lateServices.js";
import type { PastSessions } from "./pastSessions.js";
import type { OrchestratorFeed } from "./orchestratorFeed.js";
import { errorWireAt, NamedFailure, failureText } from "../../model/failure.js";
import type { EndedConversationWire } from "../../ipc/orchestrator.js";
import { Refusal } from "../../model/refusal.js";
import type { TaskAgent } from "../../model/taskAgents.js";
import type { AgentProfiles } from "./agentProfiles.js";
import { ClaudeAdapter } from "../agent/conversation/claude/adapter.js";
import { resumeMark } from "../agent/conversation/journalMarks.js";
import { claudeHistory } from "../agent/conversation/claude/history.js";
import {
	obstacleSaid,
	ResumeRefused,
	type FolderObstacle,
	type ResumeObstacle,
} from "../../model/resumeObstacle.js";
import type { ResumeFolders } from "./resumeFolders.js";
import type { UserIntent } from "../../model/intents.js";

export interface EndedTaskAgentsPorts {
	/** The tasks and the board; silent while DevHub starts. */
	readonly services: LateServices;
	readonly notices: Notices;
	readonly feed: Pick<
		OrchestratorFeed,
		"openAgentIds" | "workAgents" | "placeOf"
	>;
	readonly folders: Pick<ResumeFolders, "folderObstacle" | "taskAgentObstacle">;
	readonly profiles: Pick<AgentProfiles, "configured" | "forSessions">;
	readonly sessionKept: PastSessions["kept"];
	/** A task's stopped Agent gone on with (`TellService.resumeTaskAgent`): who runs it now. */
	readonly resumeTaskAgent: (agentId: AgentId) => Promise<AgentId>;
	/** Go where a page asks to be, the keyboard with it. */
	readonly arrive: (intent: UserIntent) => void;
}

export class EndedTaskAgents {
	readonly #ports: EndedTaskAgentsPorts;

	constructor(ports: EndedTaskAgentsPorts) {
		this.#ports = ports;
	}

	/**
	 * The task records brought up to date with the work agents open now
	 * (`TaskStore.observe`); those it marked stopped are asked
	 * once what their CLI keeps and what their folder is (`#askedAtStop`).
	 */
	observe(): void {
		const stopped = this.#ports.services.tasks.observe(
			this.#ports.feed.workAgents(),
			(agent) => this.#ports.feed.placeOf(agent),
			Date.now(),
			this.#ports.feed.openAgentIds(),
		);
		if (stopped.length > 0) void this.#askedAtStop(stopped);
	}

	/**
	 * What stands in the way of going on with each just-stopped task agent,
	 * asked once now and written on its record, the facts the board's pill
	 * reads: whether its CLI keeps the session it ran, asked of the CLI's
	 * store by the id (`sessionPresent`) — a CLI that stopped before it wrote
	 * its session down keeps none — (`TaskAgent.sessionGone`), and what its
	 * folder is (`ResumeFolders.folderObstacle`: a file, or gone with no one
	 * clone to make it again; `TaskAgent.folderGone`). They change after
	 * that only by what the person does outside DevHub, so they are asked
	 * again only by a resume; a worktree DevHub removes is on its own record
	 * (`removed_worktrees`), which the board reads in memory. Not read (a
	 * machine that does not answer): the record says nothing, the resume
	 * asks, and the log says why.
	 */
	async #askedAtStop(stopped: readonly TaskAgent[]): Promise<void> {
		await Promise.all(
			stopped.map(async (agent) => {
				const session = agent.sessions.at(-1);
				if (
					session === undefined ||
					!isFollowedKind(agent.kind) ||
					agent.folder === undefined ||
					agent.machine === undefined
				)
					return;
				const folder = agent.folder;
				const machine = agent.machine;
				await Promise.all([
					(async () => {
						try {
							this.#ports.services.tasks.folderGone(
								agent.agentId,
								folder,
								await this.#ports.folders.folderObstacle(folder, machine),
							);
						} catch (error: unknown) {
							console.warn(
								`[resume] could not ask what ${agent.name} (${agent.agentId})'s folder ${folder} is: ${failureText(error)}`,
							);
						}
					})(),
					(async () => {
						if (
							agent.profileId === undefined ||
							this.#ports.profiles.configured(agent.profileId) === undefined
						)
							return;
						try {
							if (
								await this.#ports.sessionKept(
									folder,
									machine,
									agent.profileId,
									session,
								)
							)
								return;
							this.#ports.services.tasks.sessionGone(agent.agentId, session);
						} catch (error: unknown) {
							console.warn(
								`[resume] could not ask whether ${agent.name} (${agent.agentId})'s CLI keeps session ${session}: ${failureText(error)}`,
							);
						}
					})(),
				]);
			}),
		);
		this.refresh();
	}

	/**
	 * A resume found that the CLI no longer keeps `session`, the stopped agent
	 * `agentId`'s: its record says so (`TaskAgent.sessionGone`), and the
	 * board's pill stops offering it.
	 */
	sessionGone(agentId: AgentId, session: SessionId): void {
		this.#ports.services.tasks.sessionGone(agentId, session);
		this.refresh();
	}

	/**
	 * A resume found what the stopped agent `agentId`'s folder `folder` is: a
	 * file or of no one clone (`gone`), or one that serves (undefined). Its
	 * record says so (`TaskAgent.folderGone`), and the board's pill follows.
	 */
	folderGone(
		agentId: AgentId,
		folder: string,
		gone: FolderObstacle | undefined,
	): void {
		this.#ports.services.tasks.folderGone(agentId, folder, gone);
		this.refresh();
	}

	/**
	 * Read again what is in the way of resuming each task's stopped agent
	 * and put it on the board (`Members.setResumeObstacles`): on
	 * launch, on every save of the state, and when a record of one changed
	 * (its stop asked, a resume refused). From each record and what main
	 * holds in memory (`ResumeFolders.taskAgentObstacle`): nothing is asked of
	 * the filesystem or a CLI's store here — that is done when it stops and
	 * when it is resumed (`#askedAtStop`, `agent resume`).
	 */
	refresh(): void {
		const { orchestrator, tasks } = this.#ports.services;
		const records = new Map(
			tasks
				.tasks()
				.flatMap((task) =>
					task.agents.map((one) => [one.agentId, one] as const),
				),
		);
		const found = new Map<AgentId, ResumeObstacle>();
		for (const agent of orchestrator.board
			.taskWires()
			.flatMap((task) => task.agents)) {
			if (agent.live || !(agent.resumable || agent.obstacle !== undefined))
				continue;
			const record = records.get(agent.agentId);
			if (record === undefined) continue;
			const obstacle = this.#ports.folders.taskAgentObstacle(record);
			if (obstacle !== undefined) found.set(agent.agentId, obstacle);
		}
		orchestrator.members.setResumeObstacles(found);
	}

	/**
	 * A task's stopped agent, resumed by the person from its pill as `agent
	 * resume <id>` resumes it, then shown. A refusal for what the resume needs
	 * (`ResumeRefused`) opened and drew nothing: it is one notice in the
	 * person's words (`obstacleSaid`; the CLI's own sentence is the journal's),
	 * and the board reads the obstacles again so the pill stops offering it.
	 * What is not in the way is torn down first (`agent resume`: a broken row
	 * on the session is stopped), then the CLI started afresh on the id.
	 * Undefined: refused, and said.
	 */
	async resume(agentId: AgentId): Promise<string | undefined> {
		let running: string;
		try {
			running = await this.#ports.resumeTaskAgent(agentId);
		} catch (error: unknown) {
			// What a machine or the CLI answered on the way (its sessions not
			// read, a launch the CLI refused) is the person's news in its own
			// named words, never a bare error.
			if (error instanceof NamedFailure) {
				this.#ports.notices.report(noticeOf(error.wire));
				return undefined;
			}
			if (!(error instanceof ResumeRefused)) throw error;
			this.#ports.notices.report({
				summary: errorWireAt("conversation_not_resumable").summary,
				detail: obstacleSaid(error.obstacle),
				technical: error.message,
			});
			return undefined;
		}
		this.#ports.arrive({
			type: "select_context",
			context: { kind: "agent", agentId: parseAgentId(running) },
			reason: "explicit",
		});
		return running;
	}

	/**
	 * An ended task agent's conversation, read from its CLI's stored session
	 * without starting the CLI: Claude's
	 * session file, folded by the adapter that would draw it resumed, as
	 * the events a live conversation sends. What DevHub cannot read so is
	 * said, never drawn as an empty conversation: Codex's past comes only
	 * from its app server, which is the CLI.
	 */
	async conversation(agentId: AgentId): Promise<EndedConversationWire> {
		const found = this.#ports.services.orchestrator.tasks.resumeTarget(agentId);
		if (found === undefined) throw noTaskAgent(agentId);
		if (found.live !== undefined)
			throw new Refusal(
				`${found.agent.name} は動いています。そのページで見てください`,
			);
		const { agent } = found;
		const session = agent.sessions.at(-1);
		if (session === undefined)
			return {
				kind: "unreadable",
				reason: `${agent.name} には会話が残っていません。`,
			};
		if (agent.kind !== "claude")
			return {
				kind: "unreadable",
				reason: `${agent.kind === "codex" ? "Codex" : (agent.kind ?? "この CLI")} の会話は CLI を起動しないと読めません。再開すると表示されます。`,
			};
		if (agent.profileId === undefined || agent.folder === undefined)
			throw new Refusal(
				`${agent.name} にはセッションを読むためのプロファイルもフォルダも残っていません`,
			);
		const place = requestedOnMachine(
			agent.machine ?? THIS_MACHINE,
			agent.folder,
		);
		const { runtime, profile } = await this.#ports.profiles.forSessions(
			place,
			agent.profileId,
		);
		const history = await claudeHistory(
			runtime,
			profile,
			agent.folder,
			session,
		);
		const adapter = new ClaudeAdapter(`ended-${agentId}`);
		const events = [resumeMark(session), ...history].flatMap(
			(line) => adapter.received(line).events,
		);
		return { kind: "events", events };
	}

	/**
	 * An Agent closes, on the session it holds: the work it did, with the
	 * session to bring it back on. Its task's entry, brought up to date with
	 * what it ran before it goes.
	 */
	closed(agentId: AgentId): void {
		if (this.#ports.feed.workAgents().some((one) => one.id === agentId))
			this.observe();
	}
}
