/**
 * A key that waits for the keyboard to land, and how it is typed again.
 *
 * Main places the keyboard (`ShellWindow.focusSurface`) and the document
 * puts its focus there a little later: after the message, and after the
 * region it names is drawn. A key typed in between would go to whatever
 * held the focus before, the pane the person just left, or to nothing. So
 * such a key is taken (`ShellWindow.holdKey`) and typed again, in order,
 * once the document says the placement landed (`keyboardLanded`): as an
 * input event of the web contents, which passes `before-input-event` like
 * any key, so a chord among them is still a chord.
 *
 * A key under an input method's composition never passes
 * `before-input-event` (`keyboard.ts`), so it is not held: it goes where
 * the focus is, as it did.
 */

const NAMED: Readonly<Record<string, string>> = {
	Enter: "Enter",
	Tab: "Tab",
	Backspace: "Backspace",
	Delete: "Delete",
	Escape: "Escape",
	ArrowUp: "Up",
	ArrowDown: "Down",
	ArrowLeft: "Left",
	ArrowRight: "Right",
	Home: "Home",
	End: "End",
	PageUp: "PageUp",
	PageDown: "PageDown",
	Insert: "Insert",
	" ": "Space",
	Shift: "Shift",
	Control: "Control",
	Alt: "Alt",
	Meta: "Meta",
};

/** The key's name as `sendInputEvent` reads one, or nothing it can say. */
function keyCodeOf(input: Electron.Input): string | undefined {
	const named = NAMED[input.key];
	if (named !== undefined) return named;
	if (/^F\d{1,2}$/u.test(input.key)) return input.key;
	// What the key types, where that is a key of the keyboard's: the
	// event's `key` is then the same as the person's, whatever the layout.
	if (/^[\x21-\x7e]$/u.test(input.key)) return input.key;
	// A character the layout composed (Option+A on the Mac): the key itself.
	const letter = /^Key([A-Z])$/u.exec(input.code)?.[1];
	if (letter !== undefined) return letter.toLowerCase();
	return /^Digit(\d)$/u.exec(input.code)?.[1];
}

/**
 * The input events that type `input` again, or nothing when it is a key
 * this cannot say (it is then not held).
 */
export function inputEventsOf(
	input: Electron.Input,
): readonly Electron.KeyboardInputEvent[] | undefined {
	const keyCode = keyCodeOf(input);
	if (keyCode === undefined) return undefined;
	const modifiers: NonNullable<Electron.KeyboardInputEvent["modifiers"]> = [];
	if (input.shift) modifiers.push("shift");
	if (input.control) modifiers.push("control");
	if (input.alt) modifiers.push("alt");
	if (input.meta) modifiers.push("meta");
	if (input.isAutoRepeat) modifiers.push("isautorepeat");
	// The DOM's `KeyboardEvent.location` of the number pad.
	if (input.location === 3) modifiers.push("iskeypad");
	if (input.type === "keyUp") return [{ type: "keyUp", keyCode, modifiers }];
	const down: Electron.KeyboardInputEvent = {
		type: "keyDown",
		keyCode,
		modifiers,
	};
	// The text a key types comes as an event of its own, after the key.
	if ([...input.key].length !== 1 || input.control || input.meta) return [down];
	return [down, { type: "char", keyCode: input.key, modifiers }];
}

/**
 * How long a key waits for a placement to land, or for a key typed again
 * to come back through `before-input-event`: the slowest motion of the
 * design language (`--motion-slower`, `tokens.css`). A wait longer than a
 * motion is not a wait any more but a keyboard that does not answer, so
 * past it the keys go where the focus is and the anomaly is said.
 */
export const LANDING_BOUND_MS = 320;

/** The timers this waits on; a test's own. */
export interface HeldKeysClock {
	/** Run `run` after `ms`; the cancelling. */
	after(ms: number, run: () => void): () => void;
	/** Run `run` as a task of its own, after what this task started. */
	soon(run: () => void): void;
}

const CLOCK: HeldKeysClock = {
	after: (ms, run) => {
		const timer = setTimeout(run, ms);
		return () => {
			clearTimeout(timer);
		};
	},
	soon: (run) => {
		setImmediate(run);
	},
};

