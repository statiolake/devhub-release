import { describe, expect, it } from "vitest";
import { KeyProbe, keyReadable } from "./apiKeySource.js";
import {
	FileSecretStore,
	KeychainSecretStore,
} from "../secrets/secretStore.js";
import type { AgentStatus } from "../../model/domain.js";
import {
	API_BILLING_RECORDS,
	ClaudeBilling,
	RECOVERY_MARGIN_MS,
	apiBillingOf,
	apiKeySource,
	profileKeyVariable,
	billingChoice,
	type ApiBillingRecord,
	type ApiPeriod,
	type ApiKeySource,
	type BillingFacts,
	windowsAtSwitch,
	windowsBelowSwitch,
} from "./claudeBilling.js";

const SOURCE: ApiKeySource = { kind: "env", name: "DEVHUB_TEST_API_KEY" };

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function harness(
	options: {
		enabled?: boolean;
		back?: boolean;
		extra?: boolean;
		credit?: boolean;
		before?: boolean;
		fiveHour?: "ask" | "auto" | "never";
		key?: boolean;
		periods?: readonly ApiPeriod[];
	} = {},
) {
	const records = new Map<string, ApiBillingRecord>();
	// The session each Agent runs, as its conversation says; absent: not yet known.
	const sessions = new Map<string, string>([["a1", "s1"]]);
	const events: string[] = [];
	const lines: string[] = [];
	const notices: string[] = [];
	let now = 1_000_000;
	const settings = {
		enabled: options.enabled ?? true,
		back: options.back ?? false,
		extra: options.extra ?? false,
		credit: options.credit ?? true,
		limitWhy: "reached" as "limit-zero" | "unknown" | "reached" | "credit",
		creditReports: 0,
		before: options.before ?? true,
		fiveHour: options.fiveHour ?? ("auto" as "ask" | "auto" | "never"),
		key: options.key ?? true,
	};
	let refusedProbes = 0;
	const billing = new ClaudeBilling({
		...(options.periods === undefined
			? {}
			: { periods: { load: () => options.periods!, save: () => undefined } }),
		settings: () => ({
			enabled: settings.enabled,
			source: SOURCE,
			apiBeforeExtraUsage: settings.before,
			fiveHour: settings.fiveHour,
			keyHint: "pbpaste | devhub --tell secrets set anthropic-api-key",
		}),
		keyReadable: () => settings.key,
		keyRefused: () => {
			refusedProbes += 1;
		},
		records: {
			get: (id) => records.get(id),
			set: (id, record) => {
				if (record === undefined) records.delete(id);
				else records.set(id, record);
			},
		},
		// The restart starts the backend `onApi` says at that moment.
		restart: async (id) => {
			events.push(`restart ${id} on ${records.has(id) ? "sdk" : "cli"}`);
		},
		goOn: async (id) => {
			events.push(`go on ${id}`);
		},
		subscriptionBack: () => settings.back,
		extraUsageRemains: () => settings.extra,
		apiAllowance: () =>
			settings.credit
				? { allowed: true as const }
				: {
						allowed: false as const,
						why: settings.limitWhy,
						blocked: `blocked (${settings.limitWhy})`,
					},
		// What main does (`ApiSpend.creditExhausted`): the allowance says no.
		creditExhausted: () => {
			settings.creditReports += 1;
			settings.credit = false;
			settings.limitWhy = "credit";
		},
		now: () => now,
		log: (line) => lines.push(line),
		notice: (text) => notices.push(text),
		changed: () => undefined,
	});
	const agent = (
		status: AgentStatus,
		limitStop?: { resetsAt: number | undefined },
		machine = "local",
		agentId = "a1",
		creditStop = false,
	) => ({
		agentId,
		name: agentId,
		status,
		machine,
		session: sessions.get(agentId),
		limitStop,
		creditStop,
	});
	return {
		billing,
		records,
		sessions,
		events,
		lines,
		notices,
		settings,
		agent,
		advance: (ms: number) => {
			now += ms;
		},
		now: () => now,
		refusedProbes: () => refusedProbes,
	};
}

