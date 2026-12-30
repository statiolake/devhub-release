/** The readings the Orchestrator asks of a short text step (`quickText.ts`). */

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
		screener: (prompt) => quickText.ask(prompt, "screener"),
		summarize: (prompt) => quickText.reply(prompt),
		troubleReading: (prompt) => quickText.ask(prompt),
		memoryReading: (prompt) => quickText.ask(prompt),
		wordsReading: (prompt) => quickText.ask(prompt),
		troubleSame: (prompt) => quickText.ask(prompt),
		relatedEscalations: async (answer, candidates) => {
			const reply = await quickText.ask(relatedPrompt(answer, candidates));
			return reply === undefined ? undefined : relatedIds(reply, candidates);
		},
	};
}
