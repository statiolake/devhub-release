/**
 * A script's page for the tests that run in Node: the shipped Worker
 * (`src/browserScript/worker.ts`) in a worker thread, with a Worker's
 * `postMessage` and events in place of the page. What it cannot show is the
 * boundary (this thread has Node); that is shown in the real page, by
 * `test/browser`.
 */

import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { buildSync } from "esbuild";
import type { ScriptPage } from "./scriptPage.js";

const SHIM = `{
	const { parentPort } = require("node:worker_threads");
	globalThis.postMessage = (message) => parentPort.postMessage(message);
	globalThis.addEventListener = (type, listener) => {
		if (type === "message") parentPort.on("message", (data) => listener({ data }));
		else process.on("unhandledRejection", (reason) => listener({ reason, preventDefault: () => undefined }));
	};
}
`;

let built: string | undefined;

export function threadScriptPage(): ScriptPage {
	built ??= buildSync({
		entryPoints: [
			fileURLToPath(new URL("../../browserScript/worker.ts", import.meta.url)),
		],
		bundle: true,
		write: false,
		platform: "browser",
		format: "iife",
	}).outputFiles[0]!.text;
	const worker = new Worker(SHIM + built, { eval: true });
	return {
		run: (start, hear, gone) => {
			worker.on("message", hear);
			worker.on("error", (error) => gone(error.message));
			worker.on("exit", (code) => gone(`exited ${String(code)}`));
			worker.postMessage(start);
		},
		post: (message) => worker.postMessage(message),
		close: () => void worker.terminate(),
	};
}