describe("the order: subscription, API below the limit, extra usage, API below the limit", () => {
	const facts = (over: Partial<BillingFacts>): BillingFacts => ({
		windowFull: true,
		keyed: true,
		apiBeforeExtraUsage: true,
		apiAllowed: true,
		extraUsageRemains: true,
		...over,
	});
	it("uses the subscription while its window has room, whatever else there is", () => {
		expect(billingChoice(facts({ windowFull: false }))).toBe("subscription");
	});
	it("uses the API key before extra usage while the month's spend is below the limit", () => {
		expect(billingChoice(facts({}))).toBe("api");
	});
	it("uses extra usage once the monthly limit does not allow the API", () => {
		expect(billingChoice(facts({ apiAllowed: false }))).toBe("extra-usage");
	});
	it("uses extra usage first when told to", () => {
		expect(billingChoice(facts({ apiBeforeExtraUsage: false }))).toBe(
			"extra-usage",
		);
	});
	it("goes back to the API key once extra usage is gone too, below the limit only", () => {
		expect(billingChoice(facts({ extraUsageRemains: false }))).toBe("api");
		expect(
			billingChoice(facts({ apiAllowed: false, extraUsageRemains: false })),
		).toBe("subscription");
	});
	it("has nothing but the subscription without a key", () => {
		expect(
			billingChoice(facts({ keyed: false, extraUsageRemains: false })),
		).toBe("subscription");
		expect(billingChoice(facts({ keyed: false }))).toBe("extra-usage");
	});
});

