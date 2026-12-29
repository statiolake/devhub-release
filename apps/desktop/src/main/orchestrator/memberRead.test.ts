import { expect, it } from "vitest";
import {
	agentHoldsBackground,
	agentRuns,
	agentStopped,
	agentWorks,
	statusTold,
} from "../../model/memberState.js";
import { SaidAgents } from "../../model/agents.testKit.js";
import { routerTurnNow } from "./routerTurn.js";
import { memberReadings } from "./memberRead.testKit.js";
import { MIN, WORKER } from "./orchestratorWorld.testKit.js";

const START = 1_000_000;

/** What the rules on one Agent say of each way it can stand. */
it("a member's conversation, each way it stands, is read as", async () => {
	const lines = [...memberReadings(START)].map(([name, reading]) => {
		// At work before it, for a turn of upkeep is read as what was before.
		const said = new SaidAgents();
		said.as([{ id: WORKER, status: "working" }]);
		const agent = said.as([{ id: WORKER, ...reading }])[0]!;
		const says = {
			works: agentWorks(agent),
			runs: agentRuns(agent),
			background: agentHoldsBackground(agent),
			stopped: agentStopped(agent),
			sending: agent.sending,
		};
		const yes = Object.entries(says).flatMap(([word, so]) => (so ? word : []));
		// A turn of the router's whose words reached it as this one's did.
		const router = (minutes: number) =>
			routerTurnNow(
				{
					sends: [{ at: START, outcome: { kind: "written", written: 1 } }],
					listed: true,
					startedAt: START,
				},
				agent,
				false,
				{ away: false, backAt: undefined },
				START + minutes * MIN,
			)?.how ?? "on";
		return `${name}: ${statusTold(agent)}${yes.map((word) => ` ${word}`).join("")}; router ${router(1)} ${router(11)}`;
	});
	await expect(lines.join("\n") + "\n").toMatchFileSnapshot(
		"memberRead.pin.txt",
	);
});
