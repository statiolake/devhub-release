import { KEY_MISSING, KEY_REGISTERED } from "../../model/apiKey.js";
import { nextMoment } from "../../model/waiting.testKit.js";
import { entryId, type EntryId } from "../../model/conversation.js";
import type { AgentProfileKind } from "../../model/agentProfile.js";
import type { AgentId } from "../../model/ids.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";
import {
	anAgentId,
	anAgentProfileId,
	aSessionId,
} from "../../model/ids.testKit.js";
import { agentAs } from "../../model/agents.testKit.js";
import { RESET_MARGIN_MS } from "../../model/conversationReadings.js";
import { describe, expect, it } from "vitest";
import { limitOver } from "../../model/conversationReadings.js";
import { type SecretRef, DEFAULT_API_KEY } from "../../model/secretRef.js";
import { KeyProbe, unreadKey } from "./apiKeySource.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import { Refusal } from "../../model/refusal.js";
import {
	API_BILLING_RECORDS,
	ClaudeBilling,
	apiBillingOf,
	apiKeySource,
	profileKeyVariable,
	billingChoice,
	type ApiBillingRecord,
	type ApiPeriod,
	type BillingFacts,
	windowsAtSwitch,
	windowsBelowSwitch,
	SWITCH_AGAIN_MS,
	TASKS_WAIT_MS,
} from "./claudeBilling.js";
import { aClaudeRound } from "./claudeBilling.testKit.js";

const SOURCE: SecretRef = apiKeySource([DEFAULT_API_KEY])!;

/** The profile of the Agents here, on the one subscription there is. */
const PROFILE = anAgentProfileId("claude");

