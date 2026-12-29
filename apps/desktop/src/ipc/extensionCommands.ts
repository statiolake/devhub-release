/**
 * An extension's commands as a page and main say them to each other: the
 * entries a page offers, and what an entry's subcommand runs with.
 */

import type {
	FileTreeEntryManifest,
	TaskEntryManifest,
	ExtensionManifest,
} from "../model/extensions/manifest.js";

/**
 * One extension's commands (`ext/commands`): its palette
 * entries, and, for an Editor extension only, the ex command the Editor
 * page defines.
 */
export interface ExtensionCommandWire {
	readonly repository: string;
	readonly name: string;
	/** `command.ex`: `Docker`; only an Editor extension has one. */
	readonly ex?: string;
	readonly palette: readonly { readonly id: string; readonly title: string }[];
	/** `command.task`: entries of a task's action area, run with its context. */
	readonly task: readonly TaskEntryManifest[];
	/** `command.fileTree`: entries of the file tree's right-click menu, run with its paths. */
	readonly fileTree: readonly FileTreeEntryManifest[];
}

/** One enabled extension's file tree entries, as the Editor page offers them. */
export interface FileTreeCommandsWire {
	readonly repository: string;
	readonly entries: readonly FileTreeEntryManifest[];
}

/** An extension's commands as the broker and the shell list them (`ext/commands`, the command line): none without a `command`. */
export function extensionCommandWire(extension: {
	readonly repository: string;
	readonly manifest: ExtensionManifest;
}): ExtensionCommandWire | undefined {
	const { command, name } = extension.manifest;
	if (command === undefined) return undefined;
	return {
		repository: extension.repository,
		name,
		...(command.ex === undefined ? {} : { ex: command.ex }),
		palette: command.palette,
		task: command.task,
		fileTree: command.fileTree,
	};
}

/**
 * How long a call that may start an extension's part first may take (one of
 * its commands, a server's launch): the approval that needs waits on the person.
 */
export const PART_START_MS = 10 * 60_000;
