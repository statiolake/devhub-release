import { loopTurn } from "../../../model/waiting.testKit.js";
import { HandClock } from "../../../model/clock.testKit.js";
import { describe, expect, it } from "vitest";
import { sessionId } from "../../../model/ids.js";
import type {
	LoopRequest,
	LoopSetter,
	LoopLimit,
	ShownLoop,
} from "../../../model/agentLoop.js";
import {
	EMPTY_TRANSCRIPT,
	type Transcript,
} from "../../../model/conversation.js";
import { keeperPorts } from "./keeper.testKit.js";
import { LoopKeeper, type LoopRecord } from "./loopKeeper.js";

const MINUTE = 60_000;
const START = Date.parse("2026-01-05T09:00:00Z");
const PERSON: LoopSetter = { kind: "person" };
const SELF: LoopSetter = { kind: "self" };

const every = (
	minutes: number | undefined,
	times?: number,
): Extract<LoopRequest, { action: "set" }> => ({
	action: "set",
	instruction: "look",
	every: minutes === undefined ? undefined : minutes * MINUTE,
	times,
});

/** A conversation a keeper keeps the loop of, idle until the test says. */
function kept(clock = new HandClock(START), records: LoopRecord[] = []) {
	const state = {
		transcript: {
			...EMPTY_TRANSCRIPT,
			session: { ...EMPTY_TRANSCRIPT.session, sessionId: "s1" },
		} as Transcript,
		free: true,
		live: false,
		shown: undefined as ShownLoop | undefined,
		refuse: undefined as string | undefined,
		keepFails: false,
		limit: undefined as LoopLimit | undefined,
	};
	const sent: { text: string; at: number }[] = [];
	const keeper: LoopKeeper = new LoopKeeper(
		keeperPorts({
			clock,
			transcript: () => state.transcript,
			free: () => state.free,
			live: () => state.live,
			show: (event) => {
				if (event.type === "loop") state.shown = event.loop;
			},
			kept: (line) => {
				if (line.type === "devhub_loop") records.push(line.record);
			},
			keepFails: () =>
				state.keepFails ? new Error("the disk is full") : undefined,
			sayFails: () => state.refuse,
			said: ({ text }) => sent.push({ text, at: clock.now() }),
		}),
		() => ({ maxRuns: 100, maxDays: 7 }),
		() => state.limit,
	);
	for (const record of records) keeper.restore(record);
	return {
		keeper,
		state,
		sent,
		clock,
		records,
		begin: () => {
			state.live = true;
			keeper.look();
		},
	};
}

async function going(asked = every(10), by = PERSON) {
	const one = kept();
	one.begin();
	await one.keeper.request(asked, by);
	await loopTurn();
	return one;
}

describe("when it comes", () => {
	it("is at once, then at each of its times", async () => {
		const { sent, clock, state } = await going();
		expect(sent).toHaveLength(1);
		for (let run = 0; run < 2; run += 1) {
			clock.advance(10 * MINUTE);
			await loopTurn();
		}
		expect(sent.map(({ at }) => (at - START) / MINUTE)).toEqual([0, 10, 20]);
		expect(state.shown).toMatchObject({ runs: 3, due: false });
	});

	it("waits for a usage limit, says so, and goes once it is not in the way", async () => {
		const { keeper, sent, clock, state } = await going();
		const limit = { for: "reset", at: START + 25 * MINUTE } as const;
		state.limit = limit;
		expect(keeper.comesAt).toBeUndefined();
		clock.advance(20 * MINUTE);
		await loopTurn();
		expect(sent).toHaveLength(1);
		expect(state.shown).toMatchObject({ due: true, limit });
		state.limit = undefined;
		keeper.look();
		await loopTurn();
		expect(sent).toHaveLength(2);
		expect(state.shown).toMatchObject({ due: false, limit: undefined });
	});

	it("is once for all the times it missed, when the Agent is free", async () => {
		const { keeper, sent, clock, state } = await going();
		state.free = false;
		clock.advance(35 * MINUTE);
		await loopTurn();
		expect(sent).toHaveLength(1);
		expect(state.shown?.due).toBe(true);
		state.free = true;
		keeper.look();
		await loopTurn();
		expect(sent).toHaveLength(2);
		expect(state.shown).toMatchObject({
			due: false,
			next: START + 40 * MINUTE,
		});
	});

	it("is never twice, however often it is looked at while on its way", async () => {
		const { keeper, sent, clock } = await going();
		clock.advance(10 * MINUTE);
		keeper.look();
		keeper.look();
		await loopTurn();
		expect(sent).toHaveLength(2);
	});

	it("is not at all once what was in the way came between", async () => {
		const { sent, clock, state } = await going();
		clock.advance(10 * MINUTE);
		// The person's own words, while the CLI was woken.
		state.free = false;
		await loopTurn();
		expect(sent).toHaveLength(1);
		expect(state.shown).toMatchObject({ runs: 1, due: true });
	});

	it("is what the Agent says, the last it said holding", async () => {
		const { keeper, sent, clock } = await going(every(undefined));
		await keeper.request({ action: "next", every: 20 * MINUTE }, SELF);
		clock.advance(19 * MINUTE);
		await loopTurn();
		expect(sent).toHaveLength(1);
		clock.advance(MINUTE);
		await loopTurn();
		expect(sent).toHaveLength(2);
		clock.advance(20 * MINUTE);
		await loopTurn();
		expect(sent).toHaveLength(3);
	});
});

