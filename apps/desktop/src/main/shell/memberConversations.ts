/**
 * What the Orchestrator reads in an Agent's conversation, and does in one: its
 * members', and its own leader's. Each is one of the ports it is made with
 * (`OrchestratorServicePorts`, which says what each is for).
 */

import { runningWork } from "../../model/runningWork.js";
import {
	activityExcerpt,
	transcriptExcerpt,
} from "../../model/devhubEscalation.js";
import { declineQuestions } from "../../model/conversationReadings.js";
import { agentId as parseAgentId } from "../../model/ids.js";
import type {
	PendingRequest,
	RequestAnswer,
	Transcript,
} from "../../model/conversation.js";
import type { Config } from "../../model/config.js";
import { Refusal } from "../../model/refusal.js";
import { wordsAfterTold } from "../../model/turns.js";
import type { TakenWords } from "../orchestrator/eventDispatcher.js";
import { leaderTurnOf } from "../orchestrator/leaderWords.js";
import type { OrchestratorServicePorts } from "../orchestrator/orchestratorService.js";
import { limitResumeSettingsOf } from "./agentConversations.js";
import type { LateServices } from "./lateServices.js";
import { RunningTools } from "./runningTools.js";

export interface MemberConversationsPorts {
	readonly services: Pick<LateServices, "agents" | "engine">;
	/** The settings as they are when asked. */
	readonly config: () => Config;
	/** The Agents there are. */
	readonly agentIds: () => ReadonlySet<string>;
}

export type MemberConversations = Pick<
	OrchestratorServicePorts,
	| "deliver"
	| "declineQuestion"
	| "answerPermission"
	| "limitResumeWords"
	| "membersAre"
	| "interruptTurn"
	| "runningWork"
	| "stopWork"
	| "leaderTurn"
	| "personMessage"
	| "transcript"
	| "lastWords"
	| "activity"
>;

export function memberConversations(
	ports: MemberConversationsPorts,
): MemberConversations {
	const { services, agentIds, config } = ports;
	const runningTools = new RunningTools(agentIds);
	const conversation = (agentId: string) =>
		services.agents.conversations.of(parseAgentId(agentId));
	const transcriptOf = (agentId: string): Promise<Transcript | undefined> =>
		services.agents.conversations.transcript(parseAgentId(agentId));
	/** What the Agent's CLI asked as `request` answered as its card is; false: it is over, or takes no such answer. */
	const answerOpen = async (
		agentId: string,
		request: string,
		answerOf: (open: PendingRequest) => RequestAnswer | undefined,
	): Promise<boolean> => {
		const its = await services.agents.conversations.find(parseAgentId(agentId));
		if (its === undefined)
			throw new Refusal(
				`${agentId} has no conversation DevHub reads`,
				"このエージェントには DevHub が読める会話がありません。",
			);
		const { transcript } = await its.snapshot();
		const open = transcript.requests.find((one) => one.id === request);
		const answer = open === undefined ? undefined : answerOf(open);
		if (open === undefined || answer === undefined) return false;
		await its.command({ kind: "answer", request: open.id, answer });
		return true;
	};
	return {
		// An orchestrated agent's question tool declined with the
		// orchestrator's words.
		declineQuestion: (agentId, request, words) =>
			answerOpen(agentId, request, (open) => declineQuestions(open, words)),
		answerPermission: (agentId, request, answer) =>
			answerOpen(agentId, request, () => answer),
		limitResumeWords: () => limitResumeSettingsOf(config()).message,
		membersAre: (ids) => {
			services.engine.membersAre(ids);
		},
		// Settled when the agent's CLI took the words, with the write's
		// receipt (or never will).
		deliver: (agentId, text, pictures, origin = "event", noLonger) =>
			new Promise<TakenWords | "withdrawn" | false>((settle, failed) => {
				const { adapter } = services.agents;
				const id = parseAgentId(agentId);
				const held = adapter.queueInjection({
					agentId: id,
					text,
					origin,
					pictures,
					settled: (outcome) => {
						settle(
							outcome.kind === "written"
								? { written: outcome.written }
								: outcome.kind === "withdrawn"
									? "withdrawn"
									: false,
						);
					},
				});
				// Those being written by then arrive, and are said to have.
				noLonger?.addEventListener("abort", () => {
					adapter.cancelInjection(id, held).catch(failed);
				});
			}),
		// The person's instruction for a member at work: its turn
		// interrupted through its CLI's own interrupt (the Agent SDK's
		// `interrupt()`, Codex's `turn/interrupt`); the words follow once
		// it has ended (`MemberWords.interruptFor`).
		interruptTurn: async (agentId) => {
			const its = await conversation(agentId);
			await its.command({ kind: "interrupt" });
		},
		// What a leader's session runs, and one of it stopped: as the person's
		// own Stop and a task's 「停止」 do.
		runningWork: async (agentId) => {
			const { transcript } = await (await conversation(agentId)).snapshot();
			return runningWork(transcript.entries, transcript.backgroundTasks);
		},
		stopWork: async (agentId, { id, where }) => {
			const its = await conversation(agentId);
			await its.command(
				where === "foreground"
					? { kind: "interrupt" }
					: { kind: "stop-task", task: id },
			);
		},
		// The main leader's last turn, read for words to the master.
		leaderTurn: async (agentId) => {
			const transcript = await transcriptOf(agentId);
			return transcript === undefined
				? undefined
				: leaderTurnOf(transcript.entries);
		},
		// The person's last message, for an agent they hand over.
		personMessage: async (agentId) => {
			const transcript = await transcriptOf(agentId);
			const last = transcript?.entries.findLast(
				(one) => one.kind === "user" && one.origin === "person",
			);
			return last?.kind === "user" ? last.text : undefined;
		},
		// A rule's escalation carries the transcript just before it.
		transcript: async (agentId) => {
			const transcript = await transcriptOf(agentId);
			return transcriptExcerpt(transcript?.entries ?? []);
		},
		// A rung's agent's words back, for a report the ladder ran out on.
		lastWords: async (agentId, told) => {
			const transcript = await transcriptOf(agentId);
			if (transcript === undefined) return "gone";
			return wordsAfterTold(transcript.entries, told) ?? "not_found";
		},
		// What a working member is doing (tool lines and the CLI's
		// background tasks), for the check of whether it waits.
		activity: async (agentId) => {
			const its = await conversation(agentId);
			const { transcript } = await its.snapshot();
			const now = Date.now();
			return activityExcerpt(
				transcript.entries,
				transcript.backgroundTasks,
				now,
				runningTools.read(agentId, transcript.entries, now),
			);
		},
	};
}
