/**
 * A folder of files that the records of another file name (the pictures of
 * drafts, of comments, the logs of the groups): one no record names is nobody's
 * only when that file read whole. One that is not there says nothing either:
 * the files it named may be all that is left.
 */
import { existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { isLeftAsItIs, PRIVATE_FOLDER } from "../../model/atomicFile.js";
import type { FileSaid } from "./fileSaid.js";
import { asideName } from "./jsonFile.js";

/**
 * How the file that names them read. `unread`: what it named is not known, as
 * it did not read or is not there. `newer`: it is a newer DevHub's, and so are the files it names.
 */
export type NamingFile = "whole" | "unread" | "newer";

/** `there`: whether the file at `path` was there before it was read; `refused`: why it did not read whole. */
export function namingFile(
	path: string,
	there: boolean,
	refused: FileSaid | undefined,
): NamingFile {
	if (isLeftAsItIs(path)) return "newer";
	return there && refused === undefined ? "whole" : "unread";
}

/** The files of `folder` with a name DevHub gives (`ours`) and not `named` moved to `<folder>.corrupt`, as the file that named them was. */
export function unnamedAside(
	folder: string,
	named: ReadonlySet<string>,
	ours: (file: string) => boolean,
): void {
	if (!existsSync(folder)) return;
	const unknown = readdirSync(folder).filter(
		(file) => ours(file) && !named.has(file),
	);
	if (unknown.length === 0) return;
	const aside = asideName(folder);
	mkdirSync(aside, { recursive: true, mode: PRIVATE_FOLDER });
	for (const file of unknown) renameSync(join(folder, file), join(aside, file));
	console.warn(
		`[devhub] ${String(unknown.length)} file(s) in ${folder} that the records which did not read may name were moved to ${aside}`,
	);
}
