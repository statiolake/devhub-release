/**
 * Which of DevHub's own folders are in a folder an Agent starts in: its
 * settings, what it was allowed, its records and what it runs. A CLI's
 * sandbox lets the Agent write everywhere in the folder it starts in, so
 * there it can change them, and with them what DevHub does. The question of
 * trust says so (`folderTrust.ts`), or the CLI is told to keep them read-only
 * (`agent/projectTrust.ts`).
 */

import { posix } from "node:path";
import { isThisMachine, type MachineId } from "../../model/machineId.js";
import { isWithin } from "../../model/pathWithin.js";
import { HOME_DIRECTORIES } from "../runtime/machineHome.js";
import type { Runtime } from "../runtime/runtime.js";

/** Those in `folder` that are there, by their real paths; one in another is not named. */
export type OwnFoldersIn = (
	runtime: Pick<Runtime, "realpath" | "stat">,
	at: {
		readonly machine: MachineId;
		/** Real. */
		readonly folder: string;
		/** The machine's home folder, by its real path where it is `folder` or above it. */
		readonly home: string;
	},
) => Promise<readonly string[]>;

/** `here`: the running DevHub's folders on this machine, beside those every machine has under its home. */
export const ownFolders =
	(here: readonly string[]): OwnFoldersIn =>
	async (runtime, { machine, folder, home }) => {
		// Another machine is asked nothing of a folder that cannot hold them.
		const underHome = HOME_DIRECTORIES.map((name) =>
			posix.join(home, name),
		).filter((path) => isWithin(path, folder));
		const candidates = [...(isThisMachine(machine) ? here : []), ...underHome];
		const real = await Promise.all(
			candidates.map(async (path) =>
				(await runtime.stat(path)) === "directory"
					? runtime.realpath(path)
					: undefined,
			),
		);
		const held = [
			...new Set(
				real.filter(
					(path): path is string =>
						path !== undefined && isWithin(path, folder),
				),
			),
		];
		return held
			.filter(
				(path) => !held.some((one) => one !== path && isWithin(path, one)),
			)
			.sort();
	};
