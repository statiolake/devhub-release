/**
 * The command line's history (`docs/keybindings.md` "Where it is typed"):
 * the lines run, oldest first, kept across restarts in one file of the
 * profile's folder. The list in memory is the fact while DevHub runs; the
 * file is read once at the start and follows it (`storage/keptFile.ts`).
 */

import type { FileSaid } from "../storage/fileSaid.js";
import { join } from "node:path";
import { pushHistory } from "../../model/lineHistory.js";
import { KeptFile } from "../storage/keptFile.js";
import {
	eachRead,
	JsonShapeRefused,
	type LeaveOut,
} from "../storage/jsonFile.js";
import { USER_DATA_FILES } from "../storage/recordFiles.js";

export class CommandLineHistory {
	readonly #lines: KeptFile<readonly string[]>;

	constructor(userDataPath: string) {
		this.#lines = new KeptFile(
			join(userDataPath, USER_DATA_FILES.commandLineHistory),
			{
				empty: [],
				decode: decodeLines,
				text: (lines) => `${JSON.stringify(lines)}\n`,
				lost: "コマンドラインの履歴は空から始めます",
			},
		);
	}

	/** Why the file could not be read, for the person to be told. */
	get refused(): FileSaid | undefined {
		return this.#lines.refused;
	}

	/** The lines run, oldest first, each once. */
	get lines(): readonly string[] {
		return this.#lines.value;
	}

	/** `line` was run: the newest now. */
	push(line: string): void {
		this.#lines.value = pushHistory(this.#lines.value, line);
		this.#lines.changed();
	}
}

/** By the one rule: each line once, the newest last, no more than it keeps. */
function decodeLines(value: unknown, leaveOut: LeaveOut): readonly string[] {
	if (!Array.isArray(value))
		throw new JsonShapeRefused("it is not a list of command lines");
	return eachRead(
		value.entries(),
		leaveOut,
		([index]) => `${String(index + 1)} 番目のコマンドライン`,
		([, line]: [number, unknown]) => {
			if (typeof line !== "string")
				throw new JsonShapeRefused("it is not a text");
			return line;
		},
	).reduce<readonly string[]>((lines, line) => pushHistory(lines, line), []);
}
