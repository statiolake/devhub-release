/**
 * What the Orchestrator reads and does in an Agent's conversation: its
 * members', and its own leader's. `OrchestratorServicePorts` says what each is
 * for.
 */

import { personText } from "../../model/conversation.js";
import { runningWork } from "../../model/runningWork.js";
import {
	activityExcerpt,
	transcriptExcerpt,
} from "../../model/devhubEscalation.js";
import { declineQuestions } from "../../model/conversationReadings.js";
import { type AgentId } from "../../model/ids.js";
import type {
	PendingRequest,
	RequestAnswer,
	Transcript,
	RequestId,
} from "../../model/conversation.js";
import type { Config } from "../../model/config.js";
import { Refusal } from "../../model/refusal.js";
import { wordsAfterTold } from "../../model/turns.js";
import type { WordsOutcome } from "../agent/conversation/heldRecord.js";
import { leaderTurnOf } from "../orchestrator/leaderWords.js";
import type { OrchestratorServicePorts } from "../orchestrator/orchestratorService.js";
import { limitResumeSettingsOf } from "./agentConversations.js";
import type { LateServices } from "./lateServices.js";
import { RunningTools } from "./runningTools.js";

export interface MemberConversationsPorts {
	readonly services: Pick<LateServices, "agents" | "engine">;
	readonly config: () => Config;
	readonly agentIds: () => ReadonlySet<AgentId>;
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
	const conversation = (agentId: AgentId) =>
		services.agents.conversations.of(agentId);
	const transcriptOf = (agentId: AgentId): Promise<Transcript | undefined> =>
		services.agents.conversations.transcript(agentId);
	/** False: the request is over, or takes no such answer. */
	const answerOpen = async (
		agentId: AgentId,
		requestId: RequestId,
		answerOf: (open: PendingRequest) => RequestAnswer | undefined,
	): Promise<boolean> => {
		const its = await services.agents.conversations.find(agentId);
		if (its === undefined)
			throw new Refusal(
				`${agentId} has no conversation DevHub reads`,
				"このエージェントには DevHub が読める会話がありません。",
			);
		const { transcript } = await its.snapshot();
		const open = transcript.requests.find((one) => one.id === requestId);
		const answer = open === undefined ? undefined : answerOf(open);
		if (open === undefined || answer === undefined) return false;
		await its.command({ kind: "answer", requestId: open.id, answer });
		return true;
	};
	return {
		declineQuestion: (agentId, requestId, words) =>
			answerOpen(agentId, requestId, (open) => declineQuestions(open, words)),
		answerPermission: (agentId, requestId, answer) =>
			answerOpen(agentId, requestId, () => answer),
		limitResumeWords: () => limitResumeSettingsOf(config()).message,
		membersAre: (ids) => {
			services.engine.membersAre(ids);
		},
		deliver: (agentId, message, noLonger) =>
			new Promise<WordsOutcome>((settle, failed) => {
				const { adapter } = services.agents;

				const held = adapter.queueInjection({
					...message,
					agentId,
					origin: message.origin ?? "event",
					settled: settle,
				});
				// Those being written by then arrive, and are said to have.
				noLonger?.addEventListener("abort", () => {
					adapter.cancelInjection(agentId, held).catch(failed);
				});
			}),
		interruptTurn: async (agentId) => {
			const its = await conversation(agentId);
			await its.command({ kind: "interrupt" });
		},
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
		leaderTurn: async (agentId) => {
			const transcript = await transcriptOf(agentId);
			return transcript === undefined
				? undefined
				: leaderTurnOf(transcript.entries);
		},
		personMessage: async (agentId) => {
			const transcript = await transcriptOf(agentId);
			const last = transcript?.entries.findLast(
				(one) => personText(one) !== undefined,
			);
			return last && personText(last);
		},
		transcript: async (agentId) => {
			const transcript = await transcriptOf(agentId);
			return transcriptExcerpt(transcript?.entries ?? []);
		},
		lastWords: async (agentId, told) => {
			const transcript = await transcriptOf(agentId);
			if (transcript === undefined) return { kind: "gone" };
			const turn = wordsAfterTold(transcript.entries, told);
			return turn === undefined
				? { kind: "not_found" }
				: { kind: "turn", turn };
		},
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
