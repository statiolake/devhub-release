/**
 * A member's run handed over is held until the agent's facts read it back
 * (`handover.ts`). These replace the clock and the "seen working" edge the
 * hold of a send used to have: a send is released by its receipt alone.
 */
import { anAgentId } from "../../model/ids.testKit.js";
import { taskId } from "../../model/orchestrationIds.js";
import { describe, expect, it } from "vitest";
import { HANDOVER_MS, Handovers } from "./handover.js";

const AGENT = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");

function world() {
	const state = {
		now: 0,
		open: new Set<number>([1]),
		written: new Map<string, number>([[AGENT, 3]]),
		started: false,
		log: [] as string[],
		lapsed: [] as number[],
	};
	const handovers = new Handovers({
		open: (task) => state.open.has(task),
		now: () => state.now,
		written: (agent) => state.written.get(agent),
		started: () => state.started,
		log: (line) => state.log.push(line),
		lapsed: (task) => state.lapsed.push(task),
	});
	return { state, handovers };
}

describe("a send handed over", () => {
	it("is held through any number of passes, however long, until the facts reach its receipt", () => {
		const { state, handovers } = world();
		handovers.hold(taskId(1), "続き", "send", { agent: AGENT, written: 4 });
		for (let i = 0; i < 5; i += 1) {
			state.now += HANDOVER_MS;
			expect(handovers.settle()).toBe(false);
		}
		expect(handovers.tasks()).toEqual([1]);
		state.written.set(AGENT, 4);
		expect(handovers.settle()).toBe(true);
		expect(handovers.tasks()).toEqual([]);
		expect(state.log).toEqual([]);
	});

	it("is released, and said in the log, when its agent goes before reading it", () => {
		const { state, handovers } = world();
		handovers.hold(taskId(1), "続き", "send", { agent: AGENT, written: 4 });
		state.written.delete(AGENT);
		expect(handovers.settle()).toBe(true);
		expect(state.log).toHaveLength(1);
		expect(state.lapsed).toEqual([]);
	});

	it("is released when its task closes", () => {
		const { state, handovers } = world();
		handovers.hold(taskId(1), "続き", "send", { agent: AGENT, written: 4 });
		state.open.delete(1);
		expect(handovers.settle()).toBe(true);
	});

	it("typed into a terminal, with nothing to read it back, is not held", () => {
		const { handovers } = world();
		handovers.hold(taskId(1), "続き", "send");
		expect(handovers.tasks()).toEqual([]);
	});
});

describe("a start handed over", () => {
	it("is held until an agent of the task is at work", () => {
		const { state, handovers } = world();
		handovers.hold(taskId(1), "開始", "start");
		expect(handovers.settle()).toBe(false);
		expect(handovers.startOf(taskId(1))).toBe("開始");
		state.started = true;
		expect(handovers.settle()).toBe(true);
		expect(state.lapsed).toEqual([]);
	});

	it("unseen at work for HANDOVER_MS is released, logged and said as lapsed", () => {
		const { state, handovers } = world();
		handovers.hold(taskId(1), "開始", "start");
		state.now += HANDOVER_MS - 1;
		expect(handovers.settle()).toBe(false);
		state.now += 1;
		expect(handovers.settle()).toBe(true);
		expect(state.log).toHaveLength(1);
		expect(state.lapsed).toEqual([1]);
	});
});
