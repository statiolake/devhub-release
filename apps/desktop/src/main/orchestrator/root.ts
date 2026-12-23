/**
 * The orchestrator's folder on this machine: `~` expanded, and made when the
 * window's Start asks for the default (`[orchestrator] root`, `~/orchestrator`)
 * and it is not there yet. `devhub --tell orchestrator start --root` never
 * makes one: a typo on a command line must not become a folder.
 */

import { mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { Refusal } from "../../model/refusal.js";
import { expandHome } from "../../model/homePath.js";

/**
 * The folder, absolute, once it is there. `create`: make it (and its
 * parents) when it is missing; otherwise a missing folder is refused.
 */
export function ensureOrchestratorRoot(
	root: string,
	options: { readonly create: boolean; readonly home?: string },
): string {
	const path = expandHome(root, options.home ?? homedir());
	let isFolder = false;
	let exists = false;
	try {
		const stat = statSync(path);
		exists = true;
		isFolder = stat.isDirectory();
	} catch {
		exists = false;
	}
	if (!exists && options.create) {
		mkdirSync(path, { recursive: true });
		return path;
	}
	if (!isFolder)
		throw new Refusal(
			`the orchestrator's folder ${path} is not a folder on this machine. Make it, or set orchestrator.root to one.`,
			`Orchestrator のフォルダ ${path} は、このマシンのフォルダではありません。作るか、設定の orchestrator.root にフォルダを指定してください。`,
		);
	return path;
}