describe("Claude's two backends", () => {
	it("moves an Agent stopped at the limit onto the SDK backend, on its session, and tells it to go on", async () => {
		const h = harness();
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await settle();
		expect(h.events).toEqual(["restart a1 on sdk", "go on a1"]);
		expect(h.billing.onApi("a1")).toBe(true);
		expect(h.billing.billedAt("local", "s1", h.now() + 1)).toBe(true);
		expect(h.notices).toHaveLength(1);
		expect(h.lines.join("\n")).toMatch(/switched to the API backend/u);
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await settle();
		expect(h.events.filter((one) => one.startsWith("restart"))).toHaveLength(1);
	});

	it("moves an idle Agent when the window reads full, before its next turn, without a message", async () => {
		const h = harness({ extra: true });
		h.billing.noteExhausted(h.now() + 60_000);
		h.billing.observe(h.agent("working"));
		await settle();
		expect(h.events).toEqual([]);
		h.billing.observe(h.agent("idle"));
		await settle();
		expect(h.events).toEqual(["restart a1 on sdk"]);
	});

	it("counts the API usable only with a key and the monthly limit allowing it", () => {
		expect(harness().billing.apiUsable()).toBe(true);
		// A key but the monthly limit not allowing it (0, reached, no credit).
		expect(harness({ credit: false }).billing.apiUsable()).toBe(false);
		expect(harness({ key: false }).billing.apiUsable()).toBe(false);
		expect(harness({ enabled: false }).billing.apiUsable()).toBe(false);
	});

	it("leaves an idle Agent on extra usage once the monthly limit is reached, and a stop does not move it", async () => {
		const h = harness({ extra: true, credit: false });
		h.billing.noteExhausted(h.now() + 60_000);
		h.billing.observe(h.agent("idle"));
		await settle();
		expect(h.events).toEqual([]);
		expect(h.billing.choice()).toBe("extra-usage");
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await settle();
		expect(h.events).toEqual([]);
		expect(h.notices).toHaveLength(1);
	});

	it("does not move an Agent for a stop whose reset has passed", async () => {
		const h = harness();
		h.billing.observe(
			h.agent("idle", { resetsAt: h.now() - RECOVERY_MARGIN_MS - 1 }),
		);
		await settle();
		expect(h.events).toEqual([]);
	});

	it("never moves an Agent on an SSH host", async () => {
		const h = harness();
		h.billing.observe(
			h.agent("idle", { resetsAt: h.now() + 60_000 }, "ssh:box"),
		);
		await settle();
		expect(h.events).toEqual([]);
	});

	it("does nothing with the API backend off", async () => {
		const h = harness({ enabled: false });
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await settle();
		expect(h.events).toEqual([]);
		expect(h.billing.exhausted()).toBe(false);
	});

	it("goes back to the CLI after the reset, only while idle, on the same session", async () => {
		const h = harness();
		const resetsAt = h.now() + 60_000;
		h.billing.observe(h.agent("idle", { resetsAt }));
		await settle();
		h.events.length = 0;
		h.billing.observe(h.agent("idle"));
		await settle();
		expect(h.events).toEqual([]);
		h.advance(60_000 + RECOVERY_MARGIN_MS);
		h.billing.observe(h.agent("working"));
		await settle();
		expect(h.events).toEqual([]);
		h.billing.observe(h.agent("idle"));
		await settle();
		// A restart: the conversation's own `restart()`, `--resume <its session>`.
		expect(h.events).toEqual(["restart a1 on cli"]);
		expect(h.billing.onApi("a1")).toBe(false);
		expect(h.billing.billedAt("local", "s1", h.now() - 1)).toBe(true);
		expect(h.billing.billedAt("local", "s1", h.now() + 1)).toBe(false);
	});

	it("goes back when the usage reader reads the subscription below its limit", async () => {
		const h = harness();
		h.billing.observe(h.agent("idle", { resetsAt: undefined }));
		await settle();
		h.events.length = 0;
		h.settings.back = true;
		h.billing.observe(h.agent("idle"));
		await settle();
		expect(h.events).toEqual(["restart a1 on cli"]);
	});

	it("keeps an Agent a stop put on the API there until that stop's reset, between turns too, though the reader reads the account's windows below", async () => {
		// A per-model week (7-day Opus) stops the turn; the account's own
		// windows, all the reader weighs, read below. Taken back while idle,
		// the next turn would stop again and be switched again: on the API
		// only while a turn runs.
		const h = harness();
		const resetsAt = h.now() + 3_600_000;
		h.billing.observe(h.agent("idle", { resetsAt }));
		await settle();
		expect(h.events).toEqual(["restart a1 on sdk", "go on a1"]);
		h.events.length = 0;
		h.settings.back = true;
		for (const status of ["working", "idle", "working", "idle"] as const) {
			h.advance(60_000);
			h.billing.observe(h.agent(status));
			await settle();
			expect(h.billing.onApi("a1")).toBe(true);
		}
		expect(h.events).toEqual([]);
		h.advance(resetsAt - h.now() + RECOVERY_MARGIN_MS);
		h.billing.observe(h.agent("idle"));
		await settle();
		expect(h.events).toEqual(["restart a1 on cli"]);
		expect(h.billing.onApi("a1")).toBe(false);
	});

	it("keeps a stop's record across a restart of DevHub", async () => {
		const h = harness();
		const resetsAt = h.now() + 3_600_000;
		h.billing.observe(h.agent("idle", { resetsAt }));
		await settle();
		const kept = JSON.parse(JSON.stringify(h.records.get("a1"))) as unknown;
		expect(API_BILLING_RECORDS.decode(kept, "a1")).toEqual({
			since: h.now(),
			until: resetsAt,
			stop: true,
		});
		// One written before the field: a window's, as before.
		expect(
			API_BILLING_RECORDS.decode({ since: 1, until: undefined }, "a1"),
		).toEqual({ since: 1, until: undefined });
		expect(() =>
			API_BILLING_RECORDS.decode({ since: 1, stop: "yes" }, "a1"),
		).toThrow();
	});

	it("still goes back by the reader after a window's switch", async () => {
		const h = harness({ extra: true });
		h.billing.noteExhausted(h.now() + 3_600_000);
		h.billing.observe(h.agent("idle"));
		await settle();
		expect(h.billing.onApi("a1")).toBe(true);
		h.events.length = 0;
		h.settings.back = true;
		h.billing.observe(h.agent("idle"));
		await settle();
		expect(h.events).toEqual(["restart a1 on cli"]);
	});

	it("goes back when the API backend is turned off", async () => {
		const h = harness();
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await settle();
		h.events.length = 0;
		h.settings.enabled = false;
		h.billing.observe(h.agent("idle"));
		await settle();
		expect(h.events).toEqual(["restart a1 on cli"]);
	});

	it("starts new sessions on the SDK while the window is full", () => {
		const h = harness();
		expect(h.billing.exhausted()).toBe(false);
		h.billing.noteExhausted(h.now() + 60_000);
		expect(h.billing.exhausted()).toBe(true);
		h.billing.startedOnApi("a2");
		expect(h.billing.onApi("a2")).toBe(true);
		h.advance(60_000 + RECOVERY_MARGIN_MS);
		expect(h.billing.exhausted()).toBe(false);
	});

	it("bills the session a new Agent on API is first seen running, from the period's start", () => {
		const h = harness();
		h.billing.noteExhausted(h.now() + 60_000);
		const started = h.now();
		h.billing.startedOnApi("a2");
		h.advance(5_000);
		expect(h.billing.billedAt("local", "s2", started + 1)).toBe(false);
		h.sessions.set("a2", "s2");
		h.billing.observe(h.agent("working", undefined, "local", "a2"));
		expect(h.billing.billedAt("local", "s2", started + 1)).toBe(true);
		expect(h.billing.billedAt("local", "s2", started - 1)).toBe(false);
		// Another session, or the same id on another machine, in the window: not billed.
		expect(h.billing.billedAt("local", "s1", started + 1)).toBe(false);
		expect(h.billing.billedAt("ssh:box", "s2", started + 1)).toBe(false);
	});

	it("keeps billing a closed Agent's session for the time it was on API", async () => {
		const h = harness();
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await settle();
		h.advance(1_000);
		const during = h.now();
		h.billing.follow(new Set());
		h.advance(10_000);
		expect(h.billing.billedAt("local", "s1", during)).toBe(true);
		// Gone, its session bills nothing after: resumed elsewhere, say.
		expect(h.billing.billedAt("local", "s1", h.now())).toBe(false);
	});

	it("bills a new session from when it is seen, the old one up to then", async () => {
		const h = harness();
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await settle();
		h.advance(1_000);
		const before = h.now();
		h.advance(1_000);
		h.sessions.set("a1", "s1-cleared");
		h.billing.observe(h.agent("working"));
		h.advance(1_000);
		expect(h.billing.billedAt("local", "s1", before)).toBe(true);
		expect(h.billing.billedAt("local", "s1", h.now())).toBe(false);
		expect(h.billing.billedAt("local", "s1-cleared", h.now())).toBe(true);
		expect(h.billing.billedAt("local", "s1-cleared", before)).toBe(false);
	});

	it("bills nothing for a period kept without a session", () => {
		const h = harness({
			periods: [{ agentId: "a9", from: 0, to: 2_000_000 }],
		});
		expect(h.billing.billedAt("local", "s1", 1_000)).toBe(false);
	});

	it("names the secret store first, located by the platform's store", () => {
		expect(
			apiKeySource(
				{ api_key_secret: "anthropic-api-key", api_key_env: "X" },
				new KeychainSecretStore(async () => ({ code: 0, stdout: "" })),
			),
		).toEqual({ kind: "keychain", service: "devhub.anthropic-api-key" });
		expect(
			apiKeySource(
				{ api_key_secret: "anthropic-api-key", api_key_env: undefined },
				new FileSecretStore("/state/secrets"),
			),
		).toEqual({ kind: "file", path: "/state/secrets/anthropic-api-key" });
		expect(
			apiKeySource(
				{ api_key_secret: undefined, api_key_env: "DEVHUB_KEY" },
				new FileSecretStore("/state/secrets"),
			),
		).toEqual({ kind: "env", name: "DEVHUB_KEY" });
	});
});

