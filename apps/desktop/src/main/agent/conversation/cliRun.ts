/**
 * Whether a conversation's CLI is running: the one account of it, for a CLI
 * DevHub stopped as idle and for one whose program ended alike ("Asleep" in
 * `conversation.ts`).
 *
 * The journal says it: a line that says the CLI stopped or ended (`ended`),
 * and any other line after it, which only a CLI writes (`printed`). Ahead of
 * the journal stand what DevHub itself began and is not over: stopping it
 * (`stopping`) and starting it again (`starting`).
 */

/** A promise, and what settles it. */
interface Awaited {
	readonly promise: Promise<void>;
	readonly resolve: () => void;
}

function awaited(): Awaited {
	let resolve = () => {};
	const promise = new Promise<void>((done) => (resolve = done));
	return { promise, resolve };
}

export class CliRun {
	/** The CLI is being stopped to sleep, or none is running. */
	#down: "stopping" | "stopped" | undefined;
	/** Settles once the CLI being stopped is, or nothing will say so any more. */
	#stopping: Awaited | undefined;
	/** The CLI is being started again: settles once it is ready. */
	#starting: Promise<void> | undefined;
	/** The host is over, and none is in its place yet. */
	#hostless: Awaited | undefined;

	/** The CLI is running, and nobody is stopping it or starting it again. */
	get up(): boolean {
		return this.#down === undefined && this.#starting === undefined;
	}

	/** No CLI is running, or it is being stopped. */
	get down(): boolean {
		return this.#down !== undefined;
	}

	/** No CLI is running. */
	get stopped(): boolean {
		return this.#down === "stopped";
	}

	/** No CLI is running, and nobody is starting it yet. */
	get asleep(): boolean {
		return this.stopped && this.#starting === undefined;
	}

	/** A start under way: settles once the CLI is ready, or did not start. */
	get start(): Promise<void> | undefined {
		return this.#starting;
	}

	/** DevHub is stopping it, until `ended`, `notStopped` or `unfollowed`. */
	stopping(): void {
		this.#down = "stopping";
		this.#stopping = awaited();
	}

	/** It was not stopped after all: it runs on. */
	notStopped(): void {
		this.#down = undefined;
		this.#stopping?.resolve();
	}

	/** The journal says it stopped, or its program ended. */
	ended(): void {
		this.#down = "stopped";
	}

	/** Whoever waits for a stop to be over (`stopOver`) may go on. */
	stopSettled(): void {
		this.#stopping?.resolve();
	}

	/** The journal has a line of a CLI's. */
	printed(): void {
		if (this.stopped) this.#down = undefined;
	}

	/** A stop under way is over: before that, the host takes no start. */
	async stopOver(): Promise<void> {
		await this.#stopping?.promise;
	}

	/** It is being started again until `ready` settles; `over` is called then. */
	starting(ready: Promise<void>, over: () => void): void {
		this.#starting = ready.finally(() => {
			this.#starting = undefined;
			over();
		});
		this.#starting.catch(() => undefined);
	}

	/** The host is over with all it wrote read: there is nothing to follow. */
	hostOver(): void {
		this.#hostless = awaited();
	}

	/** A host is in its place, or nothing will follow one again. */
	hostSettled(): void {
		this.#hostless?.resolve();
	}

	/** Settles once there is a host to follow, or nothing to follow it. */
	async hosted(): Promise<void> {
		await this.#hostless?.promise;
		this.#hostless = undefined;
	}
}
