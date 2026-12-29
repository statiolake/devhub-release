/**
 * What an Agent that reads an answered escalation learns, as data: the
 * person's answer, and whether it took the recommendation.
 */

import { nextMoment } from "../../../../model/waiting.testKit.js";
import { expect, it } from "vitest";

import {
	coordinator,
	ORCHESTRATOR,
	orchestrated,
	viaSocket,
} from "../service.testKit.js";
import { aRaise } from "../../../orchestrator/orchestratorWorld.testKit.js";

it("an answered escalation, and its task, say what the person answered and that it took the recommendation", async () => {
	const { service, ports } = orchestrated();
	const { orchestrator } = ports;
	const task = ports.service.tasks.newTask({ title: "移行" });
	const raised = ports.service.escalations.raise(
		aRaise(task.id, {
			recommendation: { text: "移行を実行する", reversible: true },
			title: "移行してよいですか",
			markdown: "本番を移行します。",
		}),
	);
	// The leader's turn that raised it ends: it stands before the person.
	ports.spaces = ports.spaces.map((space) => ({
		...space,
		agents: space.agents.map((one) =>
			one.id === ORCHESTRATOR ? { ...one, status: "idle" } : one,
		),
	}));
	ports.service.observe();
	await nextMoment();
	await ports.service.answers.give(raised.id, "はい");
	const answered = expect.objectContaining({
		id: raised.id,
		state: "answered",
		answer: expect.objectContaining({
			markdown: "はい",
			accepted: true,
		}) as unknown,
	}) as unknown;
	const data = async (words: readonly string[]) =>
		(await viaSocket(service, words, coordinator)).data;
	expect(await data(["escalation", "show", String(raised.id)])).toEqual(
		answered,
	);
	expect(await data(["task", "show", String(task.id)])).toMatchObject({
		escalations: [answered],
	});
	// A page draws the answer's words alone.
	const page = orchestrator.board.wire().tasks.find((one) => one.id === task.id)
		?.escalations[0]?.answer;
	expect(page).toMatchObject({ markdown: "はい" });
	expect(page).not.toHaveProperty("accepted");
});
