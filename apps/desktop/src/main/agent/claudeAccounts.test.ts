import { describe, expect, it } from "vitest";
import {
	ClaudeAccounts,
	type AccountAgent,
	type AccountRecord,
	type SessionFiles,
} from "./claudeAccounts.js";

const HOUR = 3_600_000;

function setup(options: { accounts?: readonly string[] } = {}) {
	let now = 1_000_000;
	const records = new Map<string, AccountRecord>();
	const restarts: string[] = [];
	const goOns: string[] = [];
	const notices: string[] = [];
	/** Where each session's copies are: config dir → modified. */
	const copies = new Map<string, Map<string, number>>();
	const copied: string[] = [];
	const files: SessionFiles = {
		find: (dir, session) => {
			const at = copies.get(session)?.get(dir);
			return at === undefined ? undefined : { project: "-work", modified: at };
		},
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
		restart: async (id) => {
			restarts.push(id);
		},
		goOn: async (id) => {
			goOns.push(id);
		},
		now: () => now,
		log: () => undefined,
		notice: (text) => notices.push(text),
		changed: () => undefined,
	});
	const agent = (over: Partial<AccountAgent> = {}): AccountAgent => ({
		agentId: "agent-1",
		name: "Fixer",
		status: "idle",
		machine: "local",
		profile: "a",
		limitStop: undefined,
		...over,
	});
	return {
		accounts,
		agent,
		records,
		restarts,
		goOns,
		notices,
		copies,
		copied,
		advance: (ms: number) => {
			now += ms;
		},
		now: () => now,
	};
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("ClaudeAccounts", () => {
	it("is off with fewer than two accounts", () => {
		const t = setup({ accounts: ["a"] });
		expect(t.accounts.enabled).toBe(false);
		expect(t.accounts.launchEnv(t.agent(), undefined)).toBeUndefined();
		expect(t.accounts.observe(t.agent())).toBe(true);
	});

	it("leaves an Agent of an unlisted profile, or on another machine, alone", () => {
		const t = setup();
		expect(
			t.accounts.launchEnv(t.agent({ profile: "other" }), undefined),
		).toBeUndefined();
		expect(
			t.accounts.launchEnv(t.agent({ machine: "box" }), undefined),
		).toBeUndefined();
		expect(t.accounts.observe(t.agent({ profile: "other" }))).toBe(true);
	});

	it("starts an Agent switched to another profile on that profile's account, not on the one it was moved to before (statiolake/project-items#331)", () => {
		const t = setup({ accounts: ["a", "b", "c"] });
		// Moved off its own account a to b earlier.
		t.records.set("agent-1", { account: "b", since: t.now() });
		// Switched to profile c: the restart starts it on c.
		t.accounts.forget("agent-1");
		expect(t.accounts.launchEnv(t.agent({ profile: "c" }), undefined)).toEqual({
			CLAUDE_CONFIG_DIR: "/cfg/c",
		});
		expect(t.records.has("agent-1")).toBe(false);
	});

	it("starts an Agent on its own account while it has room", () => {
		const t = setup();
		expect(t.accounts.launchEnv(t.agent(), undefined)).toEqual({
			CLAUDE_CONFIG_DIR: "/cfg/a",
		});
		expect(t.accounts.observe(t.agent())).toBe(false);
		expect(t.restarts).toEqual([]);
	});

	it("moves an Agent stopped at the limit to the next account, copies its session, and tells it to go on", async () => {
		const t = setup();
		t.copies.set("s1", new Map([["/cfg/a", t.now() - 10]]));
		const stopped = t.agent({ limitStop: { resetsAt: t.now() + HOUR } });
		expect(t.accounts.observe(stopped)).toBe(false);
		await settle();
		expect(t.restarts).toEqual(["agent-1"]);
		expect(t.goOns).toEqual(["agent-1"]);
		// The restart asks for its environment: the next account, the session there.
		expect(t.accounts.launchEnv(stopped, "s1")).toEqual({
			CLAUDE_CONFIG_DIR: "/cfg/b",
		});
		expect(t.copied).toEqual(["s1: /cfg/a -> /cfg/b (-work)"]);
		expect(t.records.get("agent-1")?.account).toBe("b");
		expect(t.accounts.movedTo("agent-1", "a")).toBe("Account b");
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
		await settle();
		expect(t.restarts).toEqual([]);
		t.accounts.observe(t.agent({ status: "idle" }));
		await settle();
		expect(t.restarts).toEqual(["agent-1"]);
		expect(t.goOns).toEqual([]);
	});

	it("stays on the new account when the old one comes back", async () => {
		const t = setup();
		t.accounts.observe(t.agent({ limitStop: { resetsAt: t.now() + HOUR } }));
		await settle();
		t.accounts.launchEnv(t.agent(), undefined);
		t.advance(2 * HOUR);
		expect(t.accounts.isOut("a")).toBe(false);
		expect(t.accounts.launchEnv(t.agent(), undefined)).toEqual({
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
			t.accounts.observe(t.agent({ limitStop: { resetsAt: t.now() + HOUR } })),
		).toBe(true);
		await settle();
		expect(t.restarts).toEqual([]);
		// Its CLI, if restarted, stays where it is.
		expect(t.accounts.launchEnv(t.agent(), undefined)).toEqual({
			CLAUDE_CONFIG_DIR: "/cfg/a",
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
			t.accounts.launchEnv(t.agent({ agentId: "new" }), undefined),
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
		t.accounts.launchEnv(t.agent(), "s1");
		expect(t.copied).toEqual([]);
	});

	it("does not take a stop whose reset has passed as a reason to move", async () => {
		const t = setup();
		t.accounts.observe(t.agent({ limitStop: { resetsAt: t.now() - HOUR } }));
		await settle();
		expect(t.restarts).toEqual([]);
	});
});
