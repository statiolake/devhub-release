/**
 * The command line (`docs/keybindings.md`, "The command line"): one set of
 * ports for every line of the window's document, whatever it runs in and
 * whichever key opened it; and a line run, which other pages do too.
 */

import type { CommandDeclaration, LineAnswer } from "../model/commandLine.js";
import { call, family, nothing, push, send, state } from "./calls.js";
import type { EditorCommandWire } from "./extensionBroker.js";
import { boundCommand } from "./boundCommand.js";
import { flag, optional, takes, text } from "./takes.js";

export interface CommandLineNowWire {
	/** Those that would do nothing now disabled (`model/commandLineEntries.ts`). */
	readonly entries: readonly CommandDeclaration[];
	/**
	 * The enabled extensions' Editor commands (`:review`), named where there is no
	 * Editor.
	 */
	readonly extensionEditorCommands: readonly EditorCommandWire[];
}

/** The phone's is a call of its own (`PHONE_PAGE_CALLS`). */
export const COMMAND_RUN_CALLS = family("commandRun", {
	/**
	 * A line naming one of DevHub's commands. Settles with what it says back
	 * (refused and why, or the command's `--help`), or `null` when it ran. `said`:
	 * the line was typed where there is no place for output (the document's line,
	 * no Editor): main says the `--help` itself, as an info notice, and settles
	 * with `null`.
	 */
	runCommandLine: call<(line: string, said?: boolean) => LineAnswer | null>({
		heard: takes(["line", text], ["said", optional(flag)]),
	}),
});

export const COMMAND_LINE_CALLS = family(
	"commandLine",
	{
		commandLineNow: call<() => CommandLineNowWire>({ heard: nothing }),
		/** Oldest first: main keeps them for the window. */
		onCommandLineHistory: state<readonly string[]>(),
		/** Typed and run: main puts it last in the history. */
		commandLineTyped: send<(line: string) => void>({
			heard: takes(["line", text]),
		}),
		/** `open_command_line`, in what has the keys. */
		onOpenCommandLine: push<undefined>(),
		/**
		 * From an engine the document itself owns (the command line with no
		 * Editor, a page host's code views): for the Workspace in view.
		 */
		runBoundCommand: boundCommand(),
	},
	"window",
);
