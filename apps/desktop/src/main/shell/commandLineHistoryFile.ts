/**
 * The command line's history on disk (`docs/keybindings.md` "Where it is
 * typed"): the lines run, oldest first, kept across restarts in one file
 * of the profile's folder. The list in memory is the fact while DevHub
 * runs; the file is read once at start and written after each line.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pushHistory } from "../../model/lineHistory.js";

const FILE = "command-line-history.json";

export function historyPath(userDataPath: string): string {
	return join(userDataPath, FILE);
}

/** The lines kept; none where there is no file yet. A file that is not a list of lines is said, never read as empty in silence. */
export function readHistory(path: string): readonly string[] {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	const read: unknown = JSON.parse(text);
	if (!Array.isArray(read) || read.some((one) => typeof one !== "string"))
		throw new Error(`${path} is not a list of command lines`);
	// By the one rule: each line once, the newest last, no more than it keeps.
	let lines: readonly string[] = [];
	for (const one of read as string[]) lines = pushHistory(lines, one);
	return lines;
}

/** Written whole, beside itself and renamed: a reader never sees half. */
export function writeHistory(path: string, lines: readonly string[]): void {
	mkdirSync(dirname(path), { recursive: true });
	const beside = `${path}.${String(process.pid)}.tmp`;
	writeFileSync(beside, `${JSON.stringify(lines)}\n`, { mode: 0o600 });
	renameSync(beside, path);
}
