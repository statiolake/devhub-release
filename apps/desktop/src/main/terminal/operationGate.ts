/**
 * Whether an operation may act on the tmux socket now: a socket change
 * excludes every other, and waits for those under way.
 */

import type { CancellationToken } from "./ports.js";

/**
 * Logical read/write exclusion for the one terminal owner.
 *
 * An ordinary operation holds a shared permit; a socket transition holds it
 * exclusively. A waiter is woken by a permit given back and by its own
 * cancellation, so an abandoned operation stops waiting at once.
 */
export class RuntimeOperationGate {
	private transitionActive = false;
	private activeOperations = 0;
	private readonly waiters = new Set<() => void>();

	private wake(): void {
		for (const waiter of [...this.waiters]) waiter();
	}

	/** Until a permit is given back, or the operation waiting is abandoned. */
	private async wait(cancel: CancellationToken): Promise<void> {
		await new Promise<void>((resolve) => {
			const woken = () => {
				this.waiters.delete(woken);
				unlisten();
				resolve();
			};
			this.waiters.add(woken);
			const unlisten = cancel.onCancelled(woken);
		});
		cancel.check();
	}

	async acquireOperation(cancel: CancellationToken): Promise<() => void> {
		for (;;) {
			cancel.check();
			if (!this.transitionActive) {
				this.activeOperations += 1;
				let released = false;
				return () => {
					if (released) return;
					released = true;
					this.activeOperations -= 1;
					this.wake();
				};
			}
			await this.wait(cancel);
		}
	}

	async acquireTransition(cancel: CancellationToken): Promise<() => void> {
		for (;;) {
			cancel.check();
			if (!this.transitionActive && this.activeOperations === 0) {
				this.transitionActive = true;
				let released = false;
				return () => {
					if (released) return;
					released = true;
					this.transitionActive = false;
					this.wake();
				};
			}
			await this.wait(cancel);
		}
	}
}
