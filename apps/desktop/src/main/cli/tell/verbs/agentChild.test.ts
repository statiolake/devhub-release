import { anAgentId } from "../../../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { ownSessionMeta } from "../../../../model/ownSessions.js";
import { setup, viaSocket } from "../service.testKit.js";
import type { TellCaller } from "../caller.js";
import { openAgents } from "../agents.js";
import { fakeOf } from "../../../../model/fake.testKit.js";

function family() {
	const all = setup();
	const parent = openAgents(all.ports).find((one) =>
		one.id.startsWith("aaaa1111"),
	)!;
	const by = (gone?: AbortSignal): TellCaller =>
		fakeOf<TellCaller>("TellCaller", {
			agentId: parent.id,
			workspaceId: parent.workspaceId,
			machine: "local",
			asker: gone === undefined ? undefined : { gone, held: () => undefined },
		});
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

	it("runs on what is chosen for it, else on its parent's own, and on nothing that cannot be", async () => {
		const { ports, service, by } = family();
		ports.runsOver = () => ({ model: "haiku", effort: "high" });
		const ask = (...flags: string[]) =>
			viaSocket(
				service,
				["agent", "child", "--text", "look", "--background", ...flags],
				by(),
			);
		await ask("--effort", "low");
		await ask(
			...["--profile", "codex", "--model", "gpt-6.3-astra", "--effort", "low"],
		);
		expect(ports.childrenAsked).toMatchObject([
			{
				model: { name: "haiku", chosen: false },
				effort: { name: "low", chosen: true },
			},
			{
				profileId: "codex",
				model: { name: "gpt-6.3-astra", chosen: true },
				effort: { name: "low", chosen: true },
			},
		]);
		await expect(ask("--profile", "codex", "--model", "opus")).rejects.toThrow(
			"モデル opus は Claude Code のものなので",
		);
		expect(ports.childrenAsked).toHaveLength(2);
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

	it("goes on with no session an Agent came to run while its CLI was asked for it", async () => {
		const { ports, service, by } = family();
		const session = "550e8400-e29b-41d4-a716-446655440077";
		let runs = false;
		Object.assign(ports, {
			sessionPresent: () => {
				runs = true;
				return Promise.resolve(true);
			},
			knownSession: () => (runs ? { liveAgentId: anAgentId("other") } : {}),
		});
		await expect(
			viaSocket(
				service,
				["agent", "child", "--text", "more", "--resume", session],
				by(),
			),
		).rejects.toThrow("が動かしています");
		expect(ports.childrenAsked).toEqual([]);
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
