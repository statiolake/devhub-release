/**
 * A key that waits for the keyboard to land, and how it is typed again
 * (`docs/pane-motion.md`, "A key typed after the keyboard moved is the new
 * place's"). It is typed as an input event of the web contents, which passes
 * `before-input-event` like any key, so a chord among them is still a chord.
 */

import { isFunctionKey } from "../../model/keyNotation.js";
import {
	letterOfCode,
	typesAscii,
	typesCharacter,
} from "../../model/keyPress.js";
import { SLOWEST_MOTION_MS } from "../../model/hand.js";
import { SYSTEM_CLOCK, type Clock } from "../../model/clock.js";
import {
	ELECTRON_MODIFIERS,
	electronKeyName,
} from "../../model/electronKeys.js";

/** The keys with a name `sendInputEvent` knows, by `KeyboardEvent.key`. */
const NAMED: ReadonlySet<string> = new Set([
	"Enter",
	"Tab",
	"Backspace",
	"Delete",
	"Escape",
	"ArrowUp",
	"ArrowDown",
	"ArrowLeft",
	"ArrowRight",
	"Home",
	"End",
	"PageUp",
	"PageDown",
	"Insert",
	" ",
	"Shift",
	"Control",
	"Alt",
	"Meta",
]);

function keyCodeOf(input: Electron.Input): string | undefined {
	// What the key types, where that is a key of the keyboard's: the event's `key`
	// is then the same as the person's, whatever the layout.
	if (NAMED.has(input.key) || isFunctionKey(input.key) || typesAscii(input.key))
		return electronKeyName(input.key);
	// A character the layout composed (Option+A on the Mac): the key itself.
	const letter = letterOfCode(input.code);
	if (letter !== undefined) return letter.toLowerCase();
	return /^Digit(\d)$/u.exec(input.code)?.[1];
}

/** Nothing when it is a key this cannot say (a dead key): it is then not held. */
export function inputEventsOf(
	input: Electron.Input,
): readonly Electron.KeyboardInputEvent[] | undefined {
	const keyCode = keyCodeOf(input);
	if (keyCode === undefined) return undefined;
	const modifiers: NonNullable<Electron.KeyboardInputEvent["modifiers"]> = [];
	if (input.shift) modifiers.push(ELECTRON_MODIFIERS.Shift);
	if (input.control) modifiers.push(ELECTRON_MODIFIERS.Control);
	if (input.alt) modifiers.push(ELECTRON_MODIFIERS.Alt);
	if (input.meta) modifiers.push(ELECTRON_MODIFIERS.Meta);
	if (input.isAutoRepeat) modifiers.push("isautorepeat");
	// The DOM's `KeyboardEvent.location` of the number pad.
	if (input.location === 3) modifiers.push("iskeypad");
	if (input.type === "keyUp") return [{ type: "keyUp", keyCode, modifiers }];
	const down: Electron.KeyboardInputEvent = {
		type: "keyDown",
		keyCode,
		modifiers,
	};
	// The text a key types comes as an event of its own, after the key;
	// Return's is the carriage return, by which a field breaks its line.
	const text = input.key === "Enter" ? "\r" : input.key;
	if (!typesCharacter(text) || input.control || input.meta) return [down];
	return [down, { type: "char", keyCode: text, modifiers }];
}

/**
 * How long a key waits for a placement to land, or for a key typed again to
 * come back through `before-input-event`: the slowest motion of the design
 * language.
 */
export const LANDING_BOUND_MS = SLOWEST_MOTION_MS;

export interface HeldKeysClock extends Pick<Clock, "after"> {
	/** Run `run` as a task of its own, after what this task started. */
	soon(run: () => void): void;
}

const CLOCK: HeldKeysClock = {
	after: SYSTEM_CLOCK.after,
	soon: (run) => {
		setImmediate(run);
	},
};

export interface NeverLanded {
	readonly placement: string;
	readonly sequence: number;
	readonly landed: number;
	/** How many keys waited, and went where the focus was. */
	readonly keys: number;
}

interface Held {
	readonly type: string;
	readonly key: string;
	readonly code: string;
	readonly events: readonly Electron.KeyboardInputEvent[];
}

/**
 * The keys waiting for one window's placements to land.
 *
 * A key's command that may place the keyboard after a wait of its own (a pane
 * command) is waited for from its start, until it has placed the keyboard, or
 * ended having placed nothing. A question it asks on its way (what to open in
 * the new tab) is not where it leads: the keys are the question's while it
 * stands, and once it is answered the keys after the answer wait for the
 * command as those after its key did.
 */
