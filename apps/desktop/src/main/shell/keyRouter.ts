/**
 * Main's layer of the key-binding table (`docs/keybindings.md`, "Layers,
 * outermost first"): the `global` bindings and the focused region's, resolved
 * in front of every surface.
 *
 * DevHub's own commands are mostly sequences behind Command-Q: quitting on a
 * single Command-Q next to an editor is a keypress away from losing everything.
 * `forward_prefix` (`<D-q><D-q>`) lets the key that completed it through to the
 * surface, which is what actually quits.
 *
 * What follows the arming (`ArmingListener`) is told of every end of it, for
 * whatever reason.
 */

import type {
	Binding,
	MainKeymap,
	KeyRegion,
} from "../../model/keybindings.js";
import { SELECT_ENTRY_COMMANDS } from "../../model/commands.js";
import type { Key } from "../../model/vimKeys.js";
import type { ArmingListener } from "./chordInputSource.js";

/** One key as main's layer reads it (`routedKeyOf`). */
export interface RoutedKey {
	/** None for a key that is not one (a lone modifier, a composition, a dead key). */
	readonly key: Key | undefined;
	readonly modifier: boolean;
	readonly isAutoRepeat: boolean;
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
	/**
	 * Swallow it: it continued no sequence. A mistyped sequence does nothing,
	 * rather than whatever the focused surface would have done with the key.
	 */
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
	 * An armed sequence is dropped with the old table: completing it against
	 * another one is not what the person asked for.
	 */
	setKeymap(keymap: MainKeymap): void {
		this.keymap = keymap;
		this.disarm();
	}

	/**
	 * DevHub stopped being the application in front: a key pressed in another app
	 * is not DevHub's to complete a sequence with.
	 */
	leave(): void {
		this.disarm();
	}

	/**
	 * The table changing and the application being left are the only things
	 * besides a key that do this. An armed sequence survives the keyboard moving
	 * between DevHub's own regions, which is what using the app looks like: arming
	 * over the Sidebar and completing after clicking into the Editor would
	 * otherwise be silently cancelled. There is no timeout.
	 */
	private disarm(): void {
		if (!this.isArmed()) return;
		this.pending = [];
		this.listener.disarmed();
	}

	forgetArmingForTests(): void {
		this.disarm();
	}

	isArmed(): boolean {
		return this.pending.length > 0;
	}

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
		// **A bare modifier is not a key.** Chromium delivers a `keyDown` for Shift
		// itself before the shifted key, and the surface underneath is entitled to
		// know that Shift went down.
		if (key === undefined && input.modifier) return { kind: "pass" };
		// A key with no character (a dead key, one an input method took, one Chromium
		// cannot name).
		if (key === undefined) {
			if (!this.isArmed()) return { kind: "pass" };
			this.disarm();
			return { kind: "cancelled" };
		}

		const wasArmed = this.isArmed();
		// A held-down first key is one intention, not many: held while armed, its
		// repeat would complete `<D-q><D-q>`.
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
			return wasArmed ? { kind: "cancelled" } : { kind: "pass" };
		}
		if (found.binding.command === "forward_prefix") return { kind: "forward" };
		return { kind: "run", binding: found.binding };
	}
}
