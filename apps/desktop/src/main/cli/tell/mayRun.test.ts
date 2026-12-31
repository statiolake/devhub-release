import {
	aGateId,
	anEscalationId,
	aTaskId,
} from "../../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import type { SessionContext } from "../../orchestrator/sessionContext.js";
import { onlyReads, VERB_CARDS } from "../../../model/verbCards.js";
import { actStanding } from "./mayRun.js";
import { typedSubjects } from "./subjects.js";
import { answered, CALLERS, commandOf, TARGET } from "./whoMayRun.testKit.js";

const worker: SessionContext = { role: "worker", taskId: aTaskId(12) };
const gateCheck: SessionContext = { role: "gate-check", gateId: aGateId(4) };
const gatesCheck: SessionContext = {
	role: "gate-check",
	gateIds: [aGateId(4), aGateId(6)],
};
const handler: SessionContext = {
	role: "handler",
	taskId: aTaskId(3),
	escalationId: anEscalationId(5),
};

const OWN = { told: false, also: false };
const ALSO = { told: false, also: true };

/** Who may run what is `whoMayRun.test.ts`'s, whole. */
describe("an act and its caller's own subject", () => {
	it.each<[string, SessionContext | undefined, string, object]>([
		["no session's", undefined, "task edit 3 --title T", OWN],
		["a read, whatever it names", worker, "task show 7", OWN],
		["a member's own task", worker, "task link 12 https://x.test/1", OWN],
		["a member's own", worker, "agent send a1 --text go", OWN],
		[
			"another task's",
			worker,
			"task link 7 https://x.test/1",
			{ told: true, also: true },
		],
		[
			"a start for another",
			worker,
			"agent new --managed --task 7",
			{ told: true, also: true },
		],
		[
			"one of another gone on with",
			worker,
			"agent resume %7",
			{ told: true, also: true },
		],
		[
			"the plan's upkeep, its own task",
			worker,
			"task edit 12 --title T",
			{ told: true, also: false },
		],
		[
			"the plan's upkeep, others too",
			worker,
			"task priority set 12 1",
			{ told: true, also: true },
		],
		[
			"a question of an Agent's, forwarded",
			worker,
			"agent forward a1 r1",
			{ told: true, also: false },
		],
		["its gate", gateCheck, "task gate pass g4", OWN],
		["another gate", gateCheck, "task gate wait g5 --note later", ALSO],
		["each of its gates", gatesCheck, "task gate pass g6", OWN],
		["not one of its gates", gatesCheck, "task gate pass g7", ALSO],
		["a leader's turn's task", handler, "task edit 3 --title T", OWN],
		["another task of a leader's turn", handler, "task edit 8 --title T", ALSO],
		[
			"dependencies naming its task and another",
			handler,
			"task deps set 3=8",
			ALSO,
		],
		["another escalation", handler, "escalation withdraw 6", ALSO],
		[
			"the main leader's, about anything",
			{ role: "router" },
			"task priority set 1 2",
			OWN,
		],
	])("%s", (_name, context, line, lane) => {
		const command = commandOf(line);
		const { tasks, escalations, gates } = typedSubjects(command);
		expect(
			actStanding(context, command, {
				tasks: tasks.map(aTaskId),
				escalations: escalations.map(anEscalationId),
				gates: gates.map(aGateId),
			}),
		).toEqual(lane);
	});
});

describe("a line of which one form only reads", () => {
	const READS = [
		["orchestrator mode", "orchestrator status"],
		[`agent meta ${TARGET}`, `agent show ${TARGET}`],
	] as const;

	it("is read by its form, and the form that changes something is another verb, held as it was", async () => {
		for (const [reads, changes] of [
			["orchestrator mode", "orchestrator mode off"],
			["secrets approve", "secrets approve q1"],
			[`agent-access ${TARGET}`, `agent-access ${TARGET} private=off`],
			[`agent-access ${TARGET}`, `agent-access ${TARGET} private=on`],
			[`agent-access ${TARGET}`, `agent-access ${TARGET} --settings`],
			[`agent meta ${TARGET}`, `agent meta ${TARGET} set role x`],
			[`agent meta ${TARGET}`, `agent meta ${TARGET} unset role`],
		] as const) {
			expect(onlyReads(commandOf(reads).verb), reads).toBe(true);
			expect(onlyReads(commandOf(changes).verb), changes).toBe(false);
		}
		for (const [name, caller] of Object.entries(CALLERS))
			if (caller?.agentId !== undefined)
				expect(
					await answered(commandOf("orchestrator mode off"), caller),
					name,
				).toMatch(
					/「orchestrator mode を実行できるのはマスターだけです|番は終わっています/u,
				);
		expect(VERB_CARDS["orchestrator-mode"].by).toEqual(["person"]);
	});

	it("says nothing its caller cannot read by what says the whole of it", async () => {
		for (const [part, whole] of READS)
			for (const [name, caller] of Object.entries(CALLERS)) {
				const [said, all] = await Promise.all(
					[part, whole].map((line) =>
						answered(commandOf(line), caller, { words: true }),
					),
				);
				// Refused, or asked of the person.
				const held = /^(?:「|ホストの外を聞く \([^)]*\))/u.exec(said!)?.[0];
				if (held !== undefined) {
					expect(all!.startsWith(held), `${name}: ${part}`).toBe(true);
					continue;
				}
				for (const line of said!.split("\n"))
					expect(all, `${name}: ${part}`).toContain(line);
			}
	});
});
