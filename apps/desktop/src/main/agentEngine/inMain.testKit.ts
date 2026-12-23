/** The client of an engine that runs in the test's own process, for a test of the Agents' wiring. */

import { SLEEP_OFF } from "../agent/conversation/sleepPlan.js";
import type { Runtime } from "../runtime/runtime.js";
import { EngineClient, type EngineLauncher } from "./client.js";
import { engineInMain } from "./inMain.js";

/** `launch`: another engine's process than the one here; `here` is what follows it once it is given up on. */
export function engineOn(
	localRuntime: () => Runtime,
	launch?: EngineLauncher,
): EngineClient {
	const here = engineInMain(localRuntime);
	return new EngineClient({
		launch: launch ?? here,
		here,
		settings: () => ({
			limitResume: { enabled: false, message: "" },
			sleep: SLEEP_OFF,
			goal: { maxChecks: 30 },
			loop: { maxRuns: 100, maxDays: 7 },
		}),
		log: () => undefined,
	});
}