function harness(
	options: {
		enabled?: boolean;
		back?: boolean;
		extra?: boolean;
		credit?: boolean;
		before?: boolean;
		fiveHour?: "ask" | "auto" | "never";
		key?: boolean;
		source?: string;
		periods?: readonly ApiPeriod[];
	} = {},
) {
	const records = new Map<string, ApiBillingRecord>();
	// The session each Agent runs, as its conversation says; absent: not yet known.
	const sessions = new Map([["a1", aSessionId("s1")]]);
	const events: string[] = [];
	const lines: string[] = [];
	const notices: string[] = [];
	const unregistered: string[] = [];
	const unread: string[] = [];
	const source =
		options.source === undefined ? SOURCE : apiKeySource([options.source])!;
	let now = 1_000_000;
	const settings = {
		enabled: options.enabled ?? true,
		back: options.back ?? false,
		extra: options.extra ?? false,
		credit: options.credit ?? true,
		limitWhy: "reached" as
			| "limit-zero"
			| "unknown"
			| "reached"
			| "credit"
			| "unread"
			| "unreadable",
		creditReports: 0,
		refusedKeys: [] as (string | undefined)[],
		/** Another key is left once one is refused. */
		nextKey: false,
		before: options.before ?? true,
		fiveHour: options.fiveHour ?? ("auto" as "ask" | "auto" | "never"),
		key: options.key ?? true,
		/** Why it cannot be told whether there is a key; none known: `null`. */
		unread: undefined as string | null | undefined,
		/** A restart fails before its start is put together, or after. */
		restartFails: undefined as "before" | "after" | undefined,
		/** What the start a restart puts together does first. */
		onStart: undefined as (() => void) | undefined,
	};
	/** A start of an Agent's CLI, as main puts one together: whether it has the key. */
	const started = (id: AgentId, runs = true) => {
		const key = billing.givesKey(id);
		if (key) billing.keyGiven(id, "devhub://k1");
		if (runs) billing.cliStarted(id);
		return key;
	};
	const billing: ClaudeBilling = new ClaudeBilling({
		...(options.periods === undefined
			? {}
			: {
					periods: {
						value: options.periods,
						changedAtOnce: () => undefined,
					},
				}),
		settings: () => ({
			enabled: settings.enabled,
			source,
			api_before_extra_usage: settings.before,
			api_switch_five_hour: settings.fiveHour,
		}),
		keyState: () =>
			settings.unread === null
				? undefined
				: settings.unread !== undefined
					? { kind: "unread", why: settings.unread }
					: settings.key
						? KEY_REGISTERED
						: KEY_MISSING,
		records: {
			get: (id) => records.get(id),
			set: (id, record) => {
				if (record === undefined) records.delete(id);
				else records.set(id, record);
			},
		},
		// The restart starts the backend `onApi` says at that moment.
		restart: async (id, { limitLifted } = {}) => {
			if (settings.restartFails === "before") throw new Error("no host");
			settings.onStart?.();
			const key = started(id, settings.restartFails !== "after");
			if (settings.restartFails === "after") throw new Error("no host");
			events.push(
				`restart ${id} on ${key ? "key" : "cli"}${limitLifted === true ? ", its limit lifted" : ""}`,
			);
		},
		subscriptionBack: () => settings.back,
		extraUsageRemains: () => settings.extra,
		apiAllowance: () =>
			settings.credit
				? { allowed: true as const }
				: {
						allowed: false as const,
						why: settings.limitWhy,
						blocked: new Refusal(
							`blocked (${settings.limitWhy}) as logged`,
							`blocked (${settings.limitWhy})`,
						),
					},
		// What main does (`ApiSpend.creditExhausted`): the allowance says no.
		creditRefused: (_agentId, key) => {
			settings.creditReports += 1;
			settings.refusedKeys.push(key);
			if (settings.nextKey) return "next";
			settings.credit = false;
			settings.limitWhy = "credit";
			return "none";
		},
		now: () => now,
		log: (line) => lines.push(line),
		notice: (text) => notices.push(text),
		unregistered: (ref) => unregistered.push(ref),
		unread: (text) => unread.push(text),
		changed: () => undefined,
	});
	const agent = (
		status: AgentStatus,
		limitStop?: { resetsAt: number | undefined },
		machine = THIS_MACHINE,
		agentId = "a1",
		/** The turn end that says its key has no credit. */
		creditStop: EntryId | false = false,
	) =>
		aClaudeRound({
			agent: agentAs({ id: anAgentId(agentId), name: agentId }),
			status,
			machine,
			sessionId: sessions.get(agentId),
			stopped: creditStop
				? ({ kind: "credit", entry: creditStop } as const)
				: limitStop &&
					({
						kind: "limit",
						entry: entryId("t1"),
						...limitStop,
						over: limitOver(limitStop.resetsAt, now),
					} as const),
		});
	return {
		billing,
		started,
		records,
		sessions,
		events,
		lines,
		notices,
		unregistered,
		unread,
		settings,
		agent,
		advance: (ms: number) => {
			now += ms;
		},
		now: () => now,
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
	it("moves an Agent stopped at the limit onto the API key, on its session, and says the limit is not its any more", async () => {
		const h = harness();
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on key, its limit lifted"]);
		expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
		expect(
			h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), h.now() + 1),
		).toBe(true);
		expect(h.notices).toHaveLength(1);
		expect(h.lines.join("\n")).toMatch(/switched to the API key/u);
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await nextMoment();
		expect(h.events.filter((one) => one.startsWith("restart"))).toHaveLength(1);
	});

	describe("whose CLI could not be started again", () => {
		const LATER = SWITCH_AGAIN_MS + 1;
		const stop = (h: ReturnType<typeof harness>) =>
			h.agent("idle", { resetsAt: 9_000_000 });

		it("is where it was when the start got nowhere, and is switched a while later", async () => {
			const h = harness();
			h.settings.restartFails = "before";
			h.billing.observe(stop(h));
			await nextMoment();
			expect(h.billing.onApi(anAgentId("a1"))).toBe(false);
			expect(h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), h.now())).toBe(
				false,
			);
			expect(h.notices).toEqual([]);
			expect(h.lines.join("\n")).toMatch(/stays on the subscription/u);
			h.settings.restartFails = undefined;
			h.billing.observe(stop(h));
			await nextMoment();
			expect(h.events).toEqual([]);
			h.advance(LATER);
			h.billing.observe(stop(h));
			await nextMoment();
			expect(h.events).toEqual(["restart a1 on key, its limit lifted"]);
		});

		it("is on the API once its start was given the key, whatever came after, and is switched again while it stands at the limit", async () => {
			const h = harness();
			h.settings.restartFails = "after";
			h.billing.observe(stop(h));
			await nextMoment();
			expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
			expect(h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), h.now())).toBe(
				true,
			);
			h.settings.restartFails = undefined;
			h.advance(LATER);
			h.billing.observe(stop(h));
			await nextMoment();
			expect(h.events).toEqual(["restart a1 on key, its limit lifted"]);
			h.billing.observe(stop(h));
			await nextMoment();
			expect(h.events).toHaveLength(1);
		});

		it("is on the API still, counted, while it could not be taken back, which is said and tried again", async () => {
			for (const when of ["before", "after"] as const) {
				const h = harness();
				h.billing.observe(stop(h));
				await nextMoment();
				h.notices.length = 0;
				h.settings.credit = false;
				h.settings.restartFails = when;
				h.billing.observe(h.agent("idle"));
				await nextMoment();
				expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
				expect(
					h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), h.now()),
				).toBe(true);
				expect(h.notices.at(-1)).toContain("まだ API キーで動いている");
				h.settings.restartFails = undefined;
				h.advance(LATER);
				h.billing.observe(h.agent("idle"));
				await nextMoment();
				expect(h.events.at(-1)).toBe("restart a1 on cli");
				expect(h.billing.onApi(anAgentId("a1"))).toBe(false);
				h.advance(1);
				expect(
					h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), h.now()),
				).toBe(false);
			}
		});

		it("is off the API only once a start without the key has run", () => {
			const h = harness();
			h.records.set("a1", { since: h.now(), until: undefined });
			h.settings.credit = false;
			expect(h.started(anAgentId("a1"), false)).toBe(false);
			expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
			h.settings.credit = true;
			expect(h.started(anAgentId("a1"))).toBe(true);
			expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
			h.settings.credit = false;
			expect(h.started(anAgentId("a1"))).toBe(false);
			expect(h.billing.onApi(anAgentId("a1"))).toBe(false);
		});
	});

	it("moves an idle Agent when the window reads full, before its next turn", async () => {
		const h = harness({ extra: true });
		h.billing.noteExhausted(h.now() + 60_000, "weekly", "");
		h.billing.observe(h.agent("working"));
		await nextMoment();
		expect(h.events).toEqual([]);
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on key, its limit lifted"]);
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
		h.billing.noteExhausted(h.now() + 60_000, "weekly", "");
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		expect(h.events).toEqual([]);
		expect(h.billing.choice(PROFILE)).toBe("extra-usage");
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await nextMoment();
		expect(h.events).toEqual([]);
		expect(h.notices).toHaveLength(1);
	});

	it("does not move an Agent for a stop whose reset has passed", async () => {
		const h = harness();
		h.billing.observe(
			h.agent("idle", { resetsAt: h.now() - RESET_MARGIN_MS - 1 }),
		);
		await nextMoment();
		expect(h.events).toEqual([]);
	});

	it("moves an Agent on an SSH host too, signed in to the same account", async () => {
		const h = harness();
		h.billing.observe(
			h.agent("idle", { resetsAt: h.now() + 60_000 }, machineOfHost("box")),
		);
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on key, its limit lifted"]);
	});

	it("does nothing with the API backend off", async () => {
		const h = harness({ enabled: false });
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await nextMoment();
		expect(h.events).toEqual([]);
		expect(h.billing.choice(PROFILE)).not.toBe("api");
	});

	it("goes back to the CLI after the reset, only while idle, on the same session", async () => {
		const h = harness();
		const resetsAt = h.now() + 60_000;
		h.billing.observe(h.agent("idle", { resetsAt }));
		await nextMoment();
		h.events.length = 0;
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		expect(h.events).toEqual([]);
		h.advance(60_000 + RESET_MARGIN_MS);
		h.billing.observe(h.agent("working"));
		await nextMoment();
		expect(h.events).toEqual([]);
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on cli"]);
		expect(h.billing.onApi(anAgentId("a1"))).toBe(false);
		expect(
			h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), h.now() - 1),
		).toBe(true);
		expect(
			h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), h.now() + 1),
		).toBe(false);
	});

	it("goes back when the usage reader reads the subscription below its limit", async () => {
		const h = harness();
		h.billing.observe(h.agent("idle", { resetsAt: undefined }));
		await nextMoment();
		h.events.length = 0;
		h.settings.back = true;
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on cli"]);
	});

	it("keeps an Agent a stop put on the API there until that stop's reset, between turns too, though the reader reads the account's windows below", async () => {
		// A per-model week (7-day Opus) stops the turn; the account's own windows,
		// all the reader weighs, read below.
		const h = harness();
		const resetsAt = h.now() + 3_600_000;
		h.billing.observe(h.agent("idle", { resetsAt }));
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on key, its limit lifted"]);
		h.events.length = 0;
		h.settings.back = true;
		for (const status of ["working", "idle", "working", "idle"] as const) {
			h.advance(60_000);
			h.billing.observe(h.agent(status));
			await nextMoment();
			expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
		}
		expect(h.events).toEqual([]);
		h.advance(resetsAt - h.now() + RESET_MARGIN_MS);
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on cli"]);
		expect(h.billing.onApi(anAgentId("a1"))).toBe(false);
	});

	it("keeps a stop's record across a restart of DevHub", async () => {
		const h = harness();
		const resetsAt = h.now() + 3_600_000;
		h.billing.observe(h.agent("idle", { resetsAt }));
		await nextMoment();
		const kept = JSON.parse(JSON.stringify(h.records.get("a1"))) as unknown;
		expect(
			API_BILLING_RECORDS.decode(kept, anAgentId("a1"), () => undefined),
		).toEqual({
			since: h.now(),
			until: resetsAt,
			key: "devhub://k1",
			stop: true,
		});
		// One written before the field: a window's, as before.
		expect(
			API_BILLING_RECORDS.decode(
				{ since: 1, until: undefined },
				anAgentId("a1"),
				() => undefined,
			),
		).toEqual({ since: 1, until: undefined });
		expect(() =>
			API_BILLING_RECORDS.decode(
				{ since: 1, stop: "yes" },
				anAgentId("a1"),
				() => undefined,
			),
		).toThrow();
	});

	it("still goes back by the reader after a window's switch", async () => {
		const h = harness({ extra: true });
		h.billing.noteExhausted(h.now() + 3_600_000, "weekly", "");
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
		h.events.length = 0;
		h.settings.back = true;
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on cli"]);
	});

	describe("the notice that it is back on the subscription", () => {
		const said = async (end: (h: ReturnType<typeof harness>) => void) => {
			const h = harness();
			h.billing.observe(h.agent("idle", { resetsAt: undefined }));
			await nextMoment();
			h.notices.length = 0;
			end(h);
			h.billing.observe(h.agent("idle"));
			await nextMoment();
			return h.notices;
		};
		const ends: [string, (h: ReturnType<typeof harness>) => void][] = [
			["the subscription back", (h) => (h.settings.back = true)],
			["the switch turned off", (h) => (h.settings.enabled = false)],
		];

		it.each(ends)("is one, with %s", async (_name, end) => {
			expect(await said(end)).toEqual([
				expect.stringContaining("サブスクリプションに戻りました"),
			]);
		});

		it.each(ends)(
			"says why in the person's words, with %s",
			async (_name, end) => {
				expect((await said(end)).join()).not.toMatch(/[a-z]+ [a-z]+/u);
			},
		);
	});

	it("goes back when the API backend is turned off", async () => {
		const h = harness();
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await nextMoment();
		h.events.length = 0;
		h.settings.enabled = false;
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on cli"]);
	});

	it("starts new sessions on the key while the window is full", () => {
		const h = harness();
		expect(h.billing.choice(PROFILE)).not.toBe("api");
		h.billing.noteExhausted(h.now() + 60_000, "weekly", "");
		expect(h.billing.choice(PROFILE)).toBe("api");
		h.billing.startOnApi({ agentId: anAgentId("a2"), profileId: PROFILE });
		h.started(anAgentId("a2"));
		expect(h.billing.onApi(anAgentId("a2"))).toBe(true);
		h.advance(60_000 + RESET_MARGIN_MS);
		expect(h.billing.choice(PROFILE)).not.toBe("api");
	});

	it("bills the session a new Agent on API is first seen running, from the period's start", () => {
		const h = harness();
		h.billing.noteExhausted(h.now() + 60_000, "weekly", "");
		const started = h.now();
		h.billing.startOnApi({ agentId: anAgentId("a2"), profileId: PROFILE });
		h.started(anAgentId("a2"));
		h.advance(5_000);
		expect(
			h.billing.billedAt(THIS_MACHINE, aSessionId("s2"), started + 1),
		).toBe(false);
		h.sessions.set("a2", aSessionId("s2"));
		h.billing.observe(h.agent("working", undefined, THIS_MACHINE, "a2"));
		expect(
			h.billing.billedAt(THIS_MACHINE, aSessionId("s2"), started + 1),
		).toBe(true);
		expect(
			h.billing.billedAt(THIS_MACHINE, aSessionId("s2"), started - 1),
		).toBe(false);
		// Another session, or the same id on another machine, in the window: not billed.
		expect(
			h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), started + 1),
		).toBe(false);
		expect(
			h.billing.billedAt(machineOfHost("box"), aSessionId("s2"), started + 1),
		).toBe(false);
	});

	it("keeps billing a closed Agent's session for the time it was on API", async () => {
		const h = harness();
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await nextMoment();
		h.advance(1_000);
		const during = h.now();
		h.billing.follow(new Set());
		h.advance(10_000);
		expect(h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), during)).toBe(
			true,
		);
		// Gone, its session bills nothing after: resumed elsewhere, say.
		expect(h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), h.now())).toBe(
			false,
		);
	});

	it("bills a new session from the start it began after, the old one up to when it is seen", async () => {
		const h = harness();
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await nextMoment();
		const switched = h.now();
		h.advance(1_000);
		const before = h.now();
		h.advance(1_000);
		h.sessions.set("a1", aSessionId("s1-cleared"));
		h.billing.observe(h.agent("working"));
		h.advance(1_000);
		expect(h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), before)).toBe(
			true,
		);
		expect(h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), h.now())).toBe(
			false,
		);
		expect(
			h.billing.billedAt(THIS_MACHINE, aSessionId("s1-cleared"), h.now()),
		).toBe(true);
		expect(
			h.billing.billedAt(THIS_MACHINE, aSessionId("s1-cleared"), before),
		).toBe(true);
		expect(
			h.billing.billedAt(THIS_MACHINE, aSessionId("s1-cleared"), switched - 1),
		).toBe(false);
	});

	it("bills nothing for a period kept without a session", () => {
		const h = harness({
			periods: [{ agentId: anAgentId("a9"), from: 0, to: 2_000_000 }],
		});
		expect(h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), 1_000)).toBe(
			false,
		);
	});

	it("bills an Agent on the API whose periods were lost from when it went on it", () => {
		const h = harness();
		const since = h.now();
		h.records.set("a1", { since, until: undefined });
		h.advance(10_000);
		// DevHub started again, its CLI is on the key still.
		h.started(anAgentId("a1"));
		expect(h.billing.billedTo(anAgentId("a1"), since)).toBe(true);
		h.billing.observe(h.agent("working"));
		expect(h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), since + 1)).toBe(
			true,
		);
		expect(h.billing.billedAt(THIS_MACHINE, aSessionId("s1"), since - 1)).toBe(
			false,
		);
		// Started once more, only the open period goes on from now.
		h.advance(1_000);
		h.started(anAgentId("a1"));
		expect(h.billing.billedTo(anAgentId("a1"), h.now())).toBe(true);
	});

	it("takes the first of [claude] api_keys as the key, by its reference", () => {
		expect(
			apiKeySource(["devhub://work/anthropic-api-key", "op://Private/A/k"]),
		).toEqual({
			kind: "devhub",
			namespace: "work",
			name: "anthropic-api-key",
			uri: "devhub://work/anthropic-api-key",
		});
		expect(apiKeySource([])).toBeUndefined();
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
			durationMinutes: 10080,
			of: "Opus",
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
			h.billing.noteExhausted(resetsAt + h.now(), which, "");
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on key, its limit lifted"]);
		h.settings.back = true; // the week read below 80 again
		h.billing.observe(h.agent("working"));
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on key, its limit lifted"]);
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		expect(h.events).toEqual([
			"restart a1 on key, its limit lifted",
			"restart a1 on cli",
		]);
	});
	it("does nothing with the API switch off: the subscription stops or spends extra usage as before", async () => {
		const h = harness({ enabled: false });
		h.billing.noteExhausted(h.now() + 60_000, "weekly", "");
		h.billing.observe(h.agent("idle"));
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await nextMoment();
		expect(h.events).toEqual([]);
		expect(h.billing.choice(PROFILE)).not.toBe("api");
	});
});

