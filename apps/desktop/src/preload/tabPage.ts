/**
 * A browser tab's page's preload: Chromium's own `prompt` given back to the
 * page (`docs/browser.md`, "A page's dialogs"), and the environment dropped.
 *
 * Electron replaces `window.prompt` with a function that throws, but only in
 * the worlds it sets up, and `PROMPT_WORLD_ID` is none of them.
 *
 * The page gets no channel to DevHub, no `ipcRenderer` (none is used here), no
 * global beside its `prompt`. A subframe needs none: its `prompt` is Chromium's
 * already.
 */

import { contextBridge, webFrame } from "electron";
import { PROMPT_WORLD_ID, PROMPT_WORLD_NAME } from "../ipc/tabPage.js";

// Electron gives a preload DevHub's own environment. Nothing in a tab needs
// it, so nothing in a tab has it.
for (const name of Object.keys(process.env)) delete process.env[name];

type Prompt = (message: string, defaultText: string) => string | null;

let chromiumPrompt: Prompt | undefined;

webFrame.setIsolatedWorldInfo(PROMPT_WORLD_ID, { name: PROMPT_WORLD_NAME });
contextBridge.exposeInIsolatedWorld(PROMPT_WORLD_ID, "devhubPromptHandover", {
	give: (prompt: Prompt) => {
		chromiumPrompt ??= prompt;
	},
});
void webFrame.executeJavaScriptInIsolatedWorld(PROMPT_WORLD_ID, [
	{
		code: "devhubPromptHandover.give((message, defaultText) => window.prompt(message, defaultText));",
	},
]);

function ask(message: string, defaultText: string): string | null {
	if (chromiumPrompt === undefined)
		throw new Error(
			"prompt() is not available on this page: DevHub's tab preload did not receive Chromium's prompt (preload/tabPage.ts).",
		);
	const answer = chromiumPrompt(String(message), String(defaultText));
	return typeof answer === "string" ? answer : null;
}

contextBridge.executeInMainWorld({
	// Serialized into the page's main world: it may use nothing from here.
	func: (bridged: Prompt) => {
		// As WebIDL converts `DOMString message = ""` (a Symbol throws).
		const text = (value: unknown): string =>
			value === undefined ? "" : `${value as string}`;
		window.prompt = function prompt(
			message?: unknown,
			defaultText?: unknown,
		): string | null {
			return bridged(text(message), text(defaultText));
		};
	},
	args: [ask],
});
