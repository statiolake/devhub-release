/**
 * The Agents of tasks that have stopped: what is in the way of going on with
 * each, kept on its record and on the board; one gone on with by the person;
 * and its conversation, read without its CLI.
 */

import { resumeRefusedNotice } from "../../model/resumeRefusedNotice.js";
import { requestedOnMachine } from "../../model/location.js";
import { type SessionId, type AgentId } from "../../model/ids.js";
import { cliNamed } from "../../model/agentProfile.js";
import { noTaskAgent } from "../orchestrator/taskPlan.js";
import { noticeOf, type Notices } from "./notices.js";
import type { LateServices } from "./lateServices.js";
import type { PastSessions } from "./pastSessions.js";
import type { OrchestratorFeed } from "./orchestratorFeed.js";
import { NamedFailure, failureText } from "../../model/failure.js";
import type { EndedConversationWire } from "../../ipc/orchestrator.js";
import { Refusal } from "../../model/refusal.js";
import {
	placeRan,
	type TaskAgent,
	lastSession,
} from "../../model/taskAgents.js";
import type { AgentProfiles } from "./agentProfiles.js";
import { ClaudeAdapter } from "../agent/conversation/claude/adapter.js";
import { resumeMark } from "../agent/conversation/journalMarks.js";
import { claudeHistory } from "../agent/conversation/claude/history.js";
import {
	ResumeRefused,
	type FolderObstacle,
	type ResumeObstacle,
	recordedRun,
} from "../../model/resumeObstacle.js";
import type { ResumeFolders } from "../orchestrator/resumeFolders.js";
import { goTo } from "../../model/intents.js";
import type { CliTell } from "./tell/cliTell.js";
import type { KeyboardPlace } from "./keyboardPlace.js";

export interface EndedTaskAgentsPorts {
	readonly services: LateServices;
	readonly notices: Notices;
	readonly feed: Pick<
		OrchestratorFeed,
		"openAgentIds" | "workAgents" | "placeOf"
	>;
	readonly folders: Pick<ResumeFolders, "folderObstacle" | "taskAgentObstacle">;
	readonly profiles: Pick<AgentProfiles, "configured" | "forSessions">;
	readonly sessionKept: PastSessions["kept"];
	readonly resumeTaskAgent: CliTell["resumeTaskAgent"];
	readonly arrive: KeyboardPlace["arrive"];
}

export class EndedTaskAgents {
	readonly #ports: EndedTaskAgentsPorts;

	constructor(ports: EndedTaskAgentsPorts) {
		this.#ports = ports;
	}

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
	 * What stands in the way of going on with each just-stopped task agent, asked
	 * once now and written on its record (`docs/agent-gui.md` has when each is
	 * asked). Not read (a machine that does not answer): the record says nothing,
	 * the resume asks, and the log says why.
	 */
	async #askedAtStop(stopped: readonly TaskAgent[]): Promise<void> {
		await Promise.all(
			stopped.map(async (agent) => {
				const run = recordedRun(agent);
				if (run.kind === "refused") return;
				const { sessionId: session, folder, machine, profileId } = run.value;
				const place = { machine, root: folder };
				await Promise.all([
					(async () => {
						try {
							this.#ports.services.tasks.folderGone(
								agent.agentId,
								folder,
								await this.#ports.folders.folderObstacle(place),
							);
						} catch (error: unknown) {
							console.warn(
								`[resume] could not ask what ${agent.name} (${agent.agentId})'s folder ${folder} is: ${failureText(error)}`,
							);
						}
					})(),
					(async () => {
						if (this.#ports.profiles.configured(profileId) === undefined)
							return;
						try {
							if (await this.#ports.sessionKept(place, profileId, session))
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

	sessionGone(agentId: AgentId, sessionId: SessionId): void {
		this.#ports.services.tasks.sessionGone(agentId, sessionId);
		this.refresh();
	}

	/**
	 * A resume found what the stopped agent `agentId`'s folder `folder` is: a file
	 * or of no one clone (`gone`), or one that serves (undefined).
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
	 * What is in the way of resuming each task's stopped agent, put on the board
	 * (`Members.setResumeObstacles`) from each record and what main holds in
	 * memory: nothing is asked of a machine.
	 */
	refresh(): void {
		const { orchestrator, tasks } = this.#ports.services;
		const found = new Map<AgentId, ResumeObstacle>();
		for (const { record, resumable, obstacle: known } of tasks
			.tasks()
			.flatMap((task) => orchestrator.members.agentsOf(task))) {
			if (!resumable && known === undefined) continue;
			const obstacle = this.#ports.folders.taskAgentObstacle(record);
			if (obstacle !== undefined) found.set(record.agentId, obstacle);
		}
		orchestrator.members.setResumeObstacles(found);
	}

	/**
	 * Resumed from its pill as `agent resume <id>` resumes it, then shown. A
	 * refusal for what the resume needs (`ResumeRefused`) opened and drew
	 * nothing: it is one notice in the person's words (the CLI's own sentence
	 * is the journal's). Undefined: refused, and said.
	 */
	async resume(agentId: AgentId): Promise<AgentId | undefined> {
		let running: AgentId;
		try {
			running = await this.#ports.resumeTaskAgent(agentId);
		} catch (error: unknown) {
			// What a machine or the CLI answered on the way (its sessions not read, a
			// launch the CLI refused).
			if (error instanceof NamedFailure) {
				this.#ports.notices.report(noticeOf(error.wire));
				return undefined;
			}
			if (!(error instanceof ResumeRefused)) throw error;
			this.#ports.notices.report(resumeRefusedNotice(error, error.message));
			return undefined;
		}
		this.#ports.arrive(goTo({ kind: "agent", agentId: running }));
		return running;
	}

	/**
	 * An ended task agent's conversation, read from its CLI's stored session
	 * without starting the CLI: Claude's session file, folded by the adapter that
	 * would draw it resumed. Codex's past comes only from its app server, which is
	 * the CLI.
	 */
	async conversation(agentId: AgentId): Promise<EndedConversationWire> {
		const found = this.#ports.services.orchestrator.tasks.resumeTarget(agentId);
		if (found === undefined) throw noTaskAgent(agentId);
		if (found.live !== undefined)
			throw new Refusal(
				`${found.agent.name} は動いています。そのページで見てください`,
			);
		const { agent } = found;
		const sessionId = lastSession(agent);
		if (sessionId === undefined)
			return {
				kind: "unreadable",
				reason: `${agent.name} には会話が残っていません。`,
			};
		if (agent.kind !== "claude")
			return {
				kind: "unreadable",
				reason: `${cliNamed(agent.kind)} の会話は CLI を起動しないと読めません。再開すると表示されます。`,
			};
		const ran = placeRan(agent);
		if (agent.profileId === undefined || ran === undefined)
			throw new Refusal(
				`${agent.name} にはセッションを読むためのプロファイルもフォルダも残っていません`,
			);
		const place = requestedOnMachine(ran.machine, ran.root);
		const on = await this.#ports.profiles.forSessions(place, agent.profileId);
		const history = await claudeHistory(on, ran.root, sessionId);
		const adapter = new ClaudeAdapter(`ended-${agentId}`);
		const events = [resumeMark(sessionId), ...history].flatMap(
			(line) => adapter.received(line).events,
		);
		return { kind: "events", events };
	}

	/**
	 * An Agent closes: its task's entry is brought up to date with what it ran
	 * before it goes.
	 */
	closed(agentId: AgentId): void {
		if (this.#ports.feed.workAgents().some((one) => one.id === agentId))
			this.observe();
	}
}