describe("the 5-hour limit asks (api_switch_five_hour)", () => {
	it("asks on a 5-hour stop, once for every Agent stopped at it, and switches nothing yet", async () => {
		const h = harness({ fiveHour: "ask" });
		const resetsAt = h.now() + 60_000;
		h.billing.observe(h.agent("idle", { resetsAt }, THIS_MACHINE, "a1"));
		h.billing.observe(h.agent("idle", { resetsAt }, THIS_MACHINE, "a2"));
		await nextMoment();
		expect(h.events).toEqual([]);
		expect(h.notices).toHaveLength(1);
		expect(h.billing.askOf(anAgentId("a1"))).toEqual({
			resetsAt,
			agents: [anAgentId("a1"), anAgentId("a2")],
		});
		expect(h.billing.askOf(anAgentId("a2"))).toEqual(
			h.billing.askOf(anAgentId("a1")),
		);
		// An idle Agent that did not stop is not moved by the full 5-hour window.
		h.billing.observe(h.agent("idle", undefined, THIS_MACHINE, "a3"));
		await nextMoment();
		expect(h.events).toEqual([]);
		expect(h.billing.choice(PROFILE)).not.toBe("api");
	});

	it("「API で続ける」 switches every Agent stopped at that limit", async () => {
		const h = harness({ fiveHour: "ask" });
		const resetsAt = h.now() + 60_000;
		h.billing.observe(h.agent("idle", { resetsAt }, THIS_MACHINE, "a1"));
		h.billing.observe(h.agent("idle", { resetsAt }, THIS_MACHINE, "a2"));
		h.billing.answer(anAgentId("a2"), "api");
		await nextMoment();
		expect(h.events.sort()).toEqual(
			[
				"restart a1 on key, its limit lifted",
				"restart a2 on key, its limit lifted",
			].sort(),
		);
		expect(h.billing.askOf(anAgentId("a1"))).toBeUndefined();
	});

	it("「待つ」 leaves them for the reset, and the same limit is not asked again", async () => {
		const h = harness({ fiveHour: "ask" });
		const resetsAt = h.now() + 60_000;
		h.billing.observe(h.agent("idle", { resetsAt }));
		h.billing.answer(anAgentId("a1"), "wait");
		h.billing.observe(h.agent("idle", { resetsAt }));
		await nextMoment();
		expect(h.events).toEqual([]);
		expect(h.billing.askOf(anAgentId("a1"))).toBeUndefined();
	});

	it("goes away by itself at the reset, with no switch: the subscription's resume goes on", async () => {
		const h = harness({ fiveHour: "ask" });
		const resetsAt = h.now() + 60_000;
		h.billing.observe(h.agent("idle", { resetsAt }));
		expect(h.billing.askOf(anAgentId("a1"))).toBeDefined();
		h.advance(60_000);
		h.billing.observe(h.agent("working"));
		await nextMoment();
		expect(h.billing.askOf(anAgentId("a1"))).toBeUndefined();
		expect(h.events).toEqual([]);
	});

	it("stands until the limit is over, a moment past the reset, and is not asked again then", () => {
		const h = harness({ fiveHour: "ask" });
		const resetsAt = h.now() + 60_000;
		const stopped = () =>
			h.billing.observe(h.agent("idle", { resetsAt }, THIS_MACHINE, "a1"));
		stopped();
		const asked = h.billing.askOf(anAgentId("a1"));
		h.advance(60_000);
		h.billing.observe(h.agent("idle", undefined, THIS_MACHINE, "a2"));
		expect(h.billing.askOf(anAgentId("a1"))).toEqual(asked);
		h.advance(RESET_MARGIN_MS);
		h.billing.observe(h.agent("idle", undefined, THIS_MACHINE, "a2"));
		expect(h.billing.askOf(anAgentId("a1"))).toBeUndefined();
	});

	it("leaves the question once the Agent is no longer stopped", async () => {
		const h = harness({ fiveHour: "ask" });
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		h.billing.observe(h.agent("working"));
		expect(h.billing.askOf(anAgentId("a1"))).toBeUndefined();
	});

	it("switches at once with auto, never with never", async () => {
		const auto = harness({ fiveHour: "auto" });
		auto.billing.observe(auto.agent("idle", { resetsAt: auto.now() + 60_000 }));
		await nextMoment();
		expect(auto.events).toEqual(["restart a1 on key, its limit lifted"]);
		expect(auto.billing.askOf(anAgentId("a1"))).toBeUndefined();
		const never = harness({ fiveHour: "never" });
		never.billing.observe(
			never.agent("idle", { resetsAt: never.now() + 60_000 }),
		);
		await nextMoment();
		expect(never.events).toEqual([]);
		expect(never.billing.askOf(anAgentId("a1"))).toBeUndefined();
		expect(never.notices).toEqual([]);
	});

	it("does not ask when the weekly window is what is out: that switches by itself", async () => {
		const h = harness({ fiveHour: "ask" });
		h.billing.noteExhausted(h.now() + 600_000, "weekly", "");
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 600_000 }));
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on key, its limit lifted"]);
		expect(h.billing.askOf(anAgentId("a1"))).toBeUndefined();
	});
});

