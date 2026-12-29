import { nextMoment } from "../../model/waiting.testKit.js";
import { entryId } from "../../model/conversation.js";
import { aClaudeRound, type ClaudeRoundSaid } from "./claudeBilling.testKit.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";
import { sessionId } from "../../model/ids.js";
import { anAgentId, anAgentProfileId } from "../../model/ids.testKit.js";
import { agentAs } from "../../model/agents.testKit.js";
import type { ClaudeRound } from "./claudeBilling.js";
import { describe, expect, it } from "vitest";
import {
	ClaudeAccounts,
	type AccountRecord,
	type SessionFiles,
} from "./claudeAccounts.js";

const HOUR = 3_600_000;

function setup(options: { accounts?: readonly string[] } = {}) {
	let now = 1_000_000;
	const records = new Map<string, AccountRecord>();
	const restarts: string[] = [];
	const notices: string[] = [];
	/** Where each session's copies are: config dir → modified. */
	const copies = new Map<string, Map<string, number>>();
	const copied: string[] = [];
	const files: SessionFiles = {
		projects: (dir, session) =>
			copies.get(session)?.has(dir) === true ? ["-work"] : [],
		modified: (dir, _project, session) => copies.get(session)?.get(dir),
		copy: (from, to, project, session) => {
			copied.push(`${session}: ${from} -> ${to} (${project})`);
			copies.get(session)?.set(to, now);
		},
	};
	const ids = options.accounts ?? ["a", "b"];
	const accounts = new ClaudeAccounts({
		accounts: () =>
			ids.map((id) => ({ id, name: `Account ${id}`, configDir: `/cfg/${id}` })),
		weeklyPercent: () => 100,
		records: {
			get: (id) => records.get(id),
			set: (id, record) => {
				if (record === undefined) records.delete(id);
				else records.set(id, record);
			},
		},
		files,
		restart: async (id, { limitLifted } = {}) => {
			restarts.push(limitLifted === true ? `${id}, its limit lifted` : id);
		},
		now: () => now,
		log: () => undefined,
		notice: (text) => notices.push(text),
		changed: () => undefined,
	});
	const agent = ({
		profile = "a",
		...over
	}: Partial<Omit<ClaudeRoundSaid, "agent">> & {
		readonly profile?: string;
	} = {}): ClaudeRound =>
		aClaudeRound({
			agent: agentAs({
				id: anAgentId("agent-1"),
				name: "Fixer",
				profileId: profile,
			}),
			status: "idle",
			machine: THIS_MACHINE,
			...over,
		});

	/** Its CLI starts, as `launchEnv` is asked. */
	const start = (
		over: Partial<Parameters<ClaudeAccounts["launchEnv"]>[0]> = {},
	) => ({
		agentId: anAgentId("agent-1"),
		name: "Fixer",
		machine: THIS_MACHINE,
		profile: anAgentProfileId("a"),
		...over,
	});
	return {
		accounts,
		agent,
		start,
		records,
		restarts,
		notices,
		copies,
		copied,
		advance: (ms: number) => {
			now += ms;
		},
		now: () => now,
	};
}

