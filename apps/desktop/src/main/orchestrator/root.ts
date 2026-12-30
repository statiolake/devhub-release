/**
 * The orchestrator's folder on this machine. Only the window's Start makes one
 * that is missing: a typo on a command line (`orchestrator start --root`) must
 * not become a folder.
 */

import { mkdirSync, statSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { meansAbsent } from "../../model/meansAbsent.js";
import { Refusal } from "../../model/refusal.js";
import { expandHome } from "../../model/homePath.js";

/** The folder, absolute. `create`: make it when it is missing, its parents too. */
export function ensureOrchestratorRoot(
	root: string,
	options: { readonly create: boolean; readonly home?: string },
): string {
	const path = expandHome(root, options.home ?? homedir());
	const there = statThere(path);
	if (there === undefined && options.create) {
		mkdirSync(path, { recursive: true });
		return path;
	}
	if (there?.isDirectory() !== true)
		throw new Refusal(
			`the orchestrator's folder ${path} is not a folder on this machine. Make it, or set orchestrator.root to one.`,
			`Orchestrator のフォルダ ${path} は、このマシンのフォルダではありません。作るか、設定の orchestrator.root にフォルダを指定してください。`,
		);
	return path;
}

/** What is at `path`; undefined: nothing. What cannot be looked at is an error of its own, not a folder that is missing. */
function statThere(path: string): Stats | undefined {
	try {
		return statSync(path);
	} catch (error: unknown) {
		if (meansAbsent(error)) return undefined;
		throw error;
	}
}