describe("the weekly switch point (api_switch_weekly_percent)", () => {
	const now = 1_000;
	const fiveHour = (usedPercent: number) => ({
		window: "5-hour",
		durationMinutes: 300,
		usedPercent,
		resetsAt: 5_000,
		seenAt: 2_000,
	});
	const week = (usedPercent: number) => ({
		window: "7-day",
		durationMinutes: 7 * 24 * 60,
		usedPercent,
		resetsAt: 9_000,
		seenAt: 2_000,
	});
	it("switches at the weekly percentage, the 5-hour window only when exhausted", () => {
		const at = (resetsAt: number, which: "weekly" | "five-hour") => ({
			resetsAt,
			which,
		});
		expect(windowsAtSwitch([fiveHour(90), week(85)], 80, now)).toEqual([
			at(9_000, "weekly"),
		]);
		expect(windowsAtSwitch([fiveHour(99), week(79)], 80, now)).toEqual([]);
		expect(windowsAtSwitch([fiveHour(100), week(10)], 80, now)).toEqual([
			at(5_000, "five-hour"),
		]);
		// 100, the default: only an exhausted week.
		expect(windowsAtSwitch([week(99)], 100, now)).toEqual([]);
		expect(windowsAtSwitch([week(100)], 100, now)).toEqual([
			at(9_000, "weekly"),
		]);
	});
	it("goes by the week alone on a plan without a five-hour limit (Ultra), and never by a per-model week", () => {
		const opus = (usedPercent: number) => ({
			...week(usedPercent),
			window: "7-day Opus",
			resetsAt: 8_000,
		});
		expect(windowsAtSwitch([week(85)], 80, now)).toEqual([
			{ resetsAt: 9_000, which: "weekly" },
		]);
		expect(windowsAtSwitch([week(10), opus(100)], 80, now)).toEqual([]);
		// Back once the week is: a full per-model week does not hold it.
		expect(windowsBelowSwitch([week(79), opus(100)], 80, 1_500)).toBe(true);
		expect(windowsBelowSwitch([week(85), opus(10)], 80, 1_500)).toBe(false);
		// Per-model weeks alone say nothing about the account.
		expect(windowsBelowSwitch([opus(10)], 80, 1_500)).toBe(false);
	});
	it("is back once the week reads below the switch point again", () => {
		expect(windowsBelowSwitch([fiveHour(40), week(85)], 80, 1_500)).toBe(false);
		expect(windowsBelowSwitch([fiveHour(40), week(79)], 80, 1_500)).toBe(true);
		// A reading from before the switch says nothing.
		expect(windowsBelowSwitch([fiveHour(40), week(79)], 80, 2_500)).toBe(false);
	});
	it("moves an idle Agent once the week is read at the switch point, and back only while idle", async () => {
		const h = harness();
		for (const { resetsAt, which } of windowsAtSwitch([week(85)], 80, 0))
			h.billing.noteExhausted(resetsAt + h.now(), which);
		h.billing.observe(h.agent("idle"));
		await settle();
		expect(h.events).toEqual(["restart a1 on sdk"]);
		h.settings.back = true; // the week read below 80 again
		h.billing.observe(h.agent("working"));
		await settle();
		expect(h.events).toEqual(["restart a1 on sdk"]);
		h.billing.observe(h.agent("idle"));
		await settle();
		expect(h.events).toEqual(["restart a1 on sdk", "restart a1 on cli"]);
	});
	it("does nothing with the API switch off: the subscription stops or spends extra usage as before", async () => {
		const h = harness({ enabled: false });
		h.billing.noteExhausted(h.now() + 60_000);
		h.billing.observe(h.agent("idle"));
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await settle();
		expect(h.events).toEqual([]);
		expect(h.billing.exhausted()).toBe(false);
	});
});

