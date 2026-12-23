/**
 * Opening a file from outside DevHub: Finder's "Open With", a drop on the Dock
 * tile, `open -a DevHub notes.md`, Quick Look's "Open with".
 *
 * macOS delivers all of them as one Electron event, `open-file`, and it delivers
 * them to the *running* application — Launch Services never starts a second
 * copy of a bundle for a document open, which is why nothing here has to think
 * about a second instance. The one thing it does have to think about is time:
 * for a launch-by-file the event fires before `ready`, long before DevHub has a
 * model, a window or a workbench to put the file in. So the paths are queued
 * (`earlyOpens.ts`), and answered once the App Shell's controller exists.
 *
 * **There is one rule for where a file lands, and it is not written here.**
 * `CliOpens.open` is that rule — the workspace whose root contains
 * the file, or the Scratch editor when no open workspace does, with the window
 * brought to the front because a document you cannot see has not been opened.
 * A Finder open is the same request the `devhub` command makes, arriving by a
 * different door, so it goes through the same function; `finderOpen` below is
 * the whole of the adaptation, and it is deliberately one line.
 *
 * VS Code's own answer to `open-file` is dropped rather than shared. Upstream
 * hands the path to `windowsMainService.open({ context: OpenContext.DOCK })`,
 * which means "a new window with this file in it" — DevHub has one window, and
 * "the last active window" is exactly the rule `CliOpens.open` exists to reject.
 * The drop is in `services/devhubWindowsMainService.ts`, next to the same drop
 * for the Dock icon, so that both places where the desktop talks to DevHub say
 * so in one file.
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
 * The `devhub` command's own entry point, addressed as Finder addresses it.
 *
 * `cwd` is the file's own directory. The CLI sends the directory the person
 * typed the command in, and `CliOpens.open` does not read it — but a Finder open
 * has no terminal to have been typed in, and the containing directory is the
 * only honest answer to "where did this come from" if it ever starts reading
 * it. There is no `--goto` position and no `--wait` marker: Finder has no way
 * to ask for either, and inventing one here would be a second dialect of a
 * request that has one. A file dropped on this Dock is a file on this Mac.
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

/** The one queue: one macOS, one DevHub. Answered once there is one (`bootstrapShell.ts`). */
export const finderOpens = new EarlyOpens();

/**
 * Start collecting `open-file`, before anything can answer it.
 *
 * Called from `main.ts` at module scope, which is the only place early enough:
 * macOS delivers a launch-by-file's document immediately after
 * `will-finish-launching`, and a listener added once the app is ready has
 * already missed it.
 */
export function watchForFinderOpens(): void {
	electron.app.on("open-file", (event, path) => {
		event.preventDefault();
		finderOpens.offer(path);
	});
}
