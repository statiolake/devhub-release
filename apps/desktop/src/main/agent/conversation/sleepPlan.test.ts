import {
	aCompactionEntry,
	aPendingMessage,
	aTurnEndEntry,
} from "../../../model/conversation.testKit.js";
import { aUsage, aPromptCache } from "../../../model/usage.testKit.js";
import { describe, expect, it } from "vitest";
import {
	EMPTY_TRANSCRIPT,
	entryId,
	type Transcript,
	type TranscriptEntry,
	pendingId,
} from "../../../model/conversation.js";
import {
	MIN_REMAINING_MS,
	SLEEP_OFF,
	compactsNow,
	sleepPlan,
	type SleepSettings,
} from "./sleepPlan.js";

/** Compaction and sleep both on, the limit an hour. */
const ON: SleepSettings = {
	autoCompact: true,
	leadSeconds: 60,
	minTokens: 20_000,
	sleepIdleAfterSeconds: 3600,
};
const HOUR = 3_600_000;
const START = 1_000_000;
const TTL_MS = 300_000;

function idle(
	expiresAt: number | undefined,
	more: Partial<Transcript> = {},
	contextTokens = 50_000,
): Transcript {
	return {
		...EMPTY_TRANSCRIPT,
		state: { phase: "ready", turn: "none" },
		usage: aUsage({
			contextTokens,
			promptCache: aPromptCache({
				ttlSeconds: 300,
				ttlKnown: true,
				expiresAt,
				requests: 1,
			}),
		}),
		...more,
	};
}

const COMPACTION: TranscriptEntry = aCompactionEntry({
	id: entryId("compaction:1"),
	preTokens: 50_000,
	postTokens: 3_000,
});

/** Restful since START, nothing spent, no failed sleep. */
const RESTFUL = {
	restfulSince: START,
	spent: undefined,
	sleepFailed: false,
	sendAt: undefined,
};
/** Something goes on (a background task, an MCP sign-in): only a compaction can be due. */
const BUSY = { ...RESTFUL, restfulSince: undefined };

describe("sleepPlan", () => {
	const warm = START + TTL_MS;

	it("fires lead seconds before the cache's end, to compact and then sleep, for a large context", () => {
		expect(sleepPlan(idle(warm), ON, RESTFUL)).toEqual({
			at: warm - 60_000,
			expiresAt: warm,
			compact: true,
			sleep: true,
		});
	});

	it("fires at the same time only to sleep below the threshold, or with the compaction off", () => {
		const sleepOnly = {
			at: warm - 60_000,
			expiresAt: warm,
			compact: false,
			sleep: true,
		};
		expect(sleepPlan(idle(warm, {}, 10_000), ON, RESTFUL)).toEqual(sleepOnly);
		expect(
			sleepPlan(idle(warm), { ...ON, autoCompact: false }, RESTFUL),
		).toEqual(sleepOnly);
		expect(
			sleepPlan(idle(warm, { entries: [COMPACTION] }), ON, RESTFUL),
		).toEqual(sleepOnly);
	});

	it("never uses the idle limit while there is a cache end to watch", () => {
		expect(sleepPlan(idle(START + 2 * HOUR), ON, RESTFUL)?.at).toBe(
			START + 2 * HOUR - 60_000,
		);
	});

	it("is due at once for a cache already cold", () => {
		expect(sleepPlan(idle(START - 1_000), ON, RESTFUL)?.at).toBeLessThan(START);
	});

	it("falls back on the idle limit with no cache end, or one already spent", () => {
		const limit = {
			at: START + HOUR,
			expiresAt: undefined,
			compact: false,
			sleep: true,
		};
		expect(sleepPlan(idle(undefined), ON, RESTFUL)).toEqual(limit);
		expect(sleepPlan(idle(warm), ON, { ...RESTFUL, spent: warm })).toEqual(
			limit,
		);
	});

	it("only compacts when something else goes on, and compacts nothing while busy", () => {
		expect(sleepPlan(idle(warm), ON, BUSY)).toEqual({
			at: warm - 60_000,
			expiresAt: warm,
			compact: true,
			sleep: false,
		});
		expect(sleepPlan(idle(warm, {}, 10_000), ON, BUSY)).toBeUndefined();
		expect(
			sleepPlan(
				idle(warm, { state: { phase: "ready", turn: "running" } }),
				ON,
				BUSY,
			),
		).toBeUndefined();
		expect(
			sleepPlan(
				idle(warm, {
					pending: [
						aPendingMessage({
							id: pendingId("held:1"),
							text: "hi",
							state: { kind: "waiting" },
						}),
					],
				}),
				ON,
				BUSY,
			),
		).toBeUndefined();
	});

	it("compacts nothing while it stands stopped at a usage limit, though nothing goes on with it by itself", () => {
		const stopped = idle(warm, {
			entries: [
				aTurnEndEntry({
					id: entryId("t1"),
					outcome: "failed",
					stopped: { kind: "limit", resetsAt: undefined },
				}),
			],
			limitResume: undefined,
		});
		expect(sleepPlan(stopped, ON, RESTFUL)).toEqual({
			at: warm - 60_000,
			expiresAt: warm,
			compact: false,
			sleep: true,
		});
	});

	it("never sleeps at 0, its cache's end included, and still compacts", () => {
		const off = { ...ON, sleepIdleAfterSeconds: 0 };
		expect(sleepPlan(idle(warm), off, RESTFUL)).toEqual({
			at: warm - 60_000,
			expiresAt: warm,
			compact: true,
			sleep: false,
		});
		expect(sleepPlan(idle(warm, {}, 10_000), off, RESTFUL)).toBeUndefined();
		expect(sleepPlan(idle(undefined), off, RESTFUL)).toBeUndefined();
		expect(sleepPlan(idle(warm), SLEEP_OFF, RESTFUL)).toBeUndefined();
	});

	it("neither compacts nor sleeps just before something is sent to it, and does for one further off", () => {
		const at = warm - ON.leadSeconds * 1000;
		expect(
			sleepPlan(idle(warm), ON, { ...RESTFUL, sendAt: at }),
		).toBeUndefined();
		expect(
			sleepPlan(idle(warm), ON, { ...RESTFUL, sendAt: warm - 1 }),
		).toBeUndefined();
		expect(sleepPlan(idle(warm), ON, { ...RESTFUL, sendAt: warm })?.at).toBe(
			at,
		);
	});

	it("does not sleep again in an idle period whose sleep failed", () => {
		expect(
			sleepPlan(idle(undefined), ON, { ...RESTFUL, sleepFailed: true }),
		).toBeUndefined();
	});
});

describe("compactsNow", () => {
	const warm = START + TTL_MS;
	const plan = sleepPlan(idle(warm), ON, RESTFUL)!;

	it("compacts while enough of the cache is left", () => {
		expect(compactsNow(plan, plan.at)).toBe(true);
		expect(compactsNow(plan, warm - MIN_REMAINING_MS)).toBe(true);
	});

	it("does not when the watcher comes late (the Mac slept) or the cache is cold", () => {
		expect(compactsNow(plan, warm - MIN_REMAINING_MS + 1)).toBe(false);
		expect(compactsNow(plan, warm + 10_000)).toBe(false);
	});

	it("does not for a plan that only sleeps", () => {
		expect(compactsNow({ ...plan, compact: false }, plan.at)).toBe(false);
	});
});
