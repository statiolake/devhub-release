import { variantWord } from "./ports.js";
import { describe, expect, it, vi } from "vitest";

import type { AgentStatus } from "../../model/domain.js";
import { type AgentReading, agentPages } from "./agentPages.js";

const WS = "ws-1";

function port(agents: readonly AgentReading[]) {
	const stop = vi.fn();
	const start = vi.fn(() => Promise.resolve("a-new"));
	const row = {
		place: { kind: "local" as const, path: "/w" },
		profileId: "codex",
		cli: "Codex",
		session: "0199-thread",
		cwd: "/w",
		updatedAt: 5,
	};
	return {
		row,
		stop,
		start,
		port: agentPages({
			agents: () => agents,
			stop,
			profiles: () => [
				{ id: "claude", label: "Claude" },
				{ id: "codex", label: "Codex" },
			],
			sessions: () =>
				Promise.resolve({
					sessions: [
						{
							profile: "codex",
							title: "Fix the reconciler",
							detail: "Codex · main",
							row,
						},
					],
					unread: [
						{ profile: "claude", cli: "Claude", reason: "not installed" },
					],
				}),
			start,
		}),
	};
}

const agent = (
	id: string,
	status: AgentStatus,
	interruptsNothing: boolean,
): AgentReading => ({
	id,
	label: `Agent ${id}`,
	status,
	interruptsNothing,
	profile: "claude",
});

describe("an Agent as a page", () => {
	it("lists the Workspace's Agents as its pages, by their labels", async () => {
		const { port: agents } = port([agent("a", "idle", true)]);
		expect(agents.of).toBe("agent");
		expect(await agents.pages(WS)).toEqual([{ id: "a", label: "Agent a" }]);
	});

	it("closes at once while stopping it interrupts nothing, and refuses with what a stop would interrupt", () => {
		const { port: agents } = port([
			agent("idle", "idle", true),
			agent("busy", "working", false),
			agent("asking", "waiting", false),
		]);
		expect(agents.refusal(WS, { id: "idle", label: "" }, [])).toBeUndefined();
		expect(agents.refusal(WS, { id: "busy", label: "" }, [])).toEqual({
			said: "a turn is in progress",
			shown: "進行中のターン",
		});
		expect(agents.refusal(WS, { id: "asking", label: "" }, [])).toEqual({
			said: "it is waiting for an answer",
			shown: "回答を待っている質問",
		});
		// An Agent that is gone has nothing left to interrupt.
		expect(agents.refusal(WS, { id: "gone", label: "" }, [])).toBeUndefined();
	});

	it("ends its page by stopping the Agent, and leaves one that is gone alone", async () => {
		const { port: agents, stop } = port([agent("busy", "working", false)]);
		await agents.end(WS, "busy");
		await agents.end(WS, "gone");
		expect(stop.mock.calls).toEqual([["busy"]]);
	});

	it("offers a new one of each profile, each a row that needs nothing more", () => {
		const { port: agents } = port([]);
		const variants = agents.variants?.(WS) ?? [];
		expect(variants).toEqual([
			{
				of: "agent",
				id: "claude",
				label: "新しいエージェント: Claude",
				english: "New Agent: Claude",
				what: { kind: "new", of: "agent", agent: { profile: "claude" } },
			},
			{
				of: "agent",
				id: "codex",
				label: "新しいエージェント: Codex",
				english: "New Agent: Codex",
				what: { kind: "new", of: "agent", agent: { profile: "codex" } },
			},
		]);
		expect(variants.map(variantWord)).toEqual([
			"new:agent:claude",
			"new:agent:codex",
		]);
	});

	it("offers each earlier session as a row that goes on with it in a new Agent, previewed by its session; a profile whose sessions could not be read is a row that says so", async () => {
		const { port: agents, row } = port([]);
		const before = (await agents.resumable?.(WS)) ?? [];
		expect(before).toEqual([
			{
				of: "agent",
				id: "resume:codex:0199-thread",
				label: "エージェントを再開: Fix the reconciler",
				english: "Resume Agent: Fix the reconciler",
				detail: "Codex · main",
				session: row,
				what: {
					kind: "new",
					of: "agent",
					agent: { profile: "codex", resume: "0199-thread" },
				},
			},
			{
				of: "agent",
				id: "resume:claude:unread",
				label: "以前のセッション: Claude",
				english: "Earlier Sessions: Claude",
				unavailable: "読み取れませんでした: not installed",
				what: { kind: "new", of: "agent", agent: { profile: "claude" } },
			},
		]);
		expect(before.map(variantWord)).toEqual([
			"new:agent:resume:codex:0199-thread",
			"new:agent:resume:claude:unread",
		]);
	});

	it("makes a new one from its start, the profile answered, and refuses one without", async () => {
		const { port: agents, start } = port([]);
		const size = { cols: 80, rows: 24 };
		expect(
			await agents.make!(WS, {
				pane: "r1",
				size,
				agent: { profile: "codex", presentation: "tui", name: "fix" },
			}),
		).toBe("a-new");
		expect(start.mock.calls).toEqual([
			[WS, { profile: "codex", presentation: "tui", name: "fix" }],
		]);
		await expect(agents.make!(WS, { pane: "r2", size })).rejects.toThrow(
			/needs its profile/,
		);
	});
});