describe("the hard monthly limit (api_monthly_limit_usd)", () => {
	for (const why of ["limit-zero", "unknown", "reached"] as const)
		it(`never uses the API (${why}): no switch, no ask, new sessions on the CLI`, async () => {
			const h = harness({ credit: false });
			h.settings.limitWhy = why;
			h.billing.noteExhausted(h.now() + 60_000, "weekly", "");
			expect(h.billing.choice(PROFILE)).toBe("subscription");
			expect(h.billing.choice(PROFILE)).not.toBe("api");
			h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
			h.settings.fiveHour = "ask";
			h.billing.observe(
				h.agent("idle", { resetsAt: h.now() + 60_000 }, THIS_MACHINE, "a2"),
			);
			await nextMoment();
			expect(h.events).toEqual([]);
			expect(h.billing.askOf(anAgentId("a2"))).toBeUndefined();
			expect(h.notices).toHaveLength(1);
			expect(h.notices[0]).toContain(`blocked (${why})`);
		});

	it("gives nothing the key while the spend is not read, and takes nothing off it for that", async () => {
		const h = harness();
		h.billing.noteExhausted(h.now() + 60_000, "weekly", "");
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		h.notices.length = 0;
		h.settings.credit = false;
		h.settings.limitWhy = "unread";
		h.billing.observe(h.agent("idle"));
		h.billing.observe(h.agent("idle", undefined, THIS_MACHINE, "a2"));
		await nextMoment();
		expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
		expect(h.billing.onApi(anAgentId("a2"))).toBe(false);
		expect(h.started(anAgentId("a2"))).toBe(false);
		expect(h.notices).toEqual([]);
		// Read: it goes on by itself.
		h.settings.credit = true;
		h.billing.observe(h.agent("idle", undefined, THIS_MACHINE, "a2"));
		await nextMoment();
		expect(h.billing.onApi(anAgentId("a2"))).toBe(true);
	});

	it("switches below the limit", async () => {
		const h = harness();
		h.billing.noteExhausted(h.now() + 60_000, "weekly", "");
		expect(h.billing.choice(PROFILE)).toBe("api");
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on key, its limit lifted"]);
	});

	it("on a credit refusal, blocks the API, moves Agents on it back when idle, with one notice", async () => {
		const h = harness();
		h.billing.noteExhausted(h.now() + 60_000, "weekly", "");
		h.billing.observe(h.agent("idle"));
		h.billing.observe(h.agent("idle", undefined, THIS_MACHINE, "a2"));
		await nextMoment();
		expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
		expect(h.billing.apiUsable()).toBe(true);
		h.notices.length = 0;
		// a1's turn on the API was refused: credit balance too low.
		h.billing.observe(
			h.agent("working", undefined, THIS_MACHINE, "a1", entryId("c1")),
		);
		await nextMoment();
		expect(h.settings.creditReports).toBe(1);
		expect(h.billing.apiUsable()).toBe(false);
		expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
		h.billing.observe(
			h.agent("idle", undefined, THIS_MACHINE, "a1", entryId("c1")),
		);
		h.billing.observe(h.agent("idle", undefined, THIS_MACHINE, "a2"));
		await nextMoment();
		expect(h.billing.onApi(anAgentId("a1"))).toBe(false);
		expect(h.billing.onApi(anAgentId("a2"))).toBe(false);
		expect(h.notices).toHaveLength(1);
		expect(h.started(anAgentId("a3"))).toBe(false);
		// The re-check clears it: the API is usable again.
		h.settings.credit = true;
		expect(h.billing.apiUsable()).toBe(true);
	});

	it("acts on a credit refusal once, on the key its turn ran on, however long it stands", async () => {
		const h = harness();
		h.billing.noteExhausted(h.now() + 3_600_000, "weekly", "");
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		const stands = () =>
			h.agent("error", undefined, THIS_MACHINE, "a1", entryId("c1"));
		h.settings.nextKey = true;
		h.settings.restartFails = "after";
		h.billing.observe(stands());
		await nextMoment();
		expect(h.settings.refusedKeys).toEqual(["devhub://k1"]);
		// Its CLI may be on the next key now, which has refused nothing.
		h.settings.restartFails = undefined;
		h.advance(SWITCH_AGAIN_MS + 1);
		h.billing.observe(stands());
		await nextMoment();
		expect(h.settings.refusedKeys).toHaveLength(1);
		expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
		// Another turn, refused again, is another.
		h.settings.nextKey = false;
		h.billing.observe(
			h.agent("error", undefined, THIS_MACHINE, "a1", entryId("c2")),
		);
		await nextMoment();
		expect(h.settings.refusedKeys).toHaveLength(2);
		expect(h.billing.onApi(anAgentId("a1"))).toBe(false);
		// The API looked at again: the old stop, standing still, takes nothing back.
		h.settings.credit = true;
		h.billing.observe(
			h.agent("error", undefined, THIS_MACHINE, "a1", entryId("c2")),
		);
		await nextMoment();
		expect(h.billing.apiUsable()).toBe(true);
	});

	describe("every end of a turn, and every reason to leave the API", () => {
		const reasons = {
			"the limit reached": (h: ReturnType<typeof harness>) => {
				h.settings.credit = false;
			},
			"the switch turned off": (h: ReturnType<typeof harness>) => {
				h.settings.enabled = false;
			},
			"the subscription back": (h: ReturnType<typeof harness>) => {
				h.settings.back = true;
			},
		};
		const ends = {
			"ended well": ["idle", false],
			failed: ["error", false],
			"failed for want of credit": ["error", entryId("c1")],
			"left work running": ["background", false],
			"asks the person": ["waiting", false],
			"runs still": ["working", false],
			"not read": ["unknown", false],
		} as const;
		const leaves = new Set<string>([
			"ended well",
			"failed",
			"failed for want of credit",
		]);
		for (const [reason, happen] of Object.entries(reasons))
			for (const [end, [status, credit]] of Object.entries(ends))
				it(`${reason}, its turn: ${end}`, async () => {
					const h = harness();
					h.billing.observe(h.agent("idle", { resetsAt: undefined }));
					await nextMoment();
					expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
					happen(h);
					h.billing.observe(
						h.agent(status, undefined, THIS_MACHINE, "a1", credit),
					);
					await nextMoment();
					h.advance(1);
					// What is asked from now on is counted exactly while it is on the key.
					expect({
						onApi: h.billing.onApi(anAgentId("a1")),
						counted: h.billing.billedAt(
							THIS_MACHINE,
							aSessionId("s1"),
							h.now(),
						),
					}).toEqual({
						onApi: !leaves.has(end),
						counted: !leaves.has(end),
					});
				});
	});

	it("a start while the plan is full is on the key, and leaves one on it, or on its way back, as it is", async () => {
		const h = harness();
		const id = anAgentId("a1");
		h.billing.noteExhausted(h.now() + 60_000, "weekly", "");
		// A CLI woken for a message: what any start of an Agent's CLI asks.
		h.billing.startOnApi({ agentId: id, profileId: anAgentProfileId("") });
		expect(h.started(id)).toBe(true);
		const record = h.records.get(id);
		h.advance(1);
		h.billing.startOnApi({ agentId: id, profileId: anAgentProfileId("") });
		expect(h.started(id)).toBe(true);
		expect(h.records.get(id)).toEqual(record);
		// Taken back to the subscription by the restart whose start asks the same.
		h.settings.onStart = () =>
			h.billing.startOnApi({ agentId: id, profileId: anAgentProfileId("") });
		h.settings.back = true;
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on cli"]);
		expect(h.billing.onApi(id)).toBe(false);
	});

	describe("asked before a message goes to its CLI", () => {
		const onTheKey = async () => {
			const h = harness();
			h.billing.observe(h.agent("idle", { resetsAt: undefined }));
			await nextMoment();
			h.events.length = 0;
			return h;
		};

		it("lets it go below the limit, and to one not on the API", async () => {
			const h = await onTheKey();
			expect(h.billing.mayWrite(anAgentId("a1"), "nothing")).toBeUndefined();
			expect(h.billing.mayWrite(anAgentId("a2"), "nothing")).toBeUndefined();
			expect(h.events).toEqual([]);
		});

		it("past the limit, has the Agent started on the subscription first", async () => {
			const h = await onTheKey();
			h.settings.credit = false;
			expect(h.billing.mayWrite(anAgentId("a1"), "nothing")).toContain(
				"サブスクリプション",
			);
			await nextMoment();
			expect(h.events).toEqual(["restart a1 on cli"]);
			expect(h.billing.mayWrite(anAgentId("a1"), "nothing")).toBeUndefined();
		});

		it("past the limit, waits for what the Agent set going, and for a restart that failed", async () => {
			const h = await onTheKey();
			h.settings.credit = false;
			expect(h.billing.mayWrite(anAgentId("a1"), "tasks")).toContain(
				"blocked (reached)",
			);
			h.settings.restartFails = "before";
			h.billing.mayWrite(anAgentId("a1"), "nothing");
			await nextMoment();
			expect(h.billing.mayWrite(anAgentId("a1"), "nothing")).toContain(
				"blocked (reached)",
			);
			expect(h.events).toEqual([]);
			h.settings.restartFails = undefined;
			h.advance(SWITCH_AGAIN_MS + 1);
			h.billing.mayWrite(anAgentId("a1"), "nothing");
			await nextMoment();
			expect(h.events).toEqual(["restart a1 on cli"]);
		});

		it("waits for background tasks with a word on what frees it, and not for good", async () => {
			const h = await onTheKey();
			h.settings.credit = false;
			const id = anAgentId("a1");
			const first = h.billing.mayWrite(id, "tasks");
			expect(first).toContain("blocked (reached)");
			expect(first).toContain("タスクを止めるか");
			expect(first).toContain("再起動");
			const asked = 5_000;
			for (let waited = asked; waited < TASKS_WAIT_MS; waited += asked) {
				h.advance(asked);
				expect(h.billing.mayWrite(id, "tasks")).toBe(first);
			}
			await nextMoment();
			expect(h.events).toEqual([]);
			h.notices.length = 0;
			h.advance(asked);
			h.billing.mayWrite(id, "tasks");
			await nextMoment();
			expect(h.events).toEqual(["restart a1 on cli"]);
			expect(h.notices).toEqual([
				expect.stringContaining("バックグラウンドのタスク"),
			]);
			expect(h.billing.mayWrite(id, "nothing")).toBeUndefined();
		});

		it("gives each message its own wait for background tasks", async () => {
			const h = await onTheKey();
			h.settings.credit = false;
			const id = anAgentId("a1");
			h.billing.mayWrite(id, "tasks");
			// That message was taken back: nothing asked meanwhile.
			h.advance(TASKS_WAIT_MS);
			h.billing.mayWrite(id, "tasks");
			await nextMoment();
			expect(h.events).toEqual([]);
		});

		it("never stops a turn, however long it waits for it", async () => {
			const h = await onTheKey();
			h.settings.credit = false;
			const id = anAgentId("a1");
			for (let asked = 0; asked < 3; asked += 1) {
				expect(h.billing.mayWrite(id, "turn")).toContain("ターンが終わると");
				h.advance(TASKS_WAIT_MS);
			}
			await nextMoment();
			expect(h.events).toEqual([]);
		});

		it("on a spend that cannot be read, has the Agent started on the subscription", async () => {
			const h = await onTheKey();
			h.settings.credit = false;
			h.settings.limitWhy = "unreadable";
			expect(h.billing.mayWrite(anAgentId("a1"), "nothing")).toContain(
				"サブスクリプション",
			);
			await nextMoment();
			expect(h.events).toEqual(["restart a1 on cli"]);
			expect(h.billing.mayWrite(anAgentId("a1"), "nothing")).toBeUndefined();
		});

		it("on a spend not read yet, waits where it is", async () => {
			const h = await onTheKey();
			h.settings.credit = false;
			h.settings.limitWhy = "unread";
			expect(h.billing.mayWrite(anAgentId("a1"), "nothing")).toContain(
				"blocked (unread)",
			);
			await nextMoment();
			expect(h.events).toEqual([]);
			h.settings.credit = true;
			expect(h.billing.mayWrite(anAgentId("a1"), "nothing")).toBeUndefined();
		});
	});

	it("at the limit, moves Agents on API back when idle, with one notice", async () => {
		const h = harness();
		h.billing.noteExhausted(h.now() + 60_000, "weekly", "");
		h.billing.observe(h.agent("idle"));
		h.billing.observe(h.agent("idle", undefined, THIS_MACHINE, "a2"));
		await nextMoment();
		expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
		h.notices.length = 0;
		h.settings.credit = false;
		h.billing.observe(h.agent("working"));
		await nextMoment();
		expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
		h.billing.observe(h.agent("idle"));
		h.billing.observe(h.agent("idle", undefined, THIS_MACHINE, "a2"));
		await nextMoment();
		expect(h.billing.onApi(anAgentId("a1"))).toBe(false);
		expect(h.billing.onApi(anAgentId("a2"))).toBe(false);
		expect(h.events.slice(-2)).toEqual([
			"restart a1 on cli",
			"restart a2 on cli",
		]);
		expect(h.notices).toHaveLength(1);
		expect(h.started(anAgentId("a1"))).toBe(false);
	});
});

