/**
 * The command line (`docs/keybindings.md`, "The command line"): one set of
 * ports for every line of the window's document, whatever it runs in and
 * whichever key opened it; and a line run, which other pages do too.
 */

import type { CommandDeclaration, LineAnswer } from "../model/commandLine.js";
import { call, family, nothing, push, send, state } from "./calls.js";
import type { EditorCommandWire } from "./extensionBroker.js";
import { flag, listOf, optional, takes, text } from "./takes.js";

/** What the command line names now (`commandLineNow`). */
export interface CommandLineNowWire {
	/** DevHub's commands (`model/commandLineEntries.ts`). */
	readonly entries: readonly CommandDeclaration[];
	/** The enabled extensions' Editor commands (`:review`), with the extension each is of. */
	readonly extensionEditorCommands: readonly EditorCommandWire[];
}

/**
 * A line run: a press's command (`shell/window/runCommandLine.ts`), which
 * the window's pages and DevHub's other windows run their buttons' commands
 * through, the line its key and the command line run. The pages the phone
 * shares (the Sidebar, the Agents page) run it there as the phone's own call
 * (`PHONE_PAGE_CALLS`, `webWire.ts`), which runs only the phone's commands
 * (`model/phoneCommands.ts`): this one is not the phone's.
 */
export const COMMAND_RUN_CALLS = family("commandRun", {
	/**
	 * A line naming one of DevHub's commands: main reads and runs it through
	 * the path its key takes. Settles with what it says back (refused and
	 * why, or the command's `--help`), or `null` when it ran. `said`: the
	 * line was typed where there is no place for output (the document's
	 * line, no Editor): main says the `--help` itself, as an info notice,
	 * and settles with `null`.
	 */
	runCommandLine: call<(line: string, said?: boolean) => LineAnswer | null>({
		heard: takes(["line", text], ["said", optional(flag)]),
	}),
});

export const COMMAND_LINE_CALLS = family(
	"commandLine",
	{
		/**
		 * What the line names now besides an Editor's own: DevHub's commands,
		 * those that would do nothing now disabled
		 * (`model/commandLineEntries.ts`), and the enabled extensions' Editor
		 * commands (named where there is no Editor).
		 */
		commandLineNow: call<() => CommandLineNowWire>({ heard: nothing }),
		/** The lines typed, oldest first: main keeps them for the window. */
		onCommandLineHistory: state<readonly string[]>(),
		/** A `:` line typed and run: main puts it last in the history. */
		commandLineTyped: send<(line: string) => void>({
			heard: takes(["line", text]),
		}),
		/** `<D-q>:`: open the command line in what has the keys. */
		onOpenCommandLine: push<undefined>(),
		/**
		 * A DevHub command a binding of an engine the document itself owns names
		 * (the command line with no Editor, a page host's code views): run for
		 * the Workspace in view, as an Editor's `runBoundCommand` is for its
		 * own. A failure rejects, and the engine says it.
		 */
		runBoundCommand: call<(command: string, args: readonly string[]) => void>({
			heard: takes(["command", text], ["args", listOf(text)]),
		}),
	},
	"window",
);
