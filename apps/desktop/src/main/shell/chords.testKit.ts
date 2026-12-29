import { type KeySurface } from "./keySurface.js";
import { type DocumentRegion } from "./keySurface.js";
/** What a command is resolved on (`CommandGround`), for tests with a model. */

import type { KeyStroke } from "./chords.js";
import { drawnSidebar } from "../../model/drawnOrder.js";
import type { AppModel } from "../../model/appModel.js";
import type { CommandGround } from "./chords.js";

/**
 * `model` as it is now, git having answered about none of its folders, the
 * keys in the Sidebar, nothing closed; `known` is what the test says main's
 * other parts know.
 */
export function groundOf(
	model: AppModel,
	known: Partial<Omit<CommandGround, "model" | "sidebar">> = {},
): CommandGround {
	const facts = {
		repositoryOf: () => undefined,
		directOf: () => false,
		silent: () => false,
		recentlyClosed: 0,
		browser: undefined,
		keysInPanes: false,
		...known,
	};
	return {
		...facts,
		model,
		sidebar: drawnSidebar(model.snapshot(), facts.repositoryOf, facts.directOf),
	};
}

/** A whole `KeyStroke`: a test names what its case is about. */
export const aKeyStroke = (over: Partial<KeyStroke> = {}): KeyStroke => ({
	key: "T",
	code: "KeyT",
	command: true,
	control: false,
	option: false,
	shift: false,
	isAutoRepeat: false,
	...over,
});

export function keyDown(
	key: string,
	code: string,
	overrides: Partial<Electron.Input> = {},
): Electron.Input {
	return {
		type: "keyDown",
		key,
		code,
		isAutoRepeat: false,
		isComposing: false,
		shift: false,
		control: false,
		alt: false,
		meta: false,
		location: 0,
		modifiers: [],
		...overrides,
	};
}

export const region = (name: DocumentRegion): KeySurface => ({ region: name });
