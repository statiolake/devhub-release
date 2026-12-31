import { sessionId, type AgentId } from "../../model/ids.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import type { Agent } from "../../model/agent.js";
import {
	anAgentId,
	aWorkspaceId,
	anAgentProfileId,
	aPageId,
} from "../../model/ids.testKit.js";
import type { OngoingWork } from "../../model/ongoingWork.js";
import { agentAs } from "../../model/agents.testKit.js";
import type { PageOf } from "../../model/page.js";
import {
	NO_PAGES,
	pagesById,
	type WorkspacePages,
} from "../../model/workspacePages.js";
import { type PageEntry, variantWord } from "./ports.js";
import { describe, expect, it, vi } from "vitest";

import { agentPages } from "./agentPages.js";

const WS = aWorkspaceId("ws-1");

const page = (id: string): PageOf<"agent"> => ({
	id: aPageId(`page-${id}`),
	content: { kind: "agent", agentId: anAgentId(id) },
});
const entry = (id: string): PageEntry<"agent"> => ({
	page: page(id),
	label: "",
});

function port(agents: readonly Agent[], open: readonly string[] = []) {
	const stop = vi.fn();
	let pages: WorkspacePages = NO_PAGES;
	// The model gives the Agent it starts its page.
	const start = vi.fn(() => {
		const made = page("a-new");
		pages = { ...pages, pages: pagesById([made]) };
		return Promise.resolve(anAgentId("a-new"));
	});
	const row = {
		place: { kind: "local" as const, path: "/w" },
		profileId: anAgentProfileId("codex"),
		cli: "Codex",
		sessionId: sessionId("0199-thread"),
		cwd: "/w",
		updatedAt: 5,
	};
	return {
		row,
		stop,
		start,
		port: agentPages({
			agent: (id) => agents.find((one) => one.id === id),
			pages: () => pages,
			stop,
			askStop: stop,
			profiles: () =>
				Promise.resolve([
					{ id: anAgentProfileId("claude"), label: "Claude" },
					{
						id: anAgentProfileId("codex"),
						label: "Codex",
						problem: "コマンドが見つからない",
					},
				]),
			sessions: () =>
				Promise.resolve({
					sessions: [
						{
							profileId: anAgentProfileId("codex"),
							title: "Fix the reconciler",
							detail: "Codex · main",
							row,
							open: open.includes(row.sessionId),
						},
					],
					unread: [
						{
							profile: anAgentProfileId("claude"),
							cli: "Claude",
							reason: "a bad record",
						},
						// Its row of the new Agents says why already.
						{
							profile: anAgentProfileId("codex"),
							cli: "Codex",
							reason: "not installed",
						},
					],
				}),
			goTo: (sessionId) => open.includes(sessionId),
			start,
		}),
	};
}

const agent = (id: AgentId, status: AgentStatus, goesOn: OngoingWork = {}) =>
	agentAs({ id, name: `Agent ${id}`, status, ...goesOn });