export class HeldKeys {
	private sent = 0;
	private there = 0;
	private placement = "";
	/** The commands begun since the last placement, not ended (`began`). */
	private running = new Set<object>();
	/**
	 * Those that go on past the bound: slow, which is no anomaly, and no longer
	 * waited for.
	 */
	private slow = new Set<object>();
	/** Those that ran as the question that has the keyboard came. */
	private asking = new Set<object>();
	private waiting: Held[] = [];
	private expecting: Held | undefined;
	private cancelBound: (() => void) | undefined;

	constructor(
		private readonly type: (event: Electron.KeyboardInputEvent) => void,
		private readonly anomaly: (said: NeverLanded) => void,
		private readonly clock: HeldKeysClock = CLOCK,
	) {}

	sequence(): number {
		return this.sent;
	}

	/**
	 * `placement`: the region it is placed on. `question`: on one that is asked of
	 * the person. Its number.
	 */
	placed(placement: string, question = false): number {
		this.sent += 1;
		this.placement = placement;
		// What was running has shown where the keyboard goes: from here the keys wait
		// for that, not for the command's end.
		if (question) {
			for (const one of [...this.running, ...this.slow]) this.asking.add(one);
			this.running = new Set();
		} else {
			this.running = this.asking;
			this.asking = new Set();
		}
		this.slow = new Set();
		this.bound();
		return this.sent;
	}

	/**
	 * A key's command that may place the keyboard has started; the returned is
	 * called when it ended.
	 */
	began(): () => void {
		const one = {};
		this.running.add(one);
		this.bound();
		return () => {
			this.asking.delete(one);
			this.slow.delete(one);
			if (this.running.delete(one)) this.flush();
		};
	}

	unsettled(): boolean {
		return !this.idle();
	}

	/** Whether `input` is taken: a placement before it has not landed. */
	hold(input: Electron.Input): boolean {
		const expecting = this.expecting;
		if (
			expecting !== undefined &&
			expecting.type === input.type &&
			expecting.key === input.key &&
			expecting.code === input.code
		) {
			// The key typed again. What it does (a command that places the keyboard) is
			// done in this task: the next one is typed after it.
			this.expecting = undefined;
			this.clock.soon(() => {
				this.flush();
			});
			return false;
		}
		if (this.idle()) return false;
		const events = inputEventsOf(input);
		if (events === undefined) return false;
		this.waiting.push({
			type: input.type,
			key: input.key,
			code: input.code,
			events,
		});
		return true;
	}

	landed(sequence: number): void {
		if (sequence <= this.there) return;
		this.there = Math.min(sequence, this.sent);
		this.flush();
	}

	/**
	 * The keys go where the focus is now (the person put it somewhere by hand), or
	 * with `drop` nowhere (the document started again).
	 */
	release(drop = false): void {
		this.there = this.sent;
		this.running.clear();
		this.slow.clear();
		if (drop) {
			this.asking.clear();
			this.waiting = [];
			this.expecting = undefined;
		}
		this.flush();
	}

	private idle(): boolean {
		return (
			this.allPlaced() &&
			this.waiting.length === 0 &&
			this.expecting === undefined
		);
	}

	private allPlaced(): boolean {
		return this.there >= this.sent && this.running.size === 0;
	}

	private bound(): void {
		this.cancelBound?.();
		this.cancelBound = this.idle()
			? undefined
			: this.clock.after(LANDING_BOUND_MS, () => {
					this.cancelBound = undefined;
					this.overdue();
				});
	}

	private overdue(): void {
		const waiting = this.waiting;
		// A placement not landed, or a key typed again that never came back: a
		// defect, said.
		if (this.there < this.sent || this.expecting !== undefined)
			this.anomaly({
				placement: this.placement,
				sequence: this.sent,
				landed: this.there,
				keys: waiting.length + (this.expecting === undefined ? 0 : 1),
			});
		this.there = this.sent;
		for (const one of this.running) this.slow.add(one);
		this.running = new Set();
		this.waiting = [];
		this.expecting = undefined;
		for (const key of waiting) for (const event of key.events) this.type(event);
	}

	private flush(): void {
		if (this.expecting === undefined && this.allPlaced()) {
			const next = this.waiting.shift();
			if (next !== undefined) {
				this.expecting = next;
				for (const event of next.events) this.type(event);
			}
		}
		this.bound();
	}
}
