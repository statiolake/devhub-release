/**
 * What a `pane` line of an extension's would do, for the broker to judge
 * whether the part may (`extensionHost/broker/programs.ts`). The line is read
 * here, by the grammar that runs it (`model/paneCommands.ts`), and never there:
 * the extension host has no command grammar of its own.
 */

import type { PaneLineWire } from "../../ipc/extensionBroker.js";
import { readArgs } from "../../model/commandLine.js";
import {
	PANE_COMMAND,
	paneDeclaration,
	paneRequest,
	workspaceOf,
	type PaneRequest,
} from "../../model/paneCommands.js";

/** What a new pane of the line's starts: a command's program, an Agent (no program), or nothing of its own. */
function startedBy(request: PaneRequest): PaneLineWire["starts"] {
	if (request.kind !== "split" && request.kind !== "tab-new") return null;
	const { page } = request;
	switch (page.kind) {
		case "terminal":
			return page.command[0] === undefined
				? null
				: { program: page.command[0] };
		// Another like the pane beside it: an Agent when that is one.
		case "same":
		case "agent":
			return { program: null };
		default:
			return null;
	}
}

/** `words` read; `null` when they do not read, which the run then refuses in its own words. */
export function readPaneLine(words: readonly string[]): PaneLineWire | null {
	const read = readArgs(paneDeclaration(PANE_COMMAND), words);
	if (read.kind !== "run") return null;
	const request = paneRequest(read.invocation);
	if ("error" in request) return null;
	return {
		workspace: workspaceOf(read.invocation) ?? null,
		wholeWindow: request.kind === "asks" || request.kind === "answer",
		starts: startedBy(request),
	};
}
