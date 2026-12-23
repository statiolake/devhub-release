/**
 * Where a `browser run` script runs, as `script.ts` uses it: a sandboxed
 * page of the run's own (`../sandboxedPage.ts`, `src/browserScript/`).
 *
 * The page is the script's boundary and the run's. In it there is no Node,
 * no network, no file and no permission, so what a script can do is what it
 * asks DevHub for on the run's port, as an Agent asks by the CLI. It has an
 * origin of its own, so nothing passes between two runs, or between a run
 * and an extension, but through DevHub. Closing it ends its process, whatever
 * the script is in the middle of.
 */

import { scriptPageCsp } from "../../browserScript/protocol.js";
import type { ScriptStart, ToScript } from "../../browserScript/protocol.js";
import { failureText } from "../../model/failure.js";
import { electron } from "../electron.js";
import { openSandboxedPage } from "../sandboxedPage.js";

/** A run's page. */
export interface ScriptPage {
	/** Start the script; what it says comes to `hear`, once `gone` when its page is. */
	run(
		start: ScriptStart,
		hear: (said: unknown) => void,
		gone: (reason: string) => void,
	): void;
	post(message: ToScript): void;
	close(): void;
}

let runs = 0;

/** A page for one run, from `directory` (the app's build unless a test names one). */
export function openScriptPage(directory?: string): ScriptPage {
	runs += 1;
	const page = openSandboxedPage(
		{
			name: "browser-script",
			csp: scriptPageCsp,
			label: "browser script",
		},
		`run-${String(runs)}`,
		directory,
	);
	const { port1, port2 } = new electron.MessageChannelMain();
	return {
		run: (start, hear, gone) => {
			port1.on("message", ({ data }) => hear(data));
			port1.start();
			page.onGone(gone);
			page.loaded.then(
				() => page.post(start, [port2]),
				(failure: unknown) => gone(failureText(failure)),
			);
		},
		post: (message) => port1.postMessage(message),
		close: () => {
			port1.close();
			page.close();
		},
	};
}
