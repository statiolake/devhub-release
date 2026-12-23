/**
 * The readings the Orchestrator asks of a short text step (`quickText.ts`).
 * Each is one of the ports it is made with (`OrchestratorServicePorts`).
 */

import type { OrchestratorServicePorts } from "../orchestrator/orchestratorService.js";
import { relatedIds, relatedPrompt } from "../orchestrator/quickAsk.js";
import type { QuickText } from "./quickText.js";

export function quickReadings(
	quickText: Pick<QuickText, "ask" | "reply">,
): Pick<
	OrchestratorServicePorts,
	| "screener"
	| "summarize"
	| "troubleReading"
	| "memoryReading"
	| "wordsReading"
	| "troubleSame"
	| "relatedEscalations"
> {
	return {
		// The screener: a one-shot step on its own purpose's profile.
		screener: (prompt) => quickText.ask(prompt, "screener"),
		// The `quick_text` steps: which of many open escalations a worded
		// answer touches, a task's workflow state, the wait audit.
		// `quick_text` alone (no fallback).
		summarize: (prompt) => quickText.reply(prompt),
		// A report DevHub raised by itself, read before the person is
		// alerted: the same `quick_text` step.
		troubleReading: (prompt) => quickText.ask(prompt),
		// The master's answer read for a lesson for the leader's memory
		// (`model/leaderMemory.ts`): the same `quick_text` step.
		memoryReading: (prompt) => quickText.ask(prompt),
		wordsReading: (prompt) => quickText.ask(prompt),
		// An agent's report checked against the open ones before it is
		// filed: the same `quick_text` step.
		troubleSame: (prompt) => quickText.ask(prompt),
		relatedEscalations: async (answer, candidates) => {
			const reply = await quickText.ask(relatedPrompt(answer, candidates));
			return reply === undefined ? undefined : relatedIds(reply, candidates);
		},
	};
}
