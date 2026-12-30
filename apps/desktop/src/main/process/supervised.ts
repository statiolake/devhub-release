/**
 * The one supervisor of DevHub's helper processes (`docs/process-model.md`,
 * "When a helper process dies"). A client owns what it asked of its process,
 * and says what is its own (`SupervisedOptions`).
 */

import { limitLength } from "../../model/amounts.js";
import { endedAs } from "../../model/endedWords.js";
import type { HelperServiceName } from "./helpers.js";
import { Listeners } from "../../model/listeners.js";
import { HELPER_RESTARTS, RestartBudget } from "../../model/restartBudget.js";
import { electron } from "../electron.js";
import { builtPath } from "../shell/appRoot.js";

/** A port's end that is handed to a process or a page; Electron's `MessagePortMain`. */
export type TransferablePort = object;

export interface HelperProcess<To, From> {
	/** Ports that go to the process with the message. */
	postMessage(message: To, transfer?: readonly TransferablePort[]): void;
	onMessage(listener: (message: From) => void): void;
	onExit(listener: (code: number) => void): void;
	kill(): void;
}

export type HelperLauncher<To, From> = () => HelperProcess<To, From>;

/**
 * A helper's entry, from the app's root rather than from its client's
 * module: its loader, beside main's (`scripts/build-main-bundles.mjs`).
 */
export function helperEntry(name: string): string {
	return builtPath("bundles", `${name}.js`);
}

export function utilityProcess<To, From>(
	entry: string,
	serviceName: HelperServiceName,
): HelperLauncher<To, From> {
	return () => {
		const child = electron.utilityProcess.fork(entry, [], {
			serviceName,
			// As it is now, after the login environment's import: what the programs it
			// starts run in.
			env: { ...process.env },
		});
		return {
			postMessage: (message, transfer) =>
				child.postMessage(
					message,
					transfer as Electron.MessagePortMain[] | undefined,
				),
			onMessage: (listener) =>
				child.on("message", (message: unknown) => listener(message as From)),
			onExit: (listener) => child.on("exit", listener),
			kill: () => {
				child.kill();
			},
		};
	};
}

export type ProcessEnd =
	/** `givenUp`: it was one death too many, and no other is started. */
	| { readonly how: "died"; readonly code: number; readonly givenUp: boolean }
	/** The person asked for a new one (`restart`). */
	| { readonly how: "restarted" }
	| { readonly how: "disposed" };

export interface SupervisedOptions<To, From> {
	/** As the log names it: "pty host". */
	readonly name: string;
	readonly launch: HelperLauncher<To, From>;
	/** As the log says it. */
	readonly follows: {
		readonly again: string;
		readonly givenUp: string;
	};
	/** Said before anything is asked of it. */
	readonly started?: (process: HelperProcess<To, From>) => void;
	readonly received: (message: From, process: HelperProcess<To, From>) => void;
	/** What it held is gone with it: fail or hand on that. `running` is none. */
	readonly ended: (end: ProcessEnd) => void;
	/**
	 * Without it, or while it says no, one that died is started by the next
	 * `ensure`.
	 */
	readonly startsAtOnce?: () => boolean;
	readonly log?: ((line: string) => void) | undefined;
	readonly now?: (() => number) | undefined;
}

export class SupervisedProcess<To, From> {
	readonly #options: SupervisedOptions<To, From>;
	readonly #budget = new RestartBudget(HELPER_RESTARTS);
	#running: HelperProcess<To, From> | undefined;
	#generation = 0;
	#gaveUp = false;
	#disposed = false;
	readonly #restarted = new Listeners<() => void>();
	readonly #gaveUpListeners = new Listeners<() => void>();

	constructor(options: SupervisedOptions<To, From>) {
		this.#options = options;
	}

	/** False once given up on, until `restart`, and once disposed of. */
	get available(): boolean {
		return !this.#disposed && !this.#gaveUp;
	}

	get running(): HelperProcess<To, From> | undefined {
		return this.#running;
	}

	/** A port handed out is to one of them. */
	get generation(): number {
		return this.#generation;
	}

	/** Refused when it is not `available`. */
	ensure(): HelperProcess<To, From> {
		if (this.#running !== undefined) return this.#running;
		if (!this.available)
			throw new Error(
				`the ${this.#options.name} is not started: ${this.#disposed ? "DevHub is quitting" : "it kept ending and was given up on"}`,
			);
		const started = this.#options.launch();
		this.#running = started;
		this.#generation += 1;
		started.onMessage((message) => {
			if (started === this.#running) this.#options.received(message, started);
		});
		started.onExit((code) => {
			if (started === this.#running) this.#died(code);
		});
		this.#options.started?.(started);
		return started;
	}

	#log(line: string): void {
		(this.#options.log ?? ((text: string) => console.warn(text)))(
			`[devhub] ${this.#options.name} ${line}`,
		);
	}

	#died(code: number): void {
		this.#running = undefined;
		const { follows } = this.#options;
		this.#gaveUp = !this.#budget.take((this.#options.now ?? Date.now)());
		const { restarts, windowMs } = HELPER_RESTARTS;
		this.#log(
			this.#gaveUp
				? `ended with ${endedAs({ code })}, ${String(restarts + 1)} times in ${limitLength(windowMs, "en")}; ${follows.givenUp}`
				: `ended with ${endedAs({ code })}; ${follows.again}`,
		);
		this.#options.ended({ how: "died", code, givenUp: this.#gaveUp });
		if (this.#gaveUp) {
			this.#gaveUpListeners.tell();
			return;
		}
		if (this.#options.startsAtOnce?.() === true) this.ensure();
		this.#restarted.tell();
	}

	/** One that died is started again, or will be by the next thing asked of it. */
	onRestarted(listener: () => void): () => void {
		return this.#restarted.add(listener);
	}

	/** Told as it is given up on, or now if it already was. */
	onGaveUp(listener: () => void): () => void {
		const off = this.#gaveUpListeners.add(listener);
		if (this.#gaveUp) listener();
		return off;
	}

	/**
	 * The person asked for a new one: the deaths there were are forgotten, so that
	 * one given up on is `available` again. The next `ensure` starts it.
	 */
	restart(): void {
		if (this.#disposed) return;
		this.#budget.reset();
		this.#gaveUp = false;
		if (this.#running === undefined) return;
		this.#log("restarted on request");
		this.#end({ how: "restarted" });
	}

	dispose(): void {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#end({ how: "disposed" });
	}

	#end(end: ProcessEnd): void {
		const ending = this.#running;
		this.#running = undefined;
		this.#options.ended(end);
		ending?.kill();
	}
}
