/**
 * Opening a file from outside DevHub: Finder's "Open With", a drop on the Dock
 * tile, `open -a DevHub notes.md`, Quick Look's "Open with".
 *
 * macOS delivers all of them as one Electron event, `open-file`, and to the
 * *running* application: Launch Services never starts a second copy of a bundle
 * for a document open, so nothing here thinks about a second instance.
 *
 * Where a file lands is the `devhub` command's rule (`CliOpens.open`), and only
 * that.
 */

import { THIS_MACHINE } from "../../model/machineId.js";
import type { MachineId } from "../../model/machineId.js";
import { dirname } from "node:path";
import { electron } from "../electron.js";
import type { ControlOpenRequest, OpenAnswer } from "../cli/protocol.js";
import { EarlyOpens, type Open } from "./earlyOpens.js";

/** The part of `CliOpens` a Finder open needs, named so a test can stand in for it. */
export interface CliOpener {
	open(request: ControlOpenRequest, machine: MachineId): Promise<OpenAnswer>;
}

/**
 * `cwd`: the file's own directory, the only honest answer there is; Finder has
 * no terminal it was typed in. A file dropped on this Dock is a file on this
 * Mac.
 *
 * macOS hands out decomposed Unicode; everything downstream compares the path
 * with workspace roots that came from somewhere else, so it is composed here.
 */
export function finderOpen(opens: CliOpener): Open {
	return (given) => {
		const path = given.normalize("NFC");
		return opens.open({ kind: "open", path, cwd: dirname(path) }, THIS_MACHINE);
	};
}

/** The one queue, answered by `bootstrapShell.ts`. */
export const finderOpens = new EarlyOpens();

/**
 * Called from `main.ts` at module scope, which is the only place early enough:
 * macOS delivers a launch-by-file's document right after
 * `will-finish-launching`, and a listener added once the app is ready has
 * already missed it.
 */
export function watchForFinderOpens(): void {
	electron.app.on("open-file", (event, path) => {
		event.preventDefault();
		finderOpens.offer(path);
	});
}
