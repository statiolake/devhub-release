/**
 * The one supervisor of DevHub's helper processes: the utility processes
 * main keeps for work that would hold its own thread. The pty host
 * (`ptyHost/client.ts`), the conversation engine (`agentEngine/client.ts`)
 * and the process host (`processHost/client.ts`) are each a protocol of
 * their own over one of these.
 *
 * It owns the process: starting it, hearing it, its death, starting it
 * again, giving it up, and ending it. A client owns what it asked of it, and
 * says what is its own (`SupervisedOptions`): what a new one is told, what
 * happens to what the one that is gone held, and when one that died is
 * started again — at once, while there is work for it, or by the next thing
 * asked of it.
 *
 * **Giving up.** A process that dies more often than `HELPER_RESTARTS` lets
 * it is not started again: `available` is false, and `onGaveUp` is told.
 * What DevHub does without it is its client's (run its work in main, or
 * refuse it), and so is saying so where the person looks. `restart` is the
 * way back: it forgets the deaths there were.
 *
 * Only a death counts. The exit of one that was restarted or disposed of
 * here is not news: it is not the process running any more.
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

/** A helper process as its client talks to it: Electron's utility process, in DevHub. */
export interface HelperProcess<To, From> {
	/** `transfer`: ports that go to the process with the message. */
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

/** `entry` as an Electron utility process. */
export function utilityProcess<To, From>(
	entry: string,
	serviceName: HelperServiceName,
): HelperLauncher<To, From> {
	return () => {
		const child = electron.utilityProcess.fork(entry, [], {
			serviceName,
			// Main's environment as it is now, after the login environment's
			// import: what the programs it starts run in.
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

/** How a process ended: by itself, or because it was asked to. */
export type ProcessEnd =
	/** `givenUp`: it was one death too many, and no other is started. */
	| { readonly how: "died"; readonly code: number; readonly givenUp: boolean }
	/** The person asked for a new one (`restart`). */
	| { readonly how: "restarted" }
	/** DevHub quits. */
	| { readonly how: "disposed" };

export interface SupervisedOptions<To, From> {
	/** What it is, as the log names it: "pty host". */
	readonly name: string;
	readonly launch: HelperLauncher<To, From>;
	/** What follows a death, as the log says it. */
	readonly follows: {
		/** It is started again. */
		readonly again: string;
		/** It is given up on. */
		readonly givenUp: string;
	};
	/** A new one is running: what it is told before anything is asked of it. */
	readonly started?: (process: HelperProcess<To, From>) => void;
	/** The one running said something. */
	readonly received: (message: From, process: HelperProcess<To, From>) => void;
	/** It is gone (`running` is none), and what it held with it: fail or hand on that. */
	readonly ended: (end: ProcessEnd) => void;
	/**
	 * Whether one that died is started again at once. Without it, or while it
	 * says no, the next `ensure` starts it.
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

	/** Whether anything can be asked of it: false once given up on, until `restart`, and once disposed of. */
	get available(): boolean {
		return !this.#disposed && !this.#gaveUp;
	}

	/** The one running, if one is. */
	get running(): HelperProcess<To, From> | undefined {
		return this.#running;
	}

	/** The number of the last one started: a port handed out is to one of them. */
	get generation(): number {
		return this.#generation;
	}

	/** The one running, started if none is. Refused when it is not `available`. */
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

	/** It is given up on: told as it is, or now if it already was. */
	onGaveUp(listener: () => void): () => void {
		const off = this.#gaveUpListeners.add(listener);
		if (this.#gaveUp) listener();
		return off;
	}

	/**
	 * The person asked for a new one: the one running ends, and the deaths
	 * there were are forgotten, so that one given up on is `available` again.
	 * The next `ensure` starts it.
	 */
	restart(): void {
		if (this.#disposed) return;
		this.#budget.reset();
		this.#gaveUp = false;
		if (this.#running === undefined) return;
		this.#log("restarted on request");
		this.#end({ how: "restarted" });
	}

	/** Quit: it goes, and none is started again. Once. */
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
