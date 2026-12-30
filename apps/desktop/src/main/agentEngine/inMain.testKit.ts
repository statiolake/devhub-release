import { SLEEP_OFF } from "../agent/conversation/sleepPlan.js";
import type { Runtime } from "../runtime/runtime.js";
import {
	EngineClient,
	type EngineClientOptions,
	type EngineLauncher,
} from "./client.js";
import { engineInMain } from "./inMain.js";

/**
 * `launch`: another engine's process than the one here, which follows it once
 * it is given up on.
 */
export function engineOn(
	localRuntime: () => Runtime,
	launch?: EngineLauncher,
): EngineClient {
	const here = engineInMain(localRuntime);
	return engineClient({ launch: launch ?? here, here });
}

/** With what is off in the settings off. */
export const engineClient = (
	given: Pick<EngineClientOptions, "launch" | "here"> &
		Partial<EngineClientOptions>,
): EngineClient =>
	new EngineClient({
		settings: () => ({
			limitResume: { enabled: false, message: "" },
			sleep: SLEEP_OFF,
			goal: { maxChecks: 30 },
			loop: { maxRuns: 100, maxDays: 7 },
		}),
		log: () => undefined,
		...given,
	});
