import { anAgentId } from "../../model/ids.testKit.js";
import type { AgentId } from "../../model/ids.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentMoves } from "./agentMoves.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Whether a wait on `ids` since `mark` is over, no time having passed. */
async function over(moves: AgentMoves, mark: number, ...ids: AgentId[]) {
	let settled = false;
	void moves.after(mark, ids, 60_000).then(() => {
		settled = true;
	});
	await vi.advanceTimersByTimeAsync(0);
	return () => settled;
}

describe("waiting for an Agent to move", () => {
	it("is over when one of its Agents moves, not another", async () => {
		const moves = new AgentMoves();
		const settled = await over(
			moves,
			moves.mark(),
			anAgentId("a"),
			anAgentId("b"),
		);
		moves.moved(anAgentId("c"));
		await vi.advanceTimersByTimeAsync(0);
		expect(settled()).toBe(false);
		moves.moved(anAgentId("b"));
		await vi.advanceTimersByTimeAsync(0);
		expect(settled()).toBe(true);
	});

	it("is over at once when one moved while its waiter was looking", async () => {
		const moves = new AgentMoves();
		const mark = moves.mark();
		moves.moved(anAgentId("a"));
		expect((await over(moves, mark, anAgentId("a")))()).toBe(true);
		expect((await over(moves, moves.mark(), anAgentId("a")))()).toBe(false);
	});

	it("is over when an Agent's status changes and when it is gone", async () => {
		const moves = new AgentMoves();
		moves.observe([{ id: anAgentId("a"), status: anAgentId("working") }]);
		const idle = await over(moves, moves.mark(), anAgentId("a"));
		moves.observe([{ id: anAgentId("a"), status: anAgentId("working") }]);
		await vi.advanceTimersByTimeAsync(0);
		expect(idle()).toBe(false);
		moves.observe([{ id: anAgentId("a"), status: anAgentId("idle") }]);
		await vi.advanceTimersByTimeAsync(0);
		expect(idle()).toBe(true);
		const gone = await over(moves, moves.mark(), anAgentId("a"));
		moves.observe([]);
		await vi.advanceTimersByTimeAsync(0);
		expect(gone()).toBe(true);
	});

	it("is over when its time is", async () => {
		const moves = new AgentMoves();
		const settled = await over(moves, moves.mark(), anAgentId("a"));
		await vi.advanceTimersByTimeAsync(60_000);
		expect(settled()).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});
});
