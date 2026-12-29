/** `agent child`: an Agent's own helper, asked for with nothing but words. */

import { anAgentId } from "../../../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { ownSessionMeta } from "../../../../model/ownSessions.js";
import { setup, viaSocket } from "../service.testKit.js";
import type { TellCaller } from "../caller.js";
import { openAgents } from "../agents.js";

function family() {
	const all = setup();
	const parent = openAgents(all.ports).find((one) =>
		one.id.startsWith("aaaa1111"),
	)!;
	const by = (gone?: AbortSignal): TellCaller =>
		({
			agentId: parent.id,
			workspaceId: parent.workspaceId,
			machine: "local",
			...(gone === undefined ? {} : { gone }),
		}) as never;
	return { ...all, parent, by };
}

describe("agent child", () => {
	it("starts one like its parent, and answers with what it said", async () => {
		const { ports, service, parent, by } = family();
		ports.childAnswer = Promise.resolve({
			name: "look",
			outcome: { kind: "answered", text: "found it" },
		});
		const answer = await viaSocket(
			service,
			["agent", "child", "--text", "look at x"],
			by(),
		);
		expect(answer.message).toBe("found it");
		expect(ports.childrenAsked).toMatchObject([
			{ parent: { id: parent.id }, profileId: parent.profile.id },
		]);
		expect(ports.childrenTold).toEqual([]);
	});

	it("has the answer sent as a message when it is asked for so, or its command is stopped", async () => {
		const { ports, service, parent, by } = family();
		await viaSocket(
			service,
			["agent", "child", "--text", "look", "--background"],
			by(),
		);
		expect(ports.childrenTold).toEqual([parent.id]);
		ports.childAnswer = new Promise(() => undefined);
		const gone = new AbortController();
		const waiting = viaSocket(
			service,
			["agent", "child", "--text", "look"],
			by(gone.signal),
		);
		gone.abort();
		await waiting;
		expect(ports.childrenTold).toEqual([parent.id, parent.id]);
	});

	it("is no child's, nor anybody's who is no Agent", async () => {
		const { ports, service, parent, by } = family();
		for (const [key, value] of Object.entries(
			ownSessionMeta("child", anAgentId("someone")),
		))
			parent.setMeta(key, value);
		await expect(
			viaSocket(service, ["agent", "child", "--text", "look"], by()),
		).rejects.toThrow("子エージェントを始められるのは");
		await expect(
			viaSocket(service, ["agent", "child", "--text", "look"], undefined),
		).rejects.toThrow("agent child");
		expect(ports.childrenAsked).toEqual([]);
	});
});