describe("the 5-hour limit asks (api_switch_five_hour)", () => {
	it("asks on a 5-hour stop, once for every Agent stopped at it, and switches nothing yet", async () => {
		const h = harness({ fiveHour: "ask" });
		const resetsAt = h.now() + 60_000;
		h.billing.observe(h.agent("idle", { resetsAt }, "local", "a1"));
		h.billing.observe(h.agent("idle", { resetsAt }, "local", "a2"));
		await settle();
		expect(h.events).toEqual([]);
		expect(h.notices).toHaveLength(1);
		expect(h.billing.askOf("a1")).toEqual({ resetsAt, agents: ["a1", "a2"] });
		expect(h.billing.askOf("a2")).toEqual(h.billing.askOf("a1"));
		// An idle Agent that did not stop is not moved by the full 5-hour window.
		h.billing.observe(h.agent("idle", undefined, "local", "a3"));
		await settle();
		expect(h.events).toEqual([]);
		expect(h.billing.exhausted()).toBe(false);
	});

	it("「API で続ける」 switches every Agent stopped at that limit and tells each to go on", async () => {
		const h = harness({ fiveHour: "ask" });
		const resetsAt = h.now() + 60_000;
		h.billing.observe(h.agent("idle", { resetsAt }, "local", "a1"));
		h.billing.observe(h.agent("idle", { resetsAt }, "local", "a2"));
		h.billing.answer("a2", "api");
		await settle();
		expect(h.events.sort()).toEqual(
			["go on a1", "go on a2", "restart a1 on sdk", "restart a2 on sdk"].sort(),
		);
		expect(h.billing.askOf("a1")).toBeUndefined();
	});

	it("「待つ」 leaves them for the reset, and the same limit is not asked again", async () => {
		const h = harness({ fiveHour: "ask" });
		const resetsAt = h.now() + 60_000;
		h.billing.observe(h.agent("idle", { resetsAt }));
		h.billing.answer("a1", "wait");
		h.billing.observe(h.agent("idle", { resetsAt }));
		await settle();
		expect(h.events).toEqual([]);
		expect(h.billing.askOf("a1")).toBeUndefined();
	});

	it("goes away by itself at the reset, with no switch: the subscription's resume goes on", async () => {
		const h = harness({ fiveHour: "ask" });
		const resetsAt = h.now() + 60_000;
		h.billing.observe(h.agent("idle", { resetsAt }));
		expect(h.billing.askOf("a1")).toBeDefined();
		h.advance(60_000);
		h.billing.observe(h.agent("working"));
		await settle();
		expect(h.billing.askOf("a1")).toBeUndefined();
		expect(h.events).toEqual([]);
	});

	it("leaves the question once the Agent is no longer stopped", async () => {
		const h = harness({ fiveHour: "ask" });
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		h.billing.observe(h.agent("working"));
		expect(h.billing.askOf("a1")).toBeUndefined();
	});

	it("switches at once with auto, never with never", async () => {
		const auto = harness({ fiveHour: "auto" });
		auto.billing.observe(auto.agent("idle", { resetsAt: auto.now() + 60_000 }));
		await settle();
		expect(auto.events).toEqual(["restart a1 on sdk", "go on a1"]);
		expect(auto.billing.askOf("a1")).toBeUndefined();
		const never = harness({ fiveHour: "never" });
		never.billing.observe(
			never.agent("idle", { resetsAt: never.now() + 60_000 }),
		);
		await settle();
		expect(never.events).toEqual([]);
		expect(never.billing.askOf("a1")).toBeUndefined();
		expect(never.notices).toEqual([]);
	});

	it("does not ask when the weekly window is what is out: that switches by itself", async () => {
		const h = harness({ fiveHour: "ask" });
		h.billing.noteExhausted(h.now() + 600_000, "weekly");
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 600_000 }));
		await settle();
		expect(h.events).toEqual(["restart a1 on sdk", "go on a1"]);
		expect(h.billing.askOf("a1")).toBeUndefined();
	});
});

