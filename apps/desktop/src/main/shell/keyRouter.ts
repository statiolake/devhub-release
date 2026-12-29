/**
 * Main's layer of the key-binding table (`model/keybindings.ts`,
 * `docs/keybindings.md`): the `global` bindings and the focused region's,
 * resolved in front of every surface.
 *
 * This is the table's first layer. DevHub's surfaces are whole applications
 * in their own right — the Editor, a terminal, a web page — and they want
 * their own keys, so DevHub's own commands are mostly two-key sequences
 * behind Command-Q (`<D-q>…`): quitting on a single Command-Q next to an
 * editor is a keypress away from losing everything. `forward_prefix`
 * (`<D-q><D-q>`) lets the key that completed it through to the surface, which
 * is what actually quits.
 *
 * A key that begins a binding's sequence and does not complete it arms the
 * layer: the next keys belong to the sequence until it completes (`run`),
 * or a key continues no binding (`cancelled`: the sequence is abandoned and
 * that key goes nowhere, so a mistyped sequence does nothing rather than
 * whatever the focused surface would have done with the key).
 *
 * Outside an armed sequence this router never invents a key event, and a key
 * no binding claims travels on as it always did (`pass`).
 *
 * It says the keys an armed sequence has so far and when it stops being armed
 * (`ArmingListener`), every time and for every reason, because two things
 * outside it follow the arming exactly: the input source, which is
 * ASCII-capable for as long as a sequence is armed (`chordInputSource.ts`),
 * and what the window says of it (`setArmingObserver`).
 */

import type {
	Binding,
	MainKeymap,
	KeyRegion,
} from "../../model/keybindings.js";
import { SELECT_ENTRY_COMMANDS } from "../../model/commands.js";
import type { Key } from "../../model/vimKeys.js";
import type { ArmingListener } from "./chordInputSource.js";

/** One key as main's layer reads it (`keyboard.ts`, `model/vimKeys.ts`' `readKey`). */
export interface RoutedKey {
	/** The key, or none for a key that is not one (a lone modifier, a composition, a dead key). */
	readonly key: Key | undefined;
	/** It is a modifier going down on its own: it neither continues nor ends a sequence. */
	readonly modifier: boolean;
	readonly isAutoRepeat: boolean;
	/** Where the keyboard is: a region of the window's document, or none (another page). */
	readonly region: KeyRegion | undefined;
}

export type RouteDecision =
	/** Swallow it: it must never reach a surface. */
	| { readonly kind: "consume" }
	/** Swallow it, and wait for the next key of a sequence. */
	| { readonly kind: "armed" }
	/** Let it through: the binding it completed is `forward_prefix`. */
	| { readonly kind: "forward" }
	/** Swallow it, and run this binding. */
	| { readonly kind: "run"; readonly binding: Binding }
	/** Swallow it: it continued no sequence, so the sequence is abandoned. */
	| { readonly kind: "cancelled" }
	/** Leave it entirely alone. */
	| { readonly kind: "pass" };

export class KeyRouter {
	private pending: Key[] = [];
	private keymap: MainKeymap;

	constructor(
		keymap: MainKeymap,
		private readonly listener: ArmingListener,
	) {
		this.keymap = keymap;
	}

	/**
	 * Adopt a new table, because the configuration file changed.
	 *
	 * An armed sequence is dropped with it: the person armed against the
	 * table that was in effect a moment ago, and completing it against a
	 * different one is not what they asked for.
	 */
	setKeymap(keymap: MainKeymap): void {
		this.keymap = keymap;
		this.disarm();
	}

	/**
	 * Forget an armed sequence, because DevHub stopped being the application
	 * in front: a key pressed in another app is not DevHub's to complete it.
	 */
	leave(): void {
		this.disarm();
	}

	/**
	 * Forget an armed sequence.
	 *
	 * The table changing and the application being left (`leave`) are the
	 * only things besides a key that do this, and neither is a *focus* rule:
	 * an armed sequence deliberately survives the keyboard moving between
	 * DevHub's own regions. A focus move between them is the ordinary case,
	 * and arming over the sidebar and completing after clicking into the
	 * Editor would otherwise be a sequence silently cancelled. The queue is
	 * one queue for the whole application; the region of each key decides
	 * which region's bindings it can complete. There is no timeout.
	 */
	private disarm(): void {
		if (this.pending.length === 0) return;
		this.pending = [];
		this.listener.disarmed();
	}

	/** For tests only: start the next case with nothing armed. */
	forgetArmingForTests(): void {
		this.disarm();
	}

	isArmed(): boolean {
		return this.pending.length > 0;
	}

	/** The digits that, typed after `keys`, select the row of the Sidebar they number. */
	private digits(
		keys: readonly Key[],
		region: KeyRegion | undefined,
	): readonly number[] {
		return SELECT_ENTRY_COMMANDS.flatMap(({ id, ordinal }) => {
			const next = this.keymap.lookup([...keys, String(ordinal)], region);
			return next.kind === "binding" && next.binding.command === id
				? [ordinal!]
				: [];
		});
	}

	route(input: RoutedKey): RouteDecision {
		const key = input.key;
		// **A bare modifier is not a key.** Chromium delivers a `keyDown` for
		// Shift itself before the shifted key; it neither continues nor
		// cancels a sequence, and the surface underneath is entitled to know
		// that Shift went down.
		if (key === undefined && input.modifier) return { kind: "pass" };
		// A key with no character (a dead key, one an input method took,
		// one Chromium cannot name) continues nothing: armed, it ends the
		// sequence and is swallowed like any key that completes nothing.
		if (key === undefined) {
			if (this.pending.length === 0) return { kind: "pass" };
			this.disarm();
			return { kind: "cancelled" };
		}

		const wasArmed = this.pending.length > 0;
		// A held-down first key is one intention, not many: holding it must
		// not arm and fire in the same press.
		// (Held while armed, its repeat would complete `<D-q><D-q>`.)
		if (
			input.isAutoRepeat &&
			this.keymap.lookup([key], input.region).kind === "prefix"
		) {
			this.disarm();
			return { kind: "consume" };
		}
		const keys = [...this.pending, key];
		const found = this.keymap.lookup(keys, input.region);
		if (found.kind === "prefix") {
			this.pending = keys;
			this.listener.armed(keys, this.digits(keys, input.region));
			return { kind: "armed" };
		}
		this.disarm();
		if (found.kind === "none") {
			// Once armed the keyboard belongs to the sequence: a key that
			// continues nothing abandons it and goes nowhere.
			return wasArmed ? { kind: "cancelled" } : { kind: "pass" };
		}
		if (found.binding.command === "forward_prefix") return { kind: "forward" };
		return { kind: "run", binding: found.binding };
	}
}
