/**
 * The goal DevHub keeps for an Agent whose CLI has none: every way it ends,
 * and that it never says it is being worked toward when nothing is going on.
 * Driven as the conversation drives it (`look` after every line, `take` in
 * its turnstile, each record read back by `restore`).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentGoal } from "../../../model/goal.js";
import { applyEvents } from "../../../model/transcriptFold.js";
import {
	EMPTY_TRANSCRIPT,
	entryId,
	type ConversationEvent,
	type Transcript,
	type TranscriptEntry,
	type TurnStopped,
} from "../../../model/conversation.js";
import type { Usage } from "../../../model/usage.js";
import { Refusal } from "../../../model/refusal.js";
import {
	CHECK_TIMEOUT_MS,
	GoalKeeper,
	RETRIES_MS,
	SILENT_CHECKS,
	type GoalRecord,
} from "./goalKeeper.js";
import { keeperPorts } from "./keeper.testKit.js";
import { HandClock } from "./limitResume.testKit.js";

const settled = async () => {
	for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

interface World {
	transcript: Transcript;
	records: GoalRecord[];
	sent: string[];
	/** The checks out, each answered by the test. */
	checks: {
		readonly prompt: string;
		readonly answer: (reply: string) => Promise<void>;
		readonly fail: (why: Error) => Promise<void>;
	}[];
}

function world(from?: World, over: { live?: boolean } = {}) {
	const clock = new HandClock(1_800_000_000_000);
	const it: World = {
		transcript: from?.transcript ?? EMPTY_TRANSCRIPT,
		records: from?.records ?? [],
		sent: from?.sent ?? [],
		checks: [],
	};
	const port = {
		live: over.live ?? true,
		free: true,
		maxChecks: 30,
		ready: undefined as Error | undefined,
		keepFails: undefined as Error | undefined,
		sayFails: undefined as string | undefined,
	};
	let shown: AgentGoal | undefined;
	let turns = it.transcript.entries.length;
	/** What one line of the CLI's, or to it, came to. */
	const apply = (...events: ConversationEvent[]) => {
		it.transcript = applyEvents(it.transcript, events);
		keeper.look(events);
	};
	const entry = (each: TranscriptEntry): ConversationEvent => ({
		type: "entry",
		entry: each,
	});
	const turn = (now: "none" | "running"): ConversationEvent => ({
		type: "state",
		state: { phase: "ready", turn: now },
	});
	const state = (now: "none" | "running") => {
		apply(turn(now));
	};
	const keeper: GoalKeeper = new GoalKeeper(
		keeperPorts({
			clock,
			transcript: () => it.transcript,
			live: () => port.live,
			free: () =>
				port.free &&
				port.live &&
				it.transcript.state.phase === "ready" &&
				it.transcript.state.turn === "none",
			show: (event) => {
				if (event.type === "goal") shown = event.goal;
			},
			kept: (line) => {
				if (line.type === "devhub_goal") it.records.push(line.record);
			},
			keepFails: () => port.keepFails,
			sayFails: () => port.sayFails,
			said: ({ text }) => {
				it.sent.push(text);
				begin(text);
			},
		}),
		() => ({ maxChecks: port.maxChecks }),
		{
			ready: () =>
				port.ready === undefined
					? Promise.resolve()
					: Promise.reject(port.ready),
			ask: (prompt) =>
				new Promise((resolve, reject) => {
					it.checks.push({
						prompt,
						answer: async (reply) => {
							resolve(reply);
							await settled();
						},
						fail: async (why) => {
							reject(why);
							await settled();
						},
					});
				}),
		},
	);
	/** A message is taken and its turn runs. */
	const begin = (text: string) => {
		turns += 1;
		apply(
			entry({
				kind: "user",
				id: entryId(`u${String(turns)}`),
				parent: null,
				text,
				images: [],
				origin: "goal",
			} as unknown as TranscriptEntry),
			turn("running"),
		);
	};
	/** The turn running does something and ends. */
	const end = async (
		how: {
			readonly outcome?: "completed" | "interrupted" | "failed";
			readonly tool?: boolean;
			readonly usage?: Partial<Usage>;
			readonly stopped?: TurnStopped;
			readonly detail?: string;
		} = {},
	) => {
		turns += 1;
		if (how.tool !== false)
			apply(
				entry({
					kind: "tool",
					id: entryId(`t${String(turns)}`),
					parent: null,
				} as unknown as TranscriptEntry),
			);
		apply(
			entry({
				kind: "turn-end",
				id: entryId(`e${String(turns)}`),
				outcome: how.outcome ?? "completed",
				detail: how.detail,
				usage: how.usage,
				durationMs: undefined,
				stopped: how.stopped,
				answers: [],
			} as unknown as TranscriptEntry),
			turn("none"),
		);
		await settled();
	};
	const answer = (reply: string) => it.checks.at(-1)!.answer(reply);
	return {
		it,
		port,
		clock,
		keeper,
		apply,
		state,
		begin,
		end,
		answer,
		get shown() {
			return shown;
		},
	};
}