/** A placement that did not land within the bound, as it is said. */
export interface NeverLanded {
	/** The region the keyboard was placed on, as the document was told. */
	readonly placement: string;
	readonly sequence: number;
	/** The newest placement the document said had landed. */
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
 * The rule is one: a key is delivered only after every placement before
 * it has landed. `placed` begins a wait (a placement on another region
 * was sent) and `landed` ends the waits up to that placement. A key's
 * command that may place the keyboard after a wait of its own (a pane
 * command) says so as it starts (`began`): the keys after it wait until
 * it has placed the keyboard, or ended having placed nothing. The keys
 * held are typed again one at a time: each passes `before-input-event`
 * (`hold` knows it again) and may itself be such a command (a second
 * split), so the next is typed only after it was run, in a task of its
 * own, and waits behind what it began. A key typed meanwhile waits behind
 * those already waiting.
 *
 * `release` ends the waits (the person put the focus somewhere by hand;
 * the document started again, with `drop`). A wait past
 * `LANDING_BOUND_MS` ends itself: the keys go where the focus is, in
 * order, and `anomaly` is told. A command that goes on past it without
 * placing anything is not one: the keys go where the focus is, as they
 * would have, and nothing is said.
 */
export class HeldKeys {
	private sent = 0;
	private there = 0;
	private placement = "";
	/** The commands begun since the last placement, not ended (`began`). */
	private running = 0;
	/** Counted up by each placement: a command begun before it is not waited for. */
	private generation = 0;
	private waiting: Held[] = [];
	/** The key typed again, until it comes through `hold`. */
	private expecting: Held | undefined;
	private cancelBound: (() => void) | undefined;

	constructor(
		private readonly type: (event: Electron.KeyboardInputEvent) => void,
		private readonly anomaly: (said: NeverLanded) => void,
		private readonly clock: HeldKeysClock = CLOCK,
	) {}

	/** The newest placement's number, as the document is told it. */
	sequence(): number {
		return this.sent;
	}

	/** A placement on another region (`placement`) is being sent: its number. */
	placed(placement: string): number {
		this.sent += 1;
		this.placement = placement;
		// What was running has shown where the keyboard goes: from here
		// the keys wait for that, not for the command's end.
		this.generation += 1;
		this.running = 0;
		this.bound();
		return this.sent;
	}

	/**
	 * A key's command that may place the keyboard has started; the
	 * returned is called when it ended.
	 */
	began(): () => void {
		const generation = this.generation;
		this.running += 1;
		this.bound();
		return () => {
			if (generation !== this.generation) return;
			this.running -= 1;
			this.flush();
		};
	}

	/** Take `input` if a placement before it has not landed. */
	hold(input: Electron.Input): boolean {
		const expecting = this.expecting;
		if (
			expecting !== undefined &&
			expecting.type === input.type &&
			expecting.key === input.key &&
			expecting.code === input.code
		) {
			// The key typed again, on its way to what has the focus now. What
			// it does there (a command that places the keyboard) is done in
			// this task: the next one is typed after it.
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

	/** The document's focus is where placement `sequence` put it. */
	landed(sequence: number): void {
		if (sequence <= this.there) return;
		this.there = Math.min(sequence, this.sent);
		this.flush();
	}

	/** The keys go where the focus is now, or (`drop`) nowhere. */
	release(drop = false): void {
		this.there = this.sent;
		this.generation += 1;
		this.running = 0;
		if (drop) {
			this.waiting = [];
			this.expecting = undefined;
		}
		this.flush();
	}

	private idle(): boolean {
		return (
			this.there >= this.sent &&
			this.running === 0 &&
			this.waiting.length === 0 &&
			this.expecting === undefined
		);
	}

	/** The bound runs from now while anything waits, and not otherwise. */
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
		// A placement not landed, or a key typed again that never came
		// back: a defect, said. A command still running is only slow.
		if (this.there < this.sent || this.expecting !== undefined)
			this.anomaly({
				placement: this.placement,
				sequence: this.sent,
				landed: this.there,
				keys: waiting.length + (this.expecting === undefined ? 0 : 1),
			});
		this.there = this.sent;
		this.generation += 1;
		this.running = 0;
		this.waiting = [];
		this.expecting = undefined;
		for (const key of waiting) for (const event of key.events) this.type(event);
	}

	/** Type the next waiting key again, if every placement has landed. */
	private flush(): void {
		if (
			this.expecting === undefined &&
			this.running === 0 &&
			this.there >= this.sent
		) {
			const next = this.waiting.shift();
			if (next !== undefined) {
				this.expecting = next;
				for (const event of next.events) this.type(event);
			}
		}
		this.bound();
	}
}
