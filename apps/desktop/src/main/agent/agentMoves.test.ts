import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentMoves } from "./agentMoves.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Whether a wait on `ids` since `mark` is over, no time having passed. */
async function over(moves: AgentMoves, mark: number, ...ids: string[]) {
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
		const settled = await over(moves, moves.mark(), "a", "b");
		moves.moved("c");
		await vi.advanceTimersByTimeAsync(0);
		expect(settled()).toBe(false);
		moves.moved("b");
		await vi.advanceTimersByTimeAsync(0);
		expect(settled()).toBe(true);
	});

	it("is over at once when one moved while its waiter was looking", async () => {
		const moves = new AgentMoves();
		const mark = moves.mark();
		moves.moved("a");
		expect((await over(moves, mark, "a"))()).toBe(true);
		expect((await over(moves, moves.mark(), "a"))()).toBe(false);
	});

	it("is over when an Agent's status changes and when it is gone", async () => {
		const moves = new AgentMoves();
		moves.observe([{ id: "a", status: "working" }]);
		const idle = await over(moves, moves.mark(), "a");
		moves.observe([{ id: "a", status: "working" }]);
		await vi.advanceTimersByTimeAsync(0);
		expect(idle()).toBe(false);
		moves.observe([{ id: "a", status: "idle" }]);
		await vi.advanceTimersByTimeAsync(0);
		expect(idle()).toBe(true);
		const gone = await over(moves, moves.mark(), "a");
		moves.observe([]);
		await vi.advanceTimersByTimeAsync(0);
		expect(gone()).toBe(true);
	});

	it("is over when its time is", async () => {
		const moves = new AgentMoves();
		const settled = await over(moves, moves.mark(), "a");
		await vi.advanceTimersByTimeAsync(60_000);
		expect(settled()).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});
});