describe("a restart of DevHub", () => {
	it("sends nothing for what passed meanwhile and goes on at the next time", async () => {
		const before = await going();
		const clock = new HandClock(START + 35 * MINUTE);
		const { begin, sent, state } = kept(clock, before.records);
		begin();
		await loopTurn();
		expect(sent).toHaveLength(0);
		expect(state.shown).toMatchObject({
			due: false,
			runs: 1,
			next: START + 40 * MINUTE,
		});
		clock.advance(5 * MINUTE);
		await loopTurn();
		expect(sent).toHaveLength(1);
	});

	it("does nothing before the journal is read", async () => {
		const before = await going();
		const clock = new HandClock(START + 35 * MINUTE);
		const { keeper, records } = kept(clock, before.records);
		const kept0 = records.length;
		keeper.look();
		await loopTurn();
		expect(records).toHaveLength(kept0);
	});
});

describe("the program gone", () => {
	it("pauses it, saying so, until somebody resumes it", async () => {
		const { keeper, sent, clock, state } = await going();
		keeper.programGone();
		expect(state.shown?.paused).toBe("program");
		clock.advance(60 * MINUTE);
		await loopTurn();
		expect(sent).toHaveLength(1);
		await keeper.request({ action: "resume" }, PERSON);
		await loopTurn();
		expect(sent).toHaveLength(2);
	});

	it("is answered by a later record, so one resumed goes on after a restart", async () => {
		const before = await going();
		const [first, ...later] = before.records;
		const { keeper, state, begin } = kept(new HandClock(START), []);
		keeper.restore(first!);
		keeper.programGone();
		for (const record of later) keeper.restore(record);
		begin();
		expect(state.shown?.paused).toBeUndefined();
	});

	it("pauses one read back with no record after it", async () => {
		const before = await going();
		const { keeper, state, begin } = kept(new HandClock(START), before.records);
		keeper.programGone();
		expect(state.shown?.paused).toBeUndefined();
		begin();
		expect(state.shown?.paused).toBe("program");
	});
});

describe("its end", () => {
	it("is after its runs, said", async () => {
		const { keeper, begin, sent, clock, state } = kept();
		begin();
		await keeper.request(every(10, 2), PERSON);
		await loopTurn();
		clock.advance(10 * MINUTE);
		await loopTurn();
		clock.advance(60 * MINUTE);
		await loopTurn();
		expect(sent).toHaveLength(2);
		expect(state.shown?.ended).toBe("runs");
	});

	it("leaves nothing of a reminder that came", async () => {
		const { keeper, begin, sent, clock, state } = kept();
		begin();
		await keeper.request(every(45, 1), SELF);
		await loopTurn();
		expect(sent).toHaveLength(0);
		clock.advance(45 * MINUTE);
		await loopTurn();
		expect(sent).toHaveLength(1);
		expect(state.shown).toBeUndefined();
	});

	it("is after its days, in another session, and by an Agent's word", async () => {
		const days = await going(every(24 * 60));
		days.state.free = false;
		days.clock.advance(7 * 24 * 60 * MINUTE);
		expect(days.state.shown?.ended).toBe("days");

		const session = await going();
		session.state.transcript = {
			...session.state.transcript,
			session: {
				...session.state.transcript.session,
				sessionId: sessionId("s2"),
			},
		};
		session.keeper.look();
		expect(session.state.shown?.ended).toBe("session");

		const agent = await going();
		await agent.keeper.request({ action: "stop" }, SELF);
		expect(agent.state.shown?.ended).toBe("agent");
		await agent.keeper.request({ action: "stop" }, PERSON);
		expect(agent.state.shown).toBeUndefined();
	});
});

describe("what goes wrong", () => {
	it("leaves out a run that could not be sent, says why, and goes on", async () => {
		const { sent, clock, state } = await going();
		state.refuse = "the machine is away";
		clock.advance(10 * MINUTE);
		await loopTurn();
		expect(state.shown).toMatchObject({ runs: 1, due: false });
		expect(state.shown?.failure).toContain("the machine is away");
		state.refuse = undefined;
		clock.advance(10 * MINUTE);
		await loopTurn();
		expect(sent).toHaveLength(2);
		expect(state.shown?.failure).toBeUndefined();
	});

	it("takes back what could not be kept", async () => {
		const { keeper, begin, state } = kept();
		begin();
		state.keepFails = true;
		await expect(keeper.request(every(10), PERSON)).rejects.toThrow(
			"the disk is full",
		);
		expect(state.shown).toBeUndefined();
	});
});

describe("stopped", () => {
	it("times nothing, and goes on when followed again", async () => {
		const { keeper, sent, clock } = await going();
		keeper.stop();
		expect(clock.waits.length).toBe(0);
		clock.advance(10 * MINUTE);
		await loopTurn();
		expect(sent).toHaveLength(1);
		keeper.resume();
		await loopTurn();
		expect(sent).toHaveLength(2);
	});
});

describe("an Agent closed and opened again", () => {
	it("has its loop paused, which sends nothing till somebody resumes it", async () => {
		const one = await going();
		const again = kept(one.clock, [one.keeper.reopened!]);
		again.begin();
		one.clock.advance(60 * MINUTE);
		await loopTurn();
		expect(again.sent).toHaveLength(0);
		expect(again.state.shown).toMatchObject({
			instruction: "look",
			paused: "closed",
			runs: 1,
		});
		await again.keeper.request({ action: "resume" }, PERSON);
		await loopTurn();
		expect(again.sent).toHaveLength(1);
		expect(again.state.shown).toMatchObject({ paused: undefined, runs: 2 });
	});

	it("keeps why a loop stood paused already, and has none that is over", async () => {
		const one = await going();
		await one.keeper.request({ action: "pause" }, PERSON);
		expect(one.keeper.reopened?.loop?.paused).toBe("asked");
		await one.keeper.request({ action: "stop" }, SELF);
		expect(one.keeper.reopened).toBeUndefined();
		expect(kept().keeper.reopened).toBeUndefined();
	});
});