describe("the hard monthly limit (api_monthly_limit_usd)", () => {
	for (const why of ["limit-zero", "unknown", "reached"] as const)
		it(`never uses the API (${why}): no switch, no ask, new sessions on the CLI`, async () => {
			const h = harness({ credit: false });
			h.settings.limitWhy = why;
			h.billing.noteExhausted(h.now() + 60_000);
			expect(h.billing.choice()).toBe("subscription");
			expect(h.billing.exhausted()).toBe(false);
			h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
			h.settings.fiveHour = "ask";
			h.billing.observe(
				h.agent("idle", { resetsAt: h.now() + 60_000 }, "local", "a2"),
			);
			await settle();
			expect(h.events).toEqual([]);
			expect(h.billing.askOf("a2")).toBeUndefined();
			expect(h.notices).toHaveLength(1);
			expect(h.notices[0]).toContain(`blocked (${why})`);
		});

	it("switches below the limit", async () => {
		const h = harness();
		h.billing.noteExhausted(h.now() + 60_000);
		expect(h.billing.choice()).toBe("api");
		h.billing.observe(h.agent("idle"));
		await settle();
		expect(h.events).toEqual(["restart a1 on sdk"]);
	});

	it("on a credit refusal, blocks the API, moves Agents on it back when idle, with one notice", async () => {
		const h = harness();
		h.billing.noteExhausted(h.now() + 60_000);
		h.billing.observe(h.agent("idle"));
		h.billing.observe(h.agent("idle", undefined, "local", "a2"));
		await settle();
		expect(h.billing.onApi("a1")).toBe(true);
		expect(h.billing.apiUsable()).toBe(true);
		h.notices.length = 0;
		// a1's turn on the API was refused: credit balance too low.
		h.billing.observe(h.agent("working", undefined, "local", "a1", true));
		await settle();
		expect(h.settings.creditReports).toBe(1);
		expect(h.billing.apiUsable()).toBe(false);
		expect(h.billing.onApi("a1")).toBe(true);
		h.billing.observe(h.agent("idle", undefined, "local", "a1", true));
		h.billing.observe(h.agent("idle", undefined, "local", "a2"));
		await settle();
		expect(h.billing.onApi("a1")).toBe(false);
		expect(h.billing.onApi("a2")).toBe(false);
		expect(h.notices).toHaveLength(1);
		expect(h.billing.launchesOnApi("a3")).toBe(false);
		// The re-check clears it: the API is usable again.
		h.settings.credit = true;
		expect(h.billing.apiUsable()).toBe(true);
	});

	it("at the limit, moves Agents on API back when idle, with one notice", async () => {
		const h = harness();
		h.billing.noteExhausted(h.now() + 60_000);
		h.billing.observe(h.agent("idle"));
		h.billing.observe(h.agent("idle", undefined, "local", "a2"));
		await settle();
		expect(h.billing.onApi("a1")).toBe(true);
		h.notices.length = 0;
		h.settings.credit = false;
		h.billing.observe(h.agent("working"));
		await settle();
		expect(h.billing.onApi("a1")).toBe(true);
		h.billing.observe(h.agent("idle"));
		h.billing.observe(h.agent("idle", undefined, "local", "a2"));
		await settle();
		expect(h.billing.onApi("a1")).toBe(false);
		expect(h.billing.onApi("a2")).toBe(false);
		expect(h.events.slice(-2)).toEqual([
			"restart a1 on cli",
			"restart a2 on cli",
		]);
		expect(h.notices).toHaveLength(1);
		expect(h.billing.launchesOnApi("a1")).toBe(false);
	});
});

