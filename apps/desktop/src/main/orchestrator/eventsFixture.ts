/**
 * The dispatcher for tests, on a mode of its own: what the service's
 * `OrchestratorModeControl` is to the real one (the dispatcher keeps no
 * copy of the mode). `setMode` moves it and tells the dispatcher, as the
 * service's mode change does; `pause` and `resume` are off and full.
 */

import { EventDispatcher, type EventDelivery } from "./events.js";
import type { OrchestratorMode } from "./mode.js";

export type TestDispatcher = EventDispatcher & {
	setMode(mode: OrchestratorMode): number;
	pause(): number;
	resume(): number;
};

export function dispatcherIn(
	delivery: Omit<EventDelivery, "mode"> & { readonly mode?: OrchestratorMode },
): TestDispatcher {
	const held = { mode: delivery.mode ?? "full" };
	const dispatcher = new EventDispatcher({
		...delivery,
		mode: () => held.mode,
	}) as TestDispatcher;
	dispatcher.setMode = (mode) => {
		held.mode = mode;
		return dispatcher.modeChanged();
	};
	dispatcher.pause = () => dispatcher.setMode("off");
	dispatcher.resume = () => dispatcher.setMode("full");
	return dispatcher;
}
