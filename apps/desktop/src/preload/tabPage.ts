/**
 * A browser tab's page's preload: it gives the page back Chromium's own
 * `prompt`, and nothing else, and drops the environment (`docs/browser.md`, "A page's dialogs").
 *
 * Electron replaces `window.prompt` in a page's main frame with a function
 * that throws "prompt() is not supported." (its sandbox bundle's
 * `windowSetup`, in its isolated world and, through its context bridge, in
 * the main world), so the page's `prompt` never reached Chromium and never
 * became DevHub's question. It does so only in the worlds it sets up: in an
 * isolated world of its own (`PROMPT_WORLD_ID`) Chromium's `prompt` is
 * whole. That `prompt` is handed over once, through the context bridge,
 * and the page's main world calls it. So a page's prompt is a JavaScript
 * dialog as Chromium runs it: Electron's `-run-dialog`, held and asked as
 * an alert or a confirm is (`main/browser/pageDialogs.ts`), Chromium's
 * `Page.javascriptDialogOpening` to a CDP client, `-cancel-dialogs` when
 * the page goes.
 *
 * What the page gets is a `prompt` that takes two strings and returns a
 * string or `null`, as Chromium's does: no channel to DevHub, no
 * `ipcRenderer` (none is used here), no global beside it. A subframe runs
 * no preload, and Electron's bundle does not run there either
 * (`nodeIntegrationInSubFrames` is off), so a frame's `prompt` is
 * Chromium's already.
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