describe("an Agent as a page", () => {
	it("lists the Workspace's Agents as its pages, by their labels", async () => {
		const { port: agents } = port([agent(anAgentId("a"), "idle")]);
		expect(agents.kind).toBe("agent");
		// One that is gone is no page any more.
		expect(await agents.pages(WS, [page("a"), page("gone")])).toEqual([
			{ page: page("a"), label: "Agent a" },
		]);
		expect(agents.nameOf?.(page("a"))).toBe("Agent a");
		expect(agents.nameOf?.(page("gone"))).toBeUndefined();
	});

	it("closes at once while stopping it interrupts nothing, and refuses with what a stop would interrupt", () => {
		const { port: agents } = port([
			agent(anAgentId("idle"), "idle"),
			agent(anAgentId("busy"), "working"),
			agent(anAgentId("asking"), "waiting"),
		]);
		expect(agents.refusal!(WS, entry("idle"), [])).toBeUndefined();
		expect(agents.refusal!(WS, entry("busy"), [])).toEqual({
			said: "a turn is in progress",
			shown: "進行中のターン",
			agent: { profile: { kind: "claude" } },
		});
		expect(agents.refusal!(WS, entry("asking"), [])).toEqual({
			said: "it is waiting for an answer",
			shown: "回答を待っている質問",
			agent: { profile: { kind: "claude" } },
		});
		// An Agent that is gone has nothing left to interrupt.
		expect(agents.refusal!(WS, entry("gone"), [])).toBeUndefined();
	});

	it("refuses for a loop or a goal that goes on, whatever the turn does", () => {
		const { port: agents } = port([
			agent(anAgentId("idle"), "idle", { loop: "CI を見る" }),
			agent(anAgentId("busy"), "working", { goal: "テストを通す" }),
		]);
		expect(agents.refusal!(WS, entry("idle"), [])).toEqual({
			said: 'its loop "CI を見る" goes on',
			shown: "繰り返し「CI を見る」",
			agent: { loop: "CI を見る", profile: { kind: "claude" } },
		});
		expect(agents.refusal!(WS, entry("busy"), [])).toEqual({
			said: 'a turn is in progress, and its goal "テストを通す" goes on',
			shown: "進行中のターン、目標「テストを通す」",
			agent: { goal: "テストを通す", profile: { kind: "claude" } },
		});
	});

	it("ends its page by stopping the Agent, and leaves one that is gone alone", async () => {
		const { port: agents, stop } = port([agent(anAgentId("busy"), "working")]);
		await agents.end!(WS, page("busy"), true);
		await agents.end!(WS, page("gone"), true);
		expect(stop.mock.calls).toEqual([["busy"]]);
	});

	it("offers a new one of each profile, each a row that needs nothing more, one that cannot start there saying so", async () => {
		const { port: agents } = port([]);
		const variants = await agents.variants!(WS);
		expect(variants).toEqual([
			{
				word: "claude",
				label: "新しいエージェント: Claude",
				english: "New Agent: Claude",
				start: {
					kind: "agent",
					agent: { profile: anAgentProfileId("claude") },
				},
			},
			{
				word: "codex",
				label: "新しいエージェント: Codex",
				english: "New Agent: Codex",
				unavailable: "コマンドが見つからない",
				start: {
					kind: "agent",
					agent: { profile: anAgentProfileId("codex") },
				},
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
		expect(before[0]?.goes?.()).toBe(false);
		expect(before).toEqual([
			{
				word: "resume:codex:0199-thread",
				label: "Fix the reconciler",
				english: "Resume Agent: Fix the reconciler",
				detail: "エージェントを再開 · Codex · main",
				session: row,
				start: {
					kind: "agent",
					agent: {
						profile: anAgentProfileId("codex"),
						resume: "0199-thread",
					},
				},
				goes: expect.any(Function) as unknown,
			},
			{
				word: "resume:claude:unread",
				label: "以前のセッション: Claude",
				english: "Earlier Sessions: Claude",
				unavailable: "a bad record",
				start: {
					kind: "agent",
					agent: { profile: anAgentProfileId("claude") },
				},
			},
		]);
		expect(before.map(variantWord)).toEqual([
			"new:agent:resume:codex:0199-thread",
			"new:agent:resume:claude:unread",
		]);
	});

	it("offers a session an open Agent is on as going to that Agent", async () => {
		const { port: agents } = port([], ["0199-thread"]);
		const [first] = (await agents.resumable?.(WS)) ?? [];
		expect(first?.label).toBe("Fix the reconciler");
		expect(first?.detail).toMatch(/^開いているエージェントに移動 · /u);
		expect(first?.goes?.()).toBe(true);
	});

	it("makes a new one from its start, the profile answered, and refuses one without", async () => {
		const { port: agents, start } = port([]);
		const { making } = agents;
		if (making?.kind !== "by-model") throw new Error("not made by the model");
		const place = { kind: "tab", focus: true } as const;
		const { make } = making;
		expect(
			await make(
				WS,
				{
					kind: "agent",
					agent: { profile: anAgentProfileId("codex"), name: "fix" },
				},
				place,
			),
		).toBe(page("a-new").id);
		expect(start.mock.calls).toEqual([
			[WS, { profile: anAgentProfileId("codex"), name: "fix" }, place],
		]);
		await expect(make(WS, { kind: "agent", agent: {} }, place)).rejects.toThrow(
			/プロファイルが必要です/,
		);
	});
});