/** The excerpt reads tools whole; these are only there. */
vi.mock("../../../model/devhubEscalation.js", async (original) => ({
	...(await original<typeof import("../../../model/devhubEscalation.js")>()),
	activityExcerpt: () => "what it did",
}));

async function started(
	objective = "全テストを通す",
	tokenBudget?: number,
): Promise<ReturnType<typeof world>> {
	const w = world();
	w.state("none");
	await w.keeper.request({ action: "set", objective, tokenBudget });
	await settled();
	return w;
}

beforeEach(() => {
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("a goal's course", () => {
	it("gives the Agent the goal, asks after each turn, and sends it back with the reason", async () => {
		const w = await started();
		expect(w.it.sent).toHaveLength(1);
		expect(w.it.sent[0]).toContain("目標: 全テストを通す");
		expect(w.shown?.status).toBe("active");
		await w.end();
		expect(w.shown?.status).toBe("checking");
		expect(w.keeper.busy).toBe(true);
		await w.answer("NOT_YET: 2 つ失敗している。");
		expect(w.it.sent[1]).toBe(
			"目標はまだ達成されていません: 2 つ失敗している。続けてください。",
		);
		expect(w.shown).toMatchObject({ status: "active", checks: 1 });
		await w.end();
		await w.answer("MET: 全部通った");
		expect(w.shown).toMatchObject({
			status: "complete",
			lastReason: "全部通った",
		});
		expect(w.it.sent).toHaveLength(2);
		expect(w.keeper.busy).toBe(false);
	});

	it("set while a turn runs, is given when that turn is over", async () => {
		const w = world();
		w.begin("something else");
		await w.keeper.request({
			action: "set",
			objective: "x",
			tokenBudget: undefined,
		});
		expect(w.it.sent).toEqual([]);
		await w.end();
		expect(w.it.sent).toHaveLength(1);
		expect(w.it.checks).toHaveLength(0);
	});

	it("waits for what is ahead of it: a held message, a task in the background", async () => {
		const w = await started();
		w.port.free = false;
		await w.end();
		expect(w.it.checks).toHaveLength(0);
		w.port.free = true;
		w.keeper.look();
		expect(w.it.checks).toHaveLength(1);
	});

	it("drops a check the person spoke over, and judges their turn instead", async () => {
		const w = await started();
		await w.end();
		w.begin("こちらも見て");
		expect(w.shown?.status).toBe("active");
		await w.it.checks[0]!.answer("MET: done");
		expect(w.shown?.status).toBe("active");
		await w.end();
		expect(w.it.checks).toHaveLength(2);
	});
});

describe("a goal ends", () => {
	it("where it cannot be met", async () => {
		const w = await started();
		await w.end();
		await w.answer("IMPOSSIBLE: 権限がない");
		expect(w.shown).toMatchObject({
			status: "blocked",
			lastReason: "権限がない",
		});
		expect(w.it.sent).toHaveLength(1);
	});

	it("at the most checks the settings allow", async () => {
		const w = await started();
		w.port.maxChecks = 2;
		for (let turn = 0; turn < 2; turn += 1) {
			await w.end();
			await w.answer("NOT_YET: まだ");
		}
		expect(w.shown).toMatchObject({ status: "check-limited", checks: 2 });
		expect(w.it.sent).toHaveLength(2);
	});

	it("at its budget, once a check finds it unmet", async () => {
		const w = await started("x", 1500);
		await w.end({ usage: { inputTokens: 900, outputTokens: 100 } });
		await w.answer("NOT_YET: まだ");
		expect(w.shown).toMatchObject({ status: "active", tokensUsed: 1000 });
		await w.end({ usage: { inputTokens: 900, outputTokens: 100 } });
		await w.answer("NOT_YET: まだ");
		expect(w.shown).toMatchObject({
			status: "budget-limited",
			tokensUsed: 2000,
		});
	});

	it("when what the turns spend is not said and a budget is to be kept", async () => {
		const w = await started("x", 1500);
		await w.end();
		expect(w.shown?.status).toBe("paused");
		expect(w.shown?.lastReason).toContain("トークン数");
		expect(w.it.checks).toHaveLength(0);
	});

	it("after so many turns in a row that only talked", async () => {
		const w = await started();
		await w.end({ tool: false });
		await w.answer("NOT_YET: まだ");
		await w.end();
		await w.answer("NOT_YET: まだ");
		for (let turn = 0; turn < SILENT_CHECKS; turn += 1) {
			expect(w.shown?.status).toBe("active");
			await w.end({ tool: false });
			await w.answer("NOT_YET: まだ");
		}
		expect(w.shown?.status).toBe("blocked");
		expect(w.shown?.lastReason).toContain("何も実行せずに");
	});

	it.each([
		["interrupted", "止められた"],
		["failed", "失敗した"],
	] as const)(
		"paused, with why, at a turn that was %s",
		async (outcome, why) => {
			const w = await started();
			await w.end({ outcome });
			expect(w.shown?.status).toBe("paused");
			expect(w.shown?.lastReason).toContain(why);
			expect(w.it.checks).toHaveLength(0);
		},
	);

	it("held at a usage limit, and goes on with the turn that follows it", async () => {
		const w = await started();
		await w.end({
			outcome: "failed",
			stopped: { kind: "limit", resetsAt: undefined },
		});
		expect(w.shown?.status).toBe("usage-limited");
		w.begin("続けて");
		expect(w.shown?.status).toBe("active");
		await w.end();
		expect(w.shown?.status).toBe("checking");
	});

	it("paused when the Agent's program is gone, also as it is read back", async () => {
		const w = await started();
		w.keeper.programGone();
		expect(w.shown?.status).toBe("paused");
		expect(w.shown?.lastReason).toContain("プログラム");
	});

	it("paused when its message could not be written", async () => {
		const w = await started();
		await w.end();
		w.port.sayFails = "届きませんでした";
		await w.answer("NOT_YET: まだ");
		expect(w.shown?.status).toBe("paused");
		expect(w.shown?.lastReason).toContain("送れなかった");
	});

	it("what it was, when what somebody asked of it could not be kept", async () => {
		const w = await started();
		w.port.keepFails = new Error("the disk is full");
		await expect(w.keeper.request({ action: "pause" })).rejects.toThrow(
			"the disk is full",
		);
		expect(w.shown?.status).toBe("active");
	});

	it("paused when the conversation is taken elsewhere", async () => {
		const w = await started();
		w.keeper.look([{ type: "session-switched" } as ConversationEvent]);
		expect(w.shown?.status).toBe("paused");
	});
});

describe("a check that gives no verdict", () => {
	type W = ReturnType<typeof world>;
	const broken = (w: W) =>
		w.it.checks.at(-1)!.fail(new Refusal("x", "使えません"));
	/** The time of the next try comes. */
	const wait = async (w: W, ms: number) => {
		w.clock.advance(ms);
		await settled();
	};

	it.each([
		["fails", broken],
		["cannot be read", (w: W) => w.answer("たぶん")],
		["never comes", (w: W) => wait(w, CHECK_TIMEOUT_MS)],
	] as const)(
		"%s: it is asked for again after a while, the Agent sent nothing, and in the end the goal stops",
		async (_name, go) => {
			const w = await started();
			await w.end();
			for (const [index, ms] of RETRIES_MS.entries()) {
				await go(w);
				expect(w.shown).toMatchObject({
					status: "check-waiting",
					retryAt: w.clock.now() + ms,
				});
				expect(w.shown?.lastReason).not.toBe("");
				expect(w.keeper.busy).toBe(false);
				await wait(w, ms - 1);
				expect(w.it.checks).toHaveLength(index + 1);
				await wait(w, 1);
				expect(w.it.checks).toHaveLength(index + 2);
				expect(w.shown?.status).toBe("checking");
				expect(w.shown?.retryAt).toBeUndefined();
			}
			await go(w);
			expect(w.shown?.status).toBe("check-failed");
			expect(w.shown?.lastReason).toContain("4 回続けて");
			expect(w.clock.pending).toBe(0);
			expect(w.it.sent).toHaveLength(1);
			// Gone on with, the same turn's end is judged again.
			await w.keeper.request({ action: "resume" });
			await w.answer("MET: done");
			expect(w.shown?.status).toBe("complete");
		},
	);

	it("that comes at a later try goes on as any does, the failures forgotten", async () => {
		const w = await started();
		await w.end();
		await broken(w);
		await wait(w, RETRIES_MS[0]!);
		await w.answer("NOT_YET: まだ");
		expect(w.shown).toMatchObject({ status: "active", checks: 1 });
		expect(w.it.sent).toHaveLength(2);
		await w.end();
		await broken(w);
		expect(w.shown?.retryAt).toBe(w.clock.now() + RETRIES_MS[0]!);
	});

	it("is asked for at once when the person asks", async () => {
		const w = await started();
		await w.end();
		await broken(w);
		await w.keeper.request({ action: "resume" });
		expect(w.it.checks).toHaveLength(2);
		await broken(w);
		expect(w.shown?.retryAt).toBe(w.clock.now() + RETRIES_MS[0]!);
	});

	it("is not asked for again once the person paused, cleared or spoke", async () => {
		for (const action of ["pause", "clear"] as const) {
			const w = await started();
			await w.end();
			await broken(w);
			await w.keeper.request({ action });
			await wait(w, RETRIES_MS[0]!);
			expect(w.it.checks).toHaveLength(1);
			expect(w.shown?.status).toBe(action === "pause" ? "paused" : undefined);
		}
		const w = await started();
		await w.end();
		await broken(w);
		w.begin("こちらも見て");
		expect(w.shown?.status).toBe("active");
		await wait(w, RETRIES_MS[0]!);
		expect(w.it.checks).toHaveLength(1);
		await w.end();
		expect(w.it.checks).toHaveLength(2);
	});
});

describe("what the person asks of it", () => {
	it("starts nothing while no profile could judge, and says what to set", async () => {
		const w = world();
		w.state("none");
		w.port.ready = new Refusal("no profile", "設定で選んでください");
		await expect(
			w.keeper.request({
				action: "set",
				objective: "x",
				tokenBudget: undefined,
			}),
		).rejects.toMatchObject({
			wire: {
				detail: expect.stringContaining("設定で選んでください") as string,
			},
		});
		expect(w.shown).toBeUndefined();
		expect(w.it.sent).toEqual([]);
		expect(w.it.records).toEqual([]);
	});

	it("pauses under a check, whose verdict then counts for nothing", async () => {
		const w = await started();
		await w.end();
		await w.keeper.request({ action: "pause" });
		await w.answer("NOT_YET: まだ");
		expect(w.shown?.status).toBe("paused");
		expect(w.it.sent).toHaveLength(1);
		await w.keeper.request({ action: "resume" });
		expect(w.it.checks).toHaveLength(2);
	});

	it("gives the goal again when gone on with after a turn that was stopped", async () => {
		const w = await started();
		await w.end({ outcome: "interrupted" });
		await w.keeper.request({ action: "resume" });
		await settled();
		expect(w.it.sent).toHaveLength(2);
		expect(w.it.sent[1]).toContain("目標: ");
	});

	it("clears it, and refuses what there is no goal for", async () => {
		const w = await started();
		await w.keeper.request({ action: "clear" });
		expect(w.shown).toBeUndefined();
		for (const action of ["pause", "resume", "clear"] as const)
			await expect(w.keeper.request({ action })).rejects.toThrow();
	});

	it("does not go on with one that is over", async () => {
		const w = await started();
		await w.end();
		await w.answer("MET: done");
		await expect(w.keeper.request({ action: "resume" })).rejects.toThrow();
		await expect(w.keeper.request({ action: "pause" })).rejects.toThrow();
	});
});

describe("a DevHub that restarts", () => {
	/** Another keeper, the records read back, then the past over. */
	const again = (w: ReturnType<typeof world>) => {
		const next = world(w.it, { live: false });
		for (const record of [...w.it.records]) next.keeper.restore(record);
		next.port.live = true;
		next.keeper.look();
		return next;
	};

	it("asks again for a check that was out", async () => {
		const w = await started();
		await w.end();
		w.keeper.stop();
		await w.answer("MET: too late");
		const next = again(w);
		expect(next.it.checks).toHaveLength(1);
		expect(next.shown?.status).toBe("checking");
		await next.answer("MET: done");
		expect(next.shown?.status).toBe("complete");
	});

	it("sends a message it had not sent, and never one twice", async () => {
		const w = await started();
		await w.end();
		// The verdict was kept, and DevHub ended before its message went.
		w.port.free = false;
		w.keeper.stop();
		const unsent = again(w);
		await unsent.answer("NOT_YET: まだ");
		await settled();
		expect(unsent.it.sent).toHaveLength(2);
		const running = again(unsent);
		await settled();
		expect(running.it.sent).toHaveLength(2);
		expect(running.shown?.status).toBe("active");
	});

	it("says a turn that was cut by it, and pauses", async () => {
		const w = await started();
		w.keeper.stop();
		w.it.transcript = applyEvents(w.it.transcript, [
			{ type: "state", state: { phase: "ready", turn: "none" } },
		]);
		const next = again(w);
		expect(next.shown?.status).toBe("paused");
		expect(next.shown?.lastReason).toContain("最後まで進まず");
	});

	it("keeps the time a check that failed is due again", async () => {
		const w = await started();
		await w.end();
		await w.it.checks[0]!.fail(new Refusal("x", "使えません"));
		w.keeper.stop();
		const next = again(w);
		expect(next.it.checks).toHaveLength(0);
		expect(next.shown).toMatchObject({
			status: "check-waiting",
			retryAt: w.shown?.retryAt,
		});
		next.clock.advance(RETRIES_MS[0]!);
		expect(next.it.checks).toHaveLength(1);
	});

	it("changes nothing for a record older than what it holds", async () => {
		const w = await started();
		await w.keeper.request({ action: "clear" });
		w.keeper.restore(w.it.records[0]!);
		expect(w.shown).toBeUndefined();
	});
});

describe("an Agent closed and opened again", () => {
	it("has its goal paused with what it spent, and is given it again once somebody resumes it", async () => {
		const w = await started();
		await w.end({ usage: { inputTokens: 100, outputTokens: 20 } });
		await w.it.checks[0]!.answer("NOT_YET: one test fails");
		const next = world({
			// The session's past, read back, and a turn that ended whole in it.
			transcript: applyEvents(w.it.transcript, [
				{
					type: "entry",
					entry: {
						kind: "turn-end",
						id: entryId("past"),
						outcome: "completed",
						usage: { inputTokens: 7000, outputTokens: 0 },
						answers: [],
					} as unknown as TranscriptEntry,
				},
				{ type: "state", state: { phase: "ready", turn: "none" } },
			]),
			records: [w.keeper.reopened!],
			sent: [],
			checks: [],
		});
		next.keeper.restore(next.it.records[0]!);
		next.keeper.look();
		await settled();
		expect(next.it.sent).toEqual([]);
		expect(next.shown).toMatchObject({
			status: "paused",
			tokensUsed: 120,
			lastReason: "エージェントを閉じたため、一時停止しました。",
		});
		await next.keeper.request({ action: "resume" });
		await settled();
		expect(next.it.sent).toHaveLength(1);
		expect(next.it.sent[0]).toContain("次の目標に取り組んでください");
		await next.end({ usage: { inputTokens: 5, outputTokens: 5 } });
		await next.it.checks[0]!.answer("NOT_YET: one test fails");
		expect(next.shown?.tokensUsed).toBe(130);
	});

	it("has none that is over", async () => {
		const w = await started();
		await w.end();
		await w.answer("MET: done");
		expect(w.keeper.reopened).toBeUndefined();
	});
});
