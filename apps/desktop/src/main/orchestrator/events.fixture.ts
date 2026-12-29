/**
 * The dispatcher for tests, on a mode of its own: what the service's
 * `OrchestratorModeControl` is to the real one (the dispatcher keeps no
 * copy of the mode). `setMode` moves it and tells the dispatcher, as the
 * service's mode change does; `pause` and `resume` are off and full.
 */

import { type AgentId } from "../../model/ids.js";
import { EVENT_PLACEHOLDER } from "../../model/orchestratorEvents.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { EventDispatcher, type EventDelivery } from "./eventDispatcher.js";
import type { OrchestratorMode } from "../../model/orchestratorModes.js";

export type TestDispatcher = EventDispatcher & {
	setMode(mode: OrchestratorMode): void;
	pause(): void;
	resume(): void;
};

export function dispatcherIn(
	delivery: Partial<Omit<EventDelivery, "mode">> & {
		readonly mode?: OrchestratorMode;
		/** Each message as the router would take it, with no pool (`forward` absent). */
		readonly deliver: (agentId: AgentId, text: string) => void;
	},
): TestDispatcher {
	const held = { mode: delivery.mode ?? "full" };
	const { deliver, ...rest } = delivery;
	const dispatcher = new EventDispatcher({
		orchestrator: () => anAgentId("orch"),
		// Every event, said in its own words alone.
		settings: () => ({
			event_prompt: EVENT_PLACEHOLDER,
			init_prompt: undefined,
			permissions: [],
			events: ["*"],
		}),
		pinned: () => false,
		changed: () => undefined,
		log: () => undefined,
		now: Date.now,
		...rest,
		// No pool: the router carries every delivery, each message sent.
		forward:
			delivery.forward ??
			((agentId, texts) => {
				for (const text of texts) deliver(agentId, text);
			}),
		mode: () => held.mode,
	}) as TestDispatcher;
	dispatcher.setMode = (mode) => {
		const from = held.mode;
		held.mode = mode;
		dispatcher.modeChanged(from);
	};
	dispatcher.pause = () => dispatcher.setMode("off");
	dispatcher.resume = () => dispatcher.setMode("full");
	return dispatcher;
}
