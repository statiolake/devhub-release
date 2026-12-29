/**
 * Which of DevHub's own folders are in a folder an Agent starts in: its
 * settings, what it was allowed, its records and what it runs. A CLI's
 * sandbox lets the Agent write everywhere in the folder it starts in, so
 * there it can change them, and with them what DevHub does. The question of
 * trust says so (`folderTrust.ts`), or the CLI is told to keep them read-only
 * (`agent/projectTrust.ts`).
 */

import { posix } from "node:path";
import { isThisMachine } from "../../model/machineId.js";
import { isWithin, outermost } from "../../model/pathWithin.js";
import { HOME_DIRECTORIES } from "../runtime/machineHome.js";
import type { Runtime } from "../runtime/runtime.js";

/** Those in `folder` that are there, by their real paths; one in another is not named. */
export type OwnFoldersIn = (
	runtime: Pick<Runtime, "id" | "realpath" | "stat">,
	at: {
		/** Real. */
		readonly folder: string;
		/** The machine's home folder, by its real path where it is `folder` or above it. */
		readonly home: string;
	},
) => Promise<readonly string[]>;

/** `here`: the running DevHub's folders on this machine, beside those every machine has under its home. */
export const ownFolders =
	(here: readonly string[]): OwnFoldersIn =>
	async (runtime, { folder, home }) => {
		const candidates = [
			...(isThisMachine(runtime.id) ? here : []),
			// Outside the folder by their text too: one may be a link into it.
			...HOME_DIRECTORIES.map((name) => posix.join(home, name)),
		];
		const real = await Promise.all(
			candidates.map(async (path) => {
				// Both at once, so that a machine far away is waited for once;
				// why there is no real place is of no matter where none is.
				const place = runtime.realpath(path);
				place.catch(() => undefined);
				return (await runtime.stat(path)) === "directory" ? place : undefined;
			}),
		);
		return outermost(
			real.filter(
				(path): path is string => path !== undefined && isWithin(path, folder),
			),
		).sort();
	};
