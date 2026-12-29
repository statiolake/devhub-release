/** The Agents' wiring (`wireAgents`) in a test: what it is not about is off, and every folder is trusted. */

import {
	AGENTS_OFF,
	memoryRecords,
} from "../agent/conversation/limitResume.testKit.js";
import { NO_GOAL_JUDGE } from "../agent/conversation/ports.testKit.js";
import { engineOn } from "../agentEngine/inMain.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { OWNER } from "../terminal/tmux.testKit.js";
import { wireAgents } from "./agentWiring.js";

type Wiring = Parameters<typeof wireAgents>[0];

/** The trust of a folder that starts no server and names no program. */
export const trusts = (projectRoot = "/"): Wiring["folderTrust"] => ({
	check: () =>
		Promise.resolve({
			servers: [],
			leftOut: [],
			programsOff: [],
			keepOut: [],
			projectRoot,
		}),
});

export const wireAgentsWith = (
	given: Pick<Wiring, "ptys" | "model" | "machineRuntime" | "report"> &
		Partial<Wiring>,
) =>
	wireAgents({
		observed: () => undefined,
		clientVersion: "0.0.0-test",
		profileTag: "0123456789ab",
		owner: OWNER,
		settings: AGENTS_OFF,
		heldMessages: memoryRecords(),
		goalJudge: NO_GOAL_JUDGE,
		engine: given.engine ?? engineOn(() => given.machineRuntime(THIS_MACHINE)),
		folderTrust: trusts(),
		...given,
	});
