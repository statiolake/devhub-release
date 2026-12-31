/**
 * An extension's commands as a page and main say them to each other: the
 * entries a page offers, and what an entry's subcommand runs with.
 */

import type { ExtensionKey } from "../model/extensionKey.js";
import type {
	PaletteEntryManifest,
	FileTreeEntryManifest,
	TaskEntryManifest,
	ExtensionEntries,
} from "../model/extensions/manifest.js";
import type { BrokerExtension } from "./extensionBroker.js";

export interface ExtensionCommandWire {
	readonly repository: ExtensionKey;
	readonly name: string;
	/** `Docker`; only an Editor extension has one. */
	readonly ex?: string;
	readonly palette: readonly PaletteEntryManifest[];
	readonly task: readonly TaskEntryManifest[];
	readonly fileTree: readonly FileTreeEntryManifest[];
}

export type FileTreeCommandsWire = ExtensionEntries<FileTreeEntryManifest>;

export function extensionCommandWire(
	extension: Pick<BrokerExtension, "repository" | "manifest">,
): ExtensionCommandWire | undefined {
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
 * its commands or pages, a server's launch): the approval that needs waits on the person.
 */
export const PART_START_MS = 10 * 60_000;
