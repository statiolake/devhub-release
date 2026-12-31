import { type KeySurface } from "./keySurface.js";
import { type DocumentRegion } from "./keySurface.js";

import { readKey, type KeyInput } from "../../model/vimKeys.js";
import { drawnSidebar } from "../../model/drawnOrder.js";
import type { AgentId, TaskId } from "../../model/ids.js";
import { numberOf } from "../../model/ids.testKit.js";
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
		taskNumber: (id: TaskId) => numberOf(id),
		repositoryOf: () => undefined,
		directOf: () => false,
		orchestrated: (id: AgentId) => model.agent(id)?.managed === true,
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

/** A key read as main's layer reads one (`keyboard.ts` `routedKeyOf`), so a test cannot pass on a key the real path would never produce. */
export const readPressed = (pressed: KeyInput) =>
	readKey(pressed, false, { base: () => undefined });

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

export const region = (name: DocumentRegion): KeySurface => ({
	kind: "document",
	region: name,
});
