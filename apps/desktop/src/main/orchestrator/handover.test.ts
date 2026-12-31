/** A send is released by its receipt alone, never by a clock. */
import { kitMarks } from "./taskStore.testKit.js";
import type { TaskId } from "../../model/ids.js";
import { anAgentId, aTaskId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { HANDOVER_MS, Handovers } from "./handover.js";

const AGENT = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");

function world() {
	const state = {
		now: 0,
		open: new Set([aTaskId(1)]),
		written: new Map<string, number>([[AGENT, 3]]),
		started: false,
		log: [] as string[],
		lapsed: [] as TaskId[],
	};
	const handovers = new Handovers({
		open: (taskId) => state.open.has(taskId),
		now: () => state.now,
		markOf: kitMarks.taskMark,
		written: (agentId) => state.written.get(agentId),
		started: () => state.started,
		log: (line) => state.log.push(line),
		lapsed: (taskId) => state.lapsed.push(taskId),
	});
	return { state, handovers };
}

describe("a send handed over", () => {
	it("is held through any number of passes, however long, until the facts reach its receipt", () => {
		const { state, handovers } = world();
		handovers.hold(
			{ taskId: aTaskId(1), label: "続き", kind: "send" },
			{ agentId: AGENT, written: 4 },
		);
		for (let i = 0; i < 5; i += 1) {
			state.now += HANDOVER_MS;
			expect(handovers.settle()).toBe(false);
		}
		expect(handovers.tasks()).toEqual([aTaskId(1)]);
		state.written.set(AGENT, 4);
		expect(handovers.settle()).toBe(true);
		expect(handovers.tasks()).toEqual([]);
		expect(state.log).toEqual([]);
	});

	it("is released, and said in the log, when its agent goes before reading it", () => {
		const { state, handovers } = world();
		handovers.hold(
			{ taskId: aTaskId(1), label: "続き", kind: "send" },
			{ agentId: AGENT, written: 4 },
		);
		state.written.delete(AGENT);
		expect(handovers.settle()).toBe(true);
		expect(state.log).toHaveLength(1);
		expect(state.lapsed).toEqual([]);
	});

	it("is released when its task closes", () => {
		const { state, handovers } = world();
		handovers.hold(
			{ taskId: aTaskId(1), label: "続き", kind: "send" },
			{ agentId: AGENT, written: 4 },
		);
		state.open.delete(aTaskId(1));
		expect(handovers.settle()).toBe(true);
	});
});

describe("a start handed over", () => {
	it("is held until an agent of the task is at work", () => {
		const { state, handovers } = world();
		handovers.hold({ taskId: aTaskId(1), label: "開始", kind: "start" });
		expect(handovers.settle()).toBe(false);
		expect(handovers.startOf(aTaskId(1))).toBe("開始");
		state.started = true;
		expect(handovers.settle()).toBe(true);
		expect(state.lapsed).toEqual([]);
	});

	it("unseen at work for HANDOVER_MS is released, logged and said as lapsed", () => {
		const { state, handovers } = world();
		handovers.hold({ taskId: aTaskId(1), label: "開始", kind: "start" });
		state.now += HANDOVER_MS - 1;
		expect(handovers.settle()).toBe(false);
		state.now += 1;
		expect(handovers.settle()).toBe(true);
		expect(state.log).toHaveLength(1);
		expect(state.lapsed).toEqual([aTaskId(1)]);
	});
});
