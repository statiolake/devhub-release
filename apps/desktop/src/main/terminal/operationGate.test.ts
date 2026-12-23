import { describe, it, expect, vi } from "vitest";
import { CancellationToken } from "./ports.js";
import { RuntimeOperationGate } from "./operationGate.js";

describe("the operation gate", () => {
	it("excludes ordinary operations during a transition and honours cancellation", async () => {
		const gate = new RuntimeOperationGate();
		const transition = await gate.acquireTransition(new CancellationToken());
		const cancel = new CancellationToken();
		const waiting = gate.acquireOperation(cancel);
		let settled = false;
		void waiting.then(
			() => (settled = true),
			() => (settled = true),
		);
		await new Promise((resolve) => setTimeout(resolve, 30));
		// A socket transition must be able to inventory the old socket without
		// an ordinary operation creating a session on it underneath.
		expect(settled).toBe(false);

		cancel.cancel();
		await expect(waiting).rejects.toThrowError(
			expect.objectContaining({ code: "cancelled" }) as unknown as Error,
		);

		transition();
		const release = await gate.acquireOperation(new CancellationToken());
		release();
	});

	it("waits by no clock: a permit given back or the waiter's cancellation wakes it", async () => {
		vi.useFakeTimers();
		try {
			const gate = new RuntimeOperationGate();
			const transition = await gate.acquireTransition(new CancellationToken());
			const cancel = new CancellationToken();
			const abandoned = gate.acquireOperation(cancel);
			const waiting = gate.acquireOperation(new CancellationToken());
			expect(vi.getTimerCount()).toBe(0);
			cancel.cancel();
			await expect(abandoned).rejects.toThrowError(
				expect.objectContaining({ code: "cancelled" }) as unknown as Error,
			);
			transition();
			(await waiting)();
		} finally {
			vi.useRealTimers();
		}
	});

	it("lets a transition wait for the operations already running", async () => {
		const gate = new RuntimeOperationGate();
		const release = await gate.acquireOperation(new CancellationToken());
		let acquired = false;
		const transition = gate
			.acquireTransition(new CancellationToken())
			.then((done) => {
				acquired = true;
				return done;
			});
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(acquired).toBe(false);
		release();
		(await transition)();
		expect(acquired).toBe(true);
	});
});
