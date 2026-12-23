/**
 * The keys DevHub is running on: the settings' own (`[[keybindings]]`) over
 * the defaults, and what is read off them. One object, whose table is
 * another one after a change of the settings (`apply`).
 *
 * A `[[keybindings]]` entry that would not validate never gets here: the
 * settings leave it out (`runningSettings.ts`), which is why `MainKeymap`
 * can skip a bad entry rather than having an opinion about it.
 */

import { hostPlatform } from "../../model/keyNotation.js";
import {
	type Binding,
	keysByLine,
	type KeysByLine,
	MainKeymap,
	toPressFirst,
} from "../../model/keybindings.js";
import { setKeymap } from "./keyboard.js";
import type { SettingsReader } from "./runningSettings.js";

export class RunningKeymap {
	readonly #settings: SettingsReader;
	#keymap: MainKeymap;
	#keysByLine: KeysByLine;

	constructor(settings: SettingsReader) {
		this.#settings = settings;
		this.#keymap = this.#asSet();
		this.#keysByLine = keysByLine(toPressFirst(this.#keymap.bindings));
	}

	/** The table main's own keys resolve in (`model/keybindings.ts`). */
	get main(): MainKeymap {
		return this.#keymap;
	}

	get bindings(): readonly Binding[] {
		return this.#keymap.bindings;
	}

	/** The keys by the line each runs: what every key hint of a page reads. */
	get keysByLine(): KeysByLine {
		return this.#keysByLine;
	}

	/** Take the keys the settings have now, and have the window's keys resolved in them. */
	apply(): void {
		this.#keymap = this.#asSet();
		this.#keysByLine = keysByLine(toPressFirst(this.#keymap.bindings));
		setKeymap(this.#keymap);
	}

	#asSet(): MainKeymap {
		return new MainKeymap(this.#settings.config.keybindings, hostPlatform());
	}
}
