/**
 * A GUI Agent's conversation as `--tell` reads and writes it, over the one the
 * window draws.
 */

import { turnReadable } from "../../../model/turns.js";
import type {
	SubmitOutcome,
	ConversationHandle,
} from "../../agent/conversation/handle.js";
import type { Agent } from "../../../model/agent.js";
import type { TellPorts } from "./ports.js";
import {
	turnOf,
	brokenWords,
	type PendingRequest,
	type RequestAnswer,
	type TranscriptEntry,
	type RequestId,
} from "../../../model/conversation.js";
import type { Usage } from "../../../model/usage.js";
import type { AsideOutcome } from "../../../model/aside.js";
import type { ShownLoop } from "../../../model/agentLoop.js";
import type {
	AgentGoal,
	GoalControls,
	GoalRequest,
} from "../../../model/goal.js";

/** Undefined for a terminal's, and for one that cannot be read now. */
export async function readableConversation(
	ports: Pick<TellPorts, "conversation">,
	agent: Agent,
): Promise<TellConversation | undefined> {
	if (!turnReadable(agent)) return undefined;
	try {
		return await ports.conversation(agent.id);
	} catch {
		return undefined;
	}
}

export interface TellConversation {
	entries(): readonly TranscriptEntry[];
	requests(): readonly PendingRequest[];
	/** `none`, `running`, `rewinding`, `connecting` or `broken`. */
	turn(): string;
	/** In the failing side's words; undefined unless `broken`. */
	failure(): string | undefined;
	usage(): Usage | undefined;
	submit(text: string): Promise<SubmitOutcome>;
	interrupt(): Promise<void>;
	answer(request: RequestId, answer: RequestAnswer): Promise<void>;
	/** `by`: who asks. */
	aside(question: string, by: string): Promise<AsideOutcome>;
	goals(): GoalControls | undefined;
	goalNow(): AgentGoal | undefined;
	goal(request: GoalRequest): Promise<void>;
	loopNow(): ShownLoop | undefined;
	readonly loop: ConversationHandle["loop"];
}

export async function tellConversation(
	conversation: ConversationHandle,
): Promise<TellConversation> {
	// Read once and again after each thing done to it: the transcript
	// is the conversation engine's, and a read is a request there.
	let { transcript } = await conversation.snapshot();
	const reread = async () => {
		({ transcript } = await conversation.snapshot());
	};
	return {
		entries: () => transcript.entries,
		requests: () => transcript.requests,
		turn: () => {
			const { state } = transcript;
			return turnOf(state) ?? state.kind;
		},
		failure: () => {
			const { state } = transcript;
			return state.kind === "broken" ? brokenWords(state.failure) : undefined;
		},
		usage: () => transcript.usage,
		submit: async (text) => {
			const outcome = await conversation.submit(text, []);
			await reread();
			return outcome;
		},
		interrupt: async () => {
			await conversation.command({ kind: "interrupt" });
			await reread();
		},
		aside: async (question, by) =>
			conversation.asideOutcome(await conversation.aside(question, by)),
		goals: () => transcript.session.goals,
		goalNow: () => transcript.goal,
		goal: async (request) => {
			await conversation.command({ kind: "goal", request });
			await reread();
		},
		loopNow: () => transcript.loop,
		loop: async (request, by) => {
			await conversation.loop(request, by);
			await reread();
		},
		answer: async (request, answer) => {
			await conversation.command({
				kind: "answer",
				request: request,
				answer,
			});
			await reread();
		},
	};
}
