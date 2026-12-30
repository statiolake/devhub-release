/**
 * What main keeps only while it works on it, or only while it runs: under one
 * folder of this DevHub's own, never in the system's temporary place, which no
 * one could search for what a killed DevHub left. Everything in it is some run's,
 * and one DevHub at a time has a user data folder, so a start empties it whole.
 */

import { mkdirSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { PRIVATE_FOLDER } from "../model/atomicFile.js";
import { failureText } from "../model/failure.js";
import { STATE_FOLDERS } from "./storage/recordFiles.js";

/** `stateFolder`: DevHub's own (`ownDirectory`). */
export const temporaryPlace = (stateFolder: string): string =>
	join(stateFolder, STATE_FOLDERS.temporary);

let place: string | undefined;

/**
 * Called as this DevHub has its user data folder for itself (the single-instance
 * lock), before anything is put here: what is there is a killed run's. Answers
 * what empties it again, as this one ends.
 */
export function ownTemporaryPlace(stateFolder: string): () => void {
	const own = temporaryPlace(stateFolder);
	const empty = (): void => {
		try {
			rmSync(own, { recursive: true, force: true });
		} catch (error: unknown) {
			// The next start asks again.
			console.error(
				`[devhub] the temporary files of a DevHub that ended could not be removed (${own}): ${failureText(error)}`,
			);
		}
	};
	empty();
	place = own;
	return empty;
}

/** A folder of `work`'s own, the person's alone: deleted, whole, as it ends. */
export async function inTemporaryFolder<T>(
	name: string,
	work: (directory: string) => Promise<T>,
): Promise<T> {
	if (place === undefined)
		throw new Error("a temporary folder was asked for before main had a place");
	mkdirSync(place, { recursive: true, mode: PRIVATE_FOLDER });
	const directory = await mkdtemp(join(place, `${name}-`));
	try {
		return await work(directory);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}
