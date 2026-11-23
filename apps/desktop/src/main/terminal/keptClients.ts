/**
 * The terminals DevHub keeps attached whatever is on screen.
 *
 * A Workspace's terminal used to be attached by its page: the first time it
 * was shown its page was made, and with it a tmux control client, and both
 * were kept until the Workspace closed. So what ran depended on what had
 * been looked at — twenty Issues' Workspaces glanced at once each were twenty
 * clients, one never shown none — and nothing about that was predictable.
 *
 * Here main says which surfaces are wanted — every open Workspace's terminal
 * — and each gets one pooled client in the pty host, started with no page
 * and kept for as long as it is wanted (`ptyHost/host.ts`). A page that shows
 * one is handed that client with the whole picture; a page that goes lets go
 * of it and nothing else. A client that ends — its session ended, the pty
 * host was restarted — is started again while it is still wanted, as a
 * Workspace's terminal page reattached by itself (`reattachOnExit`).
 */

import type { TerminalSize } from "../../ipc/terminal.js";
import type { PtyPlan } from "./pty.js";
import type { TerminalTarget } from "./ports.js";

/** Where a client is started with no page: the page resizes it when it shows it. */
const UNSHOWN_SIZE: TerminalSize = {
	cols: 120,
	rows: 40,
	pixelWidth: 0,
	pixelHeight: 0,
};

/** The first retry of a client that would not start, and the longest wait. */
const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 60_000;

export interface KeptClientsOptions {
	readonly resolve: (surfaceKey: string) => TerminalTarget | undefined;
	readonly warm: (
		target: TerminalTarget,
		surfaceKey: string,
		size: TerminalSize,
	) => Promise<{ readonly pool: string; readonly plan: PtyPlan }>;
	readonly cool: (pool: string) => void;
	readonly log?: (line: string) => void;
	readonly setTimer?: (run: () => void, ms: number) => () => void;
}

interface Kept {
	pool: string | undefined;
	plan: PtyPlan | undefined;
	starting: boolean;
	retryMs: number;
	cancelRetry: (() => void) | undefined;
}

export class KeptClients {
	readonly #options: KeptClientsOptions;
	readonly #kept = new Map<string, Kept>();
	#disposed = false;

	constructor(options: KeptClientsOptions) {
		this.#options = options;
	}

	get size(): number {
		return this.#kept.size;
	}

	/** These surfaces, and no others, have a client from now on. */
	keep(surfaceKeys: readonly string[]): void {
		if (this.#disposed) return;
		const wanted = new Set(surfaceKeys);
		for (const [key, kept] of [...this.#kept]) {
			if (wanted.has(key)) continue;
			this.#kept.delete(key);
			this.#letGo(kept);
		}
		for (const key of wanted) {
			if (this.#kept.has(key)) continue;
			const kept: Kept = {
				pool: undefined,
				plan: undefined,
				starting: false,
				retryMs: RETRY_FIRST_MS,
				cancelRetry: undefined,
			};
			this.#kept.set(key, kept);
			this.#start(key, kept);
		}
	}

	/**
	 * A pooled client ended (`"*"`: every one, the pty host went). One still
	 * wanted is started again.
	 */
	ended(pool: string): void {
		for (const [key, kept] of this.#kept) {
			if (pool !== "*" && kept.pool !== pool) continue;
			kept.plan?.ended();
			kept.plan = undefined;
			kept.pool = undefined;
			if (!kept.starting) this.#retry(key, kept, true);
		}
	}

	dispose(): void {
		this.#disposed = true;
		for (const kept of this.#kept.values()) this.#letGo(kept);
		this.#kept.clear();
	}

	#letGo(kept: Kept): void {
		kept.cancelRetry?.();
		kept.cancelRetry = undefined;
		if (kept.pool !== undefined) this.#options.cool(kept.pool);
		kept.plan?.ended();
		kept.plan = undefined;
		kept.pool = undefined;
	}

	#start(key: string, kept: Kept): void {
		let target: TerminalTarget | undefined;
		try {
			target = this.#options.resolve(key);
		} catch {
			target = undefined;
		}
		// Not resolvable now (closing, or not in the model yet): the next
		// `keep` that still wants it, or the retry, asks again.
		if (target === undefined) {
			this.#retry(key, kept);
			return;
		}
		kept.starting = true;
		this.#options.warm(target, key, UNSHOWN_SIZE).then(
			({ pool, plan }) => {
				kept.starting = false;
				if (this.#kept.get(key) !== kept || this.#disposed) {
					this.#options.cool(pool);
					plan.ended();
					return;
				}
				kept.pool = pool;
				kept.plan = plan;
				kept.retryMs = RETRY_FIRST_MS;
			},
			(failure: unknown) => {
				kept.starting = false;
				if (this.#kept.get(key) !== kept || this.#disposed) return;
				this.#options.log?.(
					`[devhub] terminal ${key} could not be kept attached: ${failure instanceof Error ? failure.message : String(failure)}`,
				);
				this.#retry(key, kept);
			},
		);
	}

	#retry(key: string, kept: Kept, soon = false): void {
		if (this.#disposed || this.#kept.get(key) !== kept) return;
		kept.cancelRetry?.();
		const wait = soon ? RETRY_FIRST_MS / 4 : kept.retryMs;
		if (!soon) kept.retryMs = Math.min(kept.retryMs * 2, RETRY_MAX_MS);
		const setTimer =
			this.#options.setTimer ??
			((run, ms) => {
				const timer = setTimeout(run, ms);
				timer.unref?.();
				return () => clearTimeout(timer);
			});
		kept.cancelRetry = setTimer(() => {
			kept.cancelRetry = undefined;
			if (this.#kept.get(key) === kept && kept.pool === undefined)
				this.#start(key, kept);
		}, wait);
	}
}
