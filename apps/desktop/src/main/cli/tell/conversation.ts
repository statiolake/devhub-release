/**
 * A GUI Agent's conversation as `--tell` reads and writes it (`TellConversation`),
 * over the one the window draws.
 */

import { turnReadable } from "../../../model/turns.js";
import type { SubmitOutcome } from "../../agent/conversation/handle.js";
import type { Agent } from "../../../model/agent.js";
import type { TellPorts } from "./ports.js";
import { turnOf, brokenWords } from "../../../model/conversation.js";
import type { ConversationHandle } from "../../agent/conversation/handle.js";
import type {
	PendingRequest,
	RequestAnswer,
	TranscriptEntry,
	RequestId,
} from "../../../model/conversation.js";
import type { Usage } from "../../../model/usage.js";
import type { AsideOutcome } from "../../../model/aside.js";
import type { ShownLoop } from "../../../model/agentLoop.js";
import type {
	AgentGoal,
	GoalControls,
	GoalRequest,
} from "../../../model/goal.js";

/**
 * `agent`'s conversation, for what goes without one: undefined for a
 * terminal's, and for one that cannot be read now.
 */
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

/** One GUI Agent's conversation, as far as a command line reaches into it. */
export interface TellConversation {
	entries(): readonly TranscriptEntry[];
	requests(): readonly PendingRequest[];
	/** `none`, `running`, `rewinding`, `connecting` or `broken`. */
	turn(): string;
	/** Why it is `broken`, in the failing side's words; else undefined. */
	failure(): string | undefined;
	usage(): Usage | undefined;
	/**
	 * The person's words, on the composer's own path: held while the Agent
	 * cannot take them (a turn runs, it starts, something waits before them).
	 */
	submit(text: string): Promise<SubmitOutcome>;
	interrupt(): Promise<void>;
	answer(request: RequestId, answer: RequestAnswer): Promise<void>;
	/** Ask on the side, as `by`: what came of it, once something has. */
	aside(question: string, by: string): Promise<AsideOutcome>;
	/** What its goal takes beyond set and clear; undefined: it can have none (`SessionFacts.goals`). */
	goals(): GoalControls | undefined;
	/** The goal as it stands (`Transcript.goal`). */
	goalNow(): AgentGoal | undefined;
	/** Set, pause, resume or clear its goal, at once (`model/goal.ts`). */
	goal(request: GoalRequest): Promise<void>;
	/** What DevHub sends it again and again, if anything (`model/agentLoop.ts`). */
	loopNow(): ShownLoop | undefined;
	/** Set, pause, resume, stop or put off its loop; refused with why. */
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
			return turnOf(state) ?? state.phase;
		},
		failure: () => {
			const { state } = transcript;
			return state.phase === "broken" ? brokenWords(state.failure) : undefined;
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
