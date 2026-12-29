import { lstatSync, realpathSync } from "node:fs";
import { isMissing } from "../model/isMissing.js";
import { basename, dirname, join } from "node:path";

/**
 * Where `path` really is, and where one that is not there yet would be made:
 * the last folder of it that is there with its links resolved, and the rest.
 * `undefined` when a link on the way leads nowhere, where nothing can be made.
 *
 * What every writer DevHub sends into a folder it is held to looks at before
 * it makes or writes anything: a folder that comes with a repository, or one
 * an Agent can write in, may hold links.
 */
export function whereReally(path: string): string | undefined {
	try {
		return realpathSync(path);
	} catch (error: unknown) {
		if (!isMissing(error)) throw error;
	}
	if (isTaken(path)) return undefined;
	const parent = whereReally(dirname(path));
	return parent === undefined ? undefined : join(parent, basename(path));
}

/** Whether something has the name `path`: a link that leads nowhere too, which a write would follow. */
export function isTaken(path: string): boolean {
	return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}