describe("no API key registered: the key is never given", () => {
	const WEEK = { resetsAt: 0 };
	it("stays on the subscription at the weekly switch point, with one notice", async () => {
		const h = harness({ key: false });
		h.billing.noteExhausted(h.now() + 3_600_000, "weekly", "");
		WEEK.resetsAt = h.now() + 3_600_000;
		h.billing.observe(h.agent("idle"));
		h.billing.observe(h.agent("idle", undefined, THIS_MACHINE, "a2"));
		h.billing.observe(
			h.agent("idle", { resetsAt: WEEK.resetsAt }, THIS_MACHINE, "a3"),
		);
		await nextMoment();
		expect(h.events).toEqual([]);
		expect(h.records.size).toBe(0);
		expect(h.billing.choice(PROFILE)).toBe("subscription");
		expect(h.billing.choice(PROFILE)).not.toBe("api");
		expect(h.unregistered).toEqual([DEFAULT_API_KEY]);
		// Said once, by the notice that registers it.
		expect(h.notices).toEqual([]);
	});
	it("does not switch at a 5-hour stop with auto, and says so once", async () => {
		const h = harness({ key: false, fiveHour: "auto" });
		for (let round = 0; round < 3; round += 1) {
			h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
			h.billing.observe(
				h.agent("idle", { resetsAt: h.now() + 60_000 }, THIS_MACHINE, "a2"),
			);
		}
		await nextMoment();
		expect(h.events).toEqual([]);
		expect(h.billing.onApi(anAgentId("a1"))).toBe(false);
		expect(h.unregistered).toEqual([DEFAULT_API_KEY]);
	});
	it("starts new sessions on the CLI", () => {
		const h = harness({ key: false });
		h.billing.noteExhausted(h.now() + 3_600_000, "weekly", "");
		expect(h.billing.choice(PROFILE)).not.toBe("api");
	});
	it("asks without 「API で続ける」 in ask mode, with the key to register", async () => {
		const h = harness({ key: false, fiveHour: "ask" });
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await nextMoment();
		const ask = h.billing.askOf(anAgentId("a1"));
		expect(ask?.noKey).toEqual({ kind: "register", at: DEFAULT_API_KEY });
		expect(() => h.billing.answer(anAgentId("a1"), "api")).toThrow(
			/API キーが登録されていない/u,
		);
		expect(h.events).toEqual([]);
		expect(h.unregistered).toEqual([DEFAULT_API_KEY]);
	});
	it("offers 「API で続ける」 again once a key is registered", () => {
		const h = harness({ key: false, fiveHour: "ask" });
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		h.settings.key = true;
		expect(h.billing.askOf(anAgentId("a1"))?.noKey).toBeUndefined();
	});
	it("starts an Agent recorded on API on the CLI at a restart, with one notice", () => {
		const h = harness({ key: false });
		h.records.set("a1", { since: h.now(), until: undefined });
		h.records.set("a2", { since: h.now(), until: undefined });
		expect(h.started(anAgentId("a1"))).toBe(false);
		expect(h.started(anAgentId("a2"))).toBe(false);
		expect(h.records.size).toBe(0);
		expect(h.unregistered).toEqual([DEFAULT_API_KEY]);
	});
	it("works as before with a key", async () => {
		const h = harness({ key: true });
		expect(h.started(anAgentId("a1"))).toBe(false);
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await nextMoment();
		expect(h.events).toEqual(["restart a1 on key, its limit lifted"]);
		expect(h.started(anAgentId("a1"))).toBe(true);
		expect(h.unregistered).toEqual([]);
	});
	it("says what to check, by a notice, for a key in 1Password", async () => {
		const h = harness({ source: "op://Work/Anthropic/key" });
		h.settings.unread = "op://Work/Anthropic/key: 1Password is locked";
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await nextMoment();
		expect(h.unregistered).toEqual([]);
		expect(h.notices).toEqual([]);
		expect(h.unread).toHaveLength(1);
		expect(h.unread[0]).toContain("op://Work/Anthropic/key");
	});
	it("says why a key that may be there cannot be read, once, and never to register it", async () => {
		const h = harness({ fiveHour: "auto" });
		h.settings.unread = "the Keychain is locked";
		for (let round = 0; round < 2; round += 1)
			h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await nextMoment();
		expect(h.unregistered).toEqual([]);
		expect(h.unread).toHaveLength(1);
		expect(h.unread[0]).toContain("the Keychain is locked");
		// Unlocked, and there is none: that is another thing to do.
		h.settings.unread = undefined;
		h.settings.key = false;
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		expect(h.unregistered).toEqual([DEFAULT_API_KEY]);
	});
	it("asks with why, and not to register it, while the key cannot be read", () => {
		const h = harness({ fiveHour: "ask" });
		h.settings.unread = "the Keychain is locked";
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		expect(h.billing.askOf(anAgentId("a1"))?.noKey).toEqual({
			kind: "hint",
			words: "the Keychain is locked",
		});
		expect(() => h.billing.answer(anAgentId("a1"), "api")).toThrow(
			/API キーを読めないため.*the Keychain is locked/u,
		);
		expect(h.unregistered).toEqual([]);
	});
	it("leaves an Agent on the API with its key unless there is none any more", async () => {
		const h = harness();
		h.records.set("a1", { since: h.now(), until: undefined });
		for (const unread of ["the Keychain is locked", null]) {
			h.settings.unread = unread;
			h.billing.observe(h.agent("idle"));
			await nextMoment();
			expect(h.billing.onApi(anAgentId("a1"))).toBe(true);
		}
		h.settings.unread = undefined;
		h.settings.key = false;
		h.billing.observe(h.agent("idle"));
		await nextMoment();
		expect(h.billing.onApi(anAgentId("a1"))).toBe(false);
	});
	it("says nothing before it is known whether there is a key", async () => {
		const h = harness({ fiveHour: "auto" });
		h.settings.unread = null;
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		await nextMoment();
		expect(h.unregistered).toEqual([]);
		expect(h.unread).toEqual([]);
		expect(h.notices).toEqual([]);
		h.settings.unread = undefined;
		h.settings.key = false;
		h.billing.observe(h.agent("idle", { resetsAt: h.now() + 60_000 }));
		expect(h.unregistered).toEqual([DEFAULT_API_KEY]);
	});
	it("never puts the key in a notice or a log line", async () => {
		const h = harness({ key: false });
		h.billing.noteExhausted(h.now() + 3_600_000, "weekly", "");
		h.billing.observe(h.agent("idle"));
		h.billing.keyNotGiven(anAgentId("a1"));
		await nextMoment();
		for (const text of [...h.notices, ...h.unread, ...h.lines])
			expect(text).not.toMatch(/sk-ant/);
	});
});