describe("ClaudeAccounts", () => {
	it("is off with fewer than two accounts", () => {
		const t = setup({ accounts: ["a"] });
		expect(t.accounts.enabled).toBe(false);
		expect(t.accounts.launchEnv(t.start(), undefined)).toBeUndefined();
		expect(t.accounts.observe(t.agent())).toBe(true);
	});

	it("leaves an Agent of an unlisted profile, or on another machine, alone", () => {
		const t = setup();
		expect(
			t.accounts.launchEnv(
				t.start({ profile: anAgentProfileId("other") }),
				undefined,
			),
		).toBeUndefined();
		expect(
			t.accounts.launchEnv(
				t.start({ machine: machineOfHost("box") }),
				undefined,
			),
		).toBeUndefined();
		expect(t.accounts.observe(t.agent({ profile: "other" }))).toBe(true);
	});

	it("starts an Agent switched to another profile on that profile's account, not on the one it was moved to before", () => {
		const t = setup({ accounts: ["a", "b", "c"] });
		// Moved off its own account a to b earlier.
		t.records.set("agent-1", { account: "b", since: t.now() });
		// Switched to profile c: the restart starts it on c.
		t.accounts.forget(anAgentId("agent-1"));
		expect(
			t.accounts.launchEnv(
				t.start({ profile: anAgentProfileId("c") }),
				undefined,
			),
		).toEqual({
			CLAUDE_CONFIG_DIR: "/cfg/c",
		});
		expect(t.records.has("agent-1")).toBe(false);
	});

	it("starts an Agent on its own account while it has room", () => {
		const t = setup();
		expect(t.accounts.launchEnv(t.start(), undefined)).toEqual({
			CLAUDE_CONFIG_DIR: "/cfg/a",
		});
		expect(t.accounts.observe(t.agent())).toBe(false);
		expect(t.restarts).toEqual([]);
	});

	it("moves an Agent stopped at the limit to the next account, copies its session, and tells it to go on", async () => {
		const t = setup();
		t.copies.set("s1", new Map([["/cfg/a", t.now() - 10]]));
		const stopped = t.agent({
			stopped: {
				kind: "limit",
				entry: entryId("t1"),
				resetsAt: t.now() + HOUR,
				over: false,
			},
		});
		expect(t.accounts.observe(stopped)).toBe(false);
		await nextMoment();
		expect(t.restarts).toEqual(["agent-1, its limit lifted"]);
		// The restart asks for its environment: the next account, the session there.
		expect(t.accounts.launchEnv(t.start(), sessionId("s1"))).toEqual({
			CLAUDE_CONFIG_DIR: "/cfg/b",
		});
		expect(t.copied).toEqual(["s1: /cfg/a -> /cfg/b (-work)"]);
		expect(t.records.get("agent-1")?.account).toBe("b");
		expect(
			t.accounts.movedTo({
				agentId: anAgentId("agent-1"),
				profile: anAgentProfileId("a"),
			}),
		).toBe("Account b");
		expect(t.notices).toHaveLength(1);
		expect(t.notices[0]).toContain("Account b");
	});

	it("moves an idle Agent when its account's reading is at the limit, but never a busy one", async () => {
		const t = setup();
		t.accounts.reading("a", [
			{
				window: "5-hour",
				durationMinutes: 300,
				usedPercent: 100,
				resetsAt: t.now() + HOUR,
			},
		]);
		expect(t.accounts.observe(t.agent({ status: "working" }))).toBe(false);
		await nextMoment();
		expect(t.restarts).toEqual([]);
		t.accounts.observe(t.agent({ status: "idle" }));
		await nextMoment();
		expect(t.restarts).toEqual(["agent-1, its limit lifted"]);
	});

	it("stays on the new account when the old one comes back", async () => {
		const t = setup();
		t.accounts.observe(
			t.agent({
				stopped: {
					kind: "limit",
					entry: entryId("t1"),
					resetsAt: t.now() + HOUR,
					over: false,
				},
			}),
		);
		await nextMoment();
		t.accounts.launchEnv(t.start(), undefined);
		t.advance(2 * HOUR);
		expect(t.accounts.isOut("a")).toBe(false);
		expect(t.accounts.launchEnv(t.start(), undefined)).toEqual({
			CLAUDE_CONFIG_DIR: "/cfg/b",
		});
	});

	it("leaves it to the API switch when every account is out", async () => {
		const t = setup();
		const full = [
			{
				window: "5-hour",
				durationMinutes: 300,
				usedPercent: 100,
				resetsAt: t.now() + HOUR,
			},
		];
		t.accounts.reading("a", full);
		t.accounts.reading("b", full);
		expect(t.accounts.allOut()).toBe(true);
		expect(
			t.accounts.observe(
				t.agent({
					stopped: {
						kind: "limit",
						entry: entryId("t1"),
						resetsAt: t.now() + HOUR,
						over: false,
					},
				}),
			),
		).toBe(true);
		await nextMoment();
		expect(t.restarts).toEqual([]);
		// Its CLI, if restarted, stays where it is.
		expect(t.accounts.launchEnv(t.start(), undefined)).toEqual({
			CLAUDE_CONFIG_DIR: "/cfg/a",
		});
	});

	describe("with every account out by its week, once an Agent reports the week lower", () => {
		const reported = () => {
			const t = setup();
			const week = (usedPercent: number, resetsAt: number) => [
				{ window: "7-day", durationMinutes: 10080, usedPercent, resetsAt },
			];
			const resetsAt = t.now() + 24 * HOUR;
			for (const id of ["a", "b"]) t.accounts.reading(id, week(100, resetsAt));
			// An Agent's report brings no account back (`reported`).
			for (const id of ["a", "b"])
				t.accounts.reported(id, week(10, resetsAt + 7 * 24 * HOUR));
			return { t, resetsAt };
		};

		it("has them out still, until the reset that was marked", () => {
			const { t, resetsAt } = reported();
			expect(t.accounts.allOut()).toBe(true);
			expect(t.accounts.firstBack()?.resetsAt).toBe(resetsAt);
		});

		it("says it was the week, as it was marked", () => {
			expect(reported().t.accounts.firstBack()?.which).toBe("weekly");
		});
	});

	it("starts a new Agent on the first account with room", () => {
		const t = setup();
		t.accounts.reading("a", [
			{
				window: "7-day",
				durationMinutes: 10080,
				usedPercent: 100,
				resetsAt: t.now() + 24 * HOUR,
			},
		]);
		expect(
			t.accounts.launchEnv(t.start({ agentId: anAgentId("new") }), undefined),
		).toEqual({
			CLAUDE_CONFIG_DIR: "/cfg/b",
		});
	});

	it("takes an account back when its reading is below the limit again", () => {
		const t = setup();
		t.accounts.reading("a", [
			{
				window: "5-hour",
				durationMinutes: 300,
				usedPercent: 100,
				resetsAt: t.now() + HOUR,
			},
		]);
		expect(t.accounts.isOut("a")).toBe(true);
		t.advance(1000);
		t.accounts.reading("a", [
			{
				window: "5-hour",
				durationMinutes: 300,
				usedPercent: 3,
				resetsAt: t.now() + 5 * HOUR,
			},
		]);
		expect(t.accounts.isOut("a")).toBe(false);
	});

	it("does not copy a session the target already has newest", () => {
		const t = setup();
		t.copies.set(
			"s1",
			new Map([
				["/cfg/a", 5],
				["/cfg/b", 9],
			]),
		);
		t.accounts.reading("a", [
			{
				window: "5-hour",
				durationMinutes: 300,
				usedPercent: 100,
				resetsAt: t.now() + HOUR,
			},
		]);
		t.accounts.launchEnv(t.start(), sessionId("s1"));
		expect(t.copied).toEqual([]);
	});

	it("does not take a stop whose reset has passed as a reason to move", async () => {
		const t = setup();
		t.accounts.observe(
			t.agent({
				stopped: {
					kind: "limit",
					entry: entryId("t1"),
					resetsAt: t.now() - HOUR,
					over: true,
				},
			}),
		);
		await nextMoment();
		expect(t.restarts).toEqual([]);
	});
});