describe("no API key registered: the SDK backend is never chosen", () => {
	const WEEK = { resetsAt: 0 };
	it("stays on the subscription at the weekly switch point, with one notice", async () => {
		const h = harness({ key: false });
		h.billing.noteExhausted(h.now() + 3_600_000, "weekly");
		WEEK.resetsAt = h.now() + 3_600_000;
		h.billing.observe(h.agent("idle"));
		h.billing.observe(h.agent("idle", undefined, "local", "a2"));
		h.billing.observe(
			h.agent("idle", { resetsAt: WEEK.resetsAt }, "local", "a3"),
		);
		await settle();
		expect(h.events).toEqual([]);
		expect(h.records.size).toBe(0);
		expect(h.billing.choice()).toBe("subscription");
		expect(h.billing.exhausted()).toBe(false);
		expect(h.notices).toHaveLength(1);
		expect(h.notices[0]).toContain(
			"Claude の API キーが登録されていない（$DEVHUB_TEST_API_KEY）ため、Claude エージェントはサブスクリプションのままです: リセットを待つか、Extra usage がオンならそれで続行します。 追加するには: pbpaste | devhub --tell secrets set anthropic-api-key",
		);
		expect(h.notices[0]).toContain(
			"pbpaste | devhub --tell secrets set anthropic-api-key",
		);
	});
	it("does not switch at a 5-hour stop with auto, and says so once", async () => {
		const h = harness({ key: false, fiveHour: "auto" });
		for (let round = 0; round < 3; round += 1) {
			h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
			h.billing.observe(
				h.agent("idle", { resetsAt: h.now() + 60_000 }, "local", "a2"),
			);
		}
		await settle();
		expect(h.events).toEqual([]);
		expect(h.billing.onApi("a1")).toBe(false);
		expect(h.notices).toHaveLength(1);
	});
	it("starts new sessions on the CLI", () => {
		const h = harness({ key: false });
		h.billing.noteExhausted(h.now() + 3_600_000);
		expect(h.billing.exhausted()).toBe(false);
	});
	it("asks without 「API で続ける」 in ask mode, with how to add a key", async () => {
		const h = harness({ key: false, fiveHour: "ask" });
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await settle();
		const ask = h.billing.askOf("a1");
		expect(ask?.noKey).toEqual({
			hint: "pbpaste | devhub --tell secrets set anthropic-api-key",
		});
		expect(() => h.billing.answer("a1", "api")).toThrow(/no Claude API key/);
		expect(h.events).toEqual([]);
		expect(h.notices).toHaveLength(1);
		expect(h.notices[0]).toContain(
			"Claude の API キーが登録されていない（$DEVHUB_TEST_API_KEY）ため、Claude エージェントはサブスクリプションのままです: リセットを待つか、Extra usage がオンならそれで続行します。 追加するには: pbpaste | devhub --tell secrets set anthropic-api-key",
		);
	});
	it("offers 「API で続ける」 again once a key is registered", () => {
		const h = harness({ key: false, fiveHour: "ask" });
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		h.settings.key = true;
		expect(h.billing.askOf("a1")?.noKey).toBeUndefined();
	});
	it("starts an Agent recorded on API on the CLI at a restart, with one notice", () => {
		const h = harness({ key: false });
		h.records.set("a1", { since: h.now(), until: undefined });
		h.records.set("a2", { since: h.now(), until: undefined });
		expect(h.billing.launchesOnApi("a1")).toBe(false);
		expect(h.billing.launchesOnApi("a2")).toBe(false);
		expect(h.records.size).toBe(0);
		expect(h.notices).toHaveLength(1);
	});
	it("takes the bridge's fallback to the CLI as off the API, with the same one notice", () => {
		const h = harness();
		h.records.set("a1", { since: h.now(), until: undefined });
		h.settings.key = false;
		h.billing.keyRefused("a1");
		expect(h.billing.onApi("a1")).toBe(false);
		expect(h.refusedProbes()).toBe(1);
		expect(h.notices).toHaveLength(1);
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		expect(h.notices).toHaveLength(1);
	});
	it("works as before with a key", async () => {
		const h = harness({ key: true });
		expect(h.billing.launchesOnApi("a1")).toBe(false);
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await settle();
		expect(h.events).toEqual(["restart a1 on sdk", "go on a1"]);
		expect(h.billing.launchesOnApi("a1")).toBe(true);
		expect(h.notices.join(" ")).not.toContain("No Claude API key");
	});
	it("never puts the key in a notice or a log line", async () => {
		const h = harness({ key: false });
		h.billing.noteExhausted(h.now() + 3_600_000);
		h.billing.observe(h.agent("idle"));
		h.billing.keyRefused("a1");
		await settle();
		for (const text of [...h.notices, ...h.lines])
			expect(text).not.toMatch(/sk-ant/);
	});
});

/** An `lstat` of a file of this login's own, 10 bytes, of `mode`. */
function fileStat(mode: number) {
	return {
		mode,
		size: 10,
		uid: process.getuid?.() ?? 0,
		isFile: () => true,
		isSymbolicLink: () => false,
	};
}