describe("what is known of a key (KeyProbe)", () => {
	const source = apiKeySource(["devhub://local/k"])!;
	const other = apiKeySource(["devhub://local/other"])!;
	it("keeps a probe that could not tell as that, with why, and never as missing", async () => {
		const probe = new KeyProbe(() =>
			Promise.reject(new Error("User canceled the operation.")),
		);
		expect(await probe.settled(source)).toEqual(
			unreadKey("User canceled the operation."),
		);
		expect(probe.state(source)).toEqual(
			unreadKey("User canceled the operation."),
		);
		expect(probe.readable(source)).toBe(false);
	});
	it("knows nothing before the first answer, and says when it came", async () => {
		let changed = 0;
		const probe = new KeyProbe(
			() => Promise.resolve(false),
			() => 0,
			() => (changed += 1),
		);
		expect(probe.state(source)).toBeUndefined();
		await nextMoment();
		expect(probe.state(source)).toEqual(KEY_MISSING);
		expect(changed).toBe(1);
	});
	it("asks at most once in its time of each source, until told to forget", async () => {
		const asked: string[] = [];
		let now = 0;
		const probe = new KeyProbe(
			(each) => {
				asked.push(each.uri);
				return Promise.resolve(each === source);
			},
			() => now,
		);
		const round = async () => {
			for (const each of [source, other, source, other]) probe.state(each);
			await nextMoment();
		};
		await round();
		await round();
		expect(asked).toEqual([source.uri, other.uri]);
		expect(probe.state(source)).toEqual(KEY_REGISTERED);
		expect(probe.state(other)).toEqual(KEY_MISSING);
		probe.invalidate();
		await round();
		expect(asked).toHaveLength(4);
		now += 60_000;
		await round();
		expect(asked).toHaveLength(6);
	});
	it("takes what reading the key came to over its own answer, for its time", async () => {
		let now = 0;
		const probe = new KeyProbe(
			() => Promise.resolve(true),
			() => now,
		);
		// The answer to a question asked before is not newer.
		probe.state(source);
		probe.learned(source, { kind: "unread", why: "locked" });
		await nextMoment();
		expect(probe.state(source)).toEqual({ kind: "unread", why: "locked" });
		now += 60_000;
		probe.state(source);
		await nextMoment();
		expect(probe.state(source)).toEqual(KEY_REGISTERED);
	});
	it("gives everyone who waits the newest answer, whichever question comes back first", async () => {
		const answers: ((there: boolean) => void)[] = [];
		const probe = new KeyProbe(
			() => new Promise<boolean>((resolve) => answers.push(resolve)),
		);
		// Two that find nothing known share one question.
		const first = probe.known(source);
		const second = probe.known(source);
		expect(answers).toHaveLength(1);
		// A key is stored meanwhile: asked anew, and the old answer comes first.
		const stored = probe.settled(source);
		answers[0]!(false);
		await nextMoment();
		expect(probe.state(source)).toBeUndefined();
		answers[1]!(true);
		expect(await Promise.all([first, second, stored])).toEqual([
			KEY_REGISTERED,
			KEY_REGISTERED,
			KEY_REGISTERED,
		]);
		expect(probe.state(source)).toEqual(KEY_REGISTERED);
	});
	it("asks again for one that waited while the store changed", async () => {
		const answers: ((there: boolean) => void)[] = [];
		const probe = new KeyProbe(
			() => new Promise<boolean>((resolve) => answers.push(resolve)),
		);
		const waiting = probe.known(source);
		probe.invalidate();
		answers[0]!(false);
		await nextMoment();
		answers[1]!(true);
		expect(await waiting).toEqual(KEY_REGISTERED);
	});
	it("is not asked again at a start while what a read came to stands", async () => {
		let asked = 0;
		const probe = new KeyProbe(() => {
			asked += 1;
			return Promise.resolve(true);
		});
		probe.learned(source, { kind: "unread", why: "locked" });
		expect(await probe.known(source)).toEqual({
			kind: "unread",
			why: "locked",
		});
		expect(asked).toBe(0);
	});
	it("is asked anew and waited for once a key was stored, and that stands for the next reader", async () => {
		let stored = false;
		let changed = 0;
		const probe = new KeyProbe(
			() => Promise.resolve(stored),
			() => 0,
			() => (changed += 1),
		);
		probe.state(source);
		await nextMoment();
		stored = true;
		expect(await probe.settled(source)).toEqual(KEY_REGISTERED);
		expect(probe.readable(source)).toBe(true);
		expect(changed).toBe(2);
	});
});

describe("whether an Agent's session is billed to an API key", () => {
	const launch = (
		kind: AgentProfileKind,
		secretEnv: Record<string, string> = {},
		env: Record<string, string> = {},
	) => ({
		kind,
		env: new Map(Object.entries(env)),
		secretEnv: new Map(Object.entries(secretEnv)),
	});

	it("is the switch's while DevHub put it on the API key", () => {
		expect(apiBillingOf(true, launch("claude"))).toBe("api_switch");
		expect(apiBillingOf(true, undefined)).toBe("api_switch");
	});

	it("is the profile's when its launch hands the CLI a key, by the variable's name alone", () => {
		const keyed = launch("claude", {
			ANTHROPIC_API_KEY: "devhub://local/anthropic-api-key",
		});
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
