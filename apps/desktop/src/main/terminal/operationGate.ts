import type { CancellationToken } from "./ports.js";

/**
 * Read/write exclusion for the one terminal owner, so a socket change takes
 * stock of the old socket with nothing made on it underneath. An ordinary
 * operation holds a shared permit; a socket change holds it exclusively, once
 * those under way are over.
 */
export class RuntimeOperationGate {
	private transitionActive = false;
	private activeOperations = 0;
	private readonly waiters = new Set<() => void>();

	private wake(): void {
		for (const waiter of [...this.waiters]) waiter();
	}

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

	acquireOperation(cancel: CancellationToken): Promise<() => void> {
		return this.acquire(
			cancel,
			() => !this.transitionActive,
			(held) => {
				this.activeOperations += held ? 1 : -1;
			},
		);
	}

	acquireTransition(cancel: CancellationToken): Promise<() => void> {
		return this.acquire(
			cancel,
			() => !this.transitionActive && this.activeOperations === 0,
			(held) => {
				this.transitionActive = held;
			},
		);
	}

	/** A permit, once `free`; `hold` keeps count of it. */
	private async acquire(
		cancel: CancellationToken,
		free: () => boolean,
		hold: (held: boolean) => void,
	): Promise<() => void> {
		for (;;) {
			cancel.check();
			if (free()) {
				hold(true);
				let released = false;
				return () => {
					if (released) return;
					released = true;
					hold(false);
					this.wake();
				};
			}
			await this.wait(cancel);
		}
	}
}