describe("whether the key can be read (KeyProbe)", () => {
	const ports = (has: boolean) => ({
		keychainHas: () => has,
		fileStat: (path: string) =>
			path === "/ok"
				? fileStat(0o100600)
				: path === "/open"
					? fileStat(0o100644)
					: path === "/link"
						? { ...fileStat(0o100600), isSymbolicLink: () => true }
						: path === "/theirs"
							? { ...fileStat(0o100600), uid: (process.getuid?.() ?? 0) + 1 }
							: undefined,
		environment: { SET: "x", BLANK: " " },
	});
	it("asks the Keychain, the 0600 file or the variable, and takes a denial as no", () => {
		expect(
			keyReadable({ kind: "keychain", service: "devhub.k" }, ports(true)),
		).toBe(true);
		expect(
			keyReadable({ kind: "keychain", service: "devhub.k" }, ports(false)),
		).toBe(false);
		expect(keyReadable({ kind: "file", path: "/ok" }, ports(true))).toBe(true);
		expect(keyReadable({ kind: "file", path: "/open" }, ports(true))).toBe(
			false,
		);
		expect(keyReadable({ kind: "file", path: "/none" }, ports(true))).toBe(
			false,
		);
		// By the rule the reader and the bridge read it by: no symlink, and
		// no other login's file.
		for (const path of ["/link", "/theirs"])
			expect(keyReadable({ kind: "file", path }, ports(true))).toBe(false);
		expect(keyReadable({ kind: "env", name: "SET" }, ports(true))).toBe(true);
		expect(keyReadable({ kind: "env", name: "BLANK" }, ports(true))).toBe(
			false,
		);
		expect(
			keyReadable(
				{ kind: "keychain", service: "k" },
				{
					...ports(true),
					keychainHas: () => {
						throw new Error("User canceled the operation.");
					},
				},
			),
		).toBe(false);
	});
	it("asks at most once in its time, until told to forget", () => {
		let asked = 0;
		let now = 0;
		const probe = new KeyProbe(
			{ ...ports(true), keychainHas: () => (asked += 1) > 0 },
			() => now,
		);
		const source = { kind: "keychain", service: "devhub.k" } as const;
		probe.readable(source);
		probe.readable(source);
		expect(asked).toBe(1);
		probe.invalidate();
		probe.readable(source);
		expect(asked).toBe(2);
		now += 60_000;
		probe.readable(source);
		expect(asked).toBe(3);
	});
});

describe("whether an Agent's session is billed to an API key", () => {
	const launch = (
		kind: string,
		secrets: Record<string, string> = {},
		env: Record<string, string> = {},
	) => ({
		kind,
		env: new Map(Object.entries(env)),
		secrets: new Map(Object.entries(secrets)),
	});

	it("is the switch's while DevHub put it on the SDK backend", () => {
		expect(apiBillingOf(true, launch("claude"))).toBe("api_switch");
		expect(apiBillingOf(true, undefined)).toBe("api_switch");
	});

	it("is the profile's when its launch hands the CLI a key, by the variable's name alone", () => {
		const keyed = launch("claude", { ANTHROPIC_API_KEY: "anthropic-api-key" });
		expect(profileKeyVariable(keyed)).toBe("ANTHROPIC_API_KEY");
		expect(apiBillingOf(false, keyed)).toBe("profile");
		expect(
			apiBillingOf(false, launch("claude", { ANTHROPIC_AUTH_TOKEN: "gw" })),
		).toBe("profile");
		// A plain one is refused at the start, but would bill if it ran.
		expect(
			apiBillingOf(false, launch("claude", {}, { ANTHROPIC_API_KEY: "x" })),
		).toBe("profile");
		// The switch says why first: its band says until when.
		expect(apiBillingOf(true, keyed)).toBe("api_switch");
	});

	it("is nobody's for a plan's sign-in, an emptied variable, or another CLI", () => {
		expect(apiBillingOf(false, launch("claude"))).toBeUndefined();
		expect(apiBillingOf(false, undefined)).toBeUndefined();
		expect(
			apiBillingOf(
				false,
				launch(
					"claude",
					{ CLAUDE_CODE_OAUTH_TOKEN: "plan" },
					{
						CLAUDE_CONFIG_DIR: "/Users/me/.claude-b",
					},
				),
			),
		).toBeUndefined();
		expect(
			apiBillingOf(false, launch("claude", {}, { ANTHROPIC_API_KEY: "" })),
		).toBeUndefined();
		expect(
			apiBillingOf(false, launch("codex", { ANTHROPIC_API_KEY: "k" })),
		).toBeUndefined();
	});
});
