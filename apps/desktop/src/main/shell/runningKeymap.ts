/**
 * The keys DevHub is running on: the settings' own over the defaults, and what
 * is read off them.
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
	#now: { readonly keymap: MainKeymap; readonly keysByLine: KeysByLine };

	constructor(settings: SettingsReader) {
		this.#settings = settings;
		this.#now = this.#asSet();
	}

	get main(): MainKeymap {
		return this.#now.keymap;
	}

	get bindings(): readonly Binding[] {
		return this.#now.keymap.bindings;
	}

	get keysByLine(): KeysByLine {
		return this.#now.keysByLine;
	}

	apply(): void {
		this.#now = this.#asSet();
		setKeymap(this.#now.keymap);
	}

	#asSet() {
		const keymap = new MainKeymap(
			this.#settings.config.keybindings,
			hostPlatform(),
		);
		return { keymap, keysByLine: keysByLine(toPressFirst(keymap.bindings)) };
	}
}
