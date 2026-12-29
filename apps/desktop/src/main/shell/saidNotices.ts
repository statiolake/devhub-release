/**
 * Which standing notes the person has been told (`noticeBoard.ts`, rule 10):
 * for each, a hash of the state of its cause when it was last said, kept across
 * restarts in one file of the profile's folder, so that a start does not say
 * again what has not changed. The hash alone: a cause may quote the person's
 * settings.
 */

import { sha256Hex } from "../../model/sha256.js";
import { isRecord } from "../../model/record.js";
import { join } from "node:path";
import { KeptFile } from "../storage/keptFile.js";
import type { FileSaid } from "../storage/fileSaid.js";
import {
	eachRead,
	JsonShapeRefused,
	type LeaveOut,
} from "../storage/jsonFile.js";
import { named } from "../../model/cutText.js";
import type { SaidStates } from "./noticeBoard.js";
import { USER_DATA_FILES } from "../storage/recordFiles.js";

/** How many are kept; the ones said longest ago go first (a folder long closed). */
export const SAID_LIMIT = 200;

export class SaidNotices implements SaidStates {
	readonly #said: KeptFile<Map<string, string>>;

	constructor(userDataPath: string) {
		this.#said = new KeptFile(join(userDataPath, USER_DATA_FILES.saidNotices), {
			empty: new Map(),
			decode: decodeSaid,
			text: (said) => `${JSON.stringify(Object.fromEntries(said))}\n`,
			lost: "前に伝えた通知を、もう一度伝えることがあります",
		});
	}

	/** Why the file could not be read, for the person to be told. */
	get refused(): FileSaid | undefined {
		return this.#said.refused;
	}

	holds(key: string, state: string): boolean {
		return this.#said.value.get(key) === hashOf(state);
	}

	keep(key: string, state: string): void {
		const said = this.#said.value;
		said.delete(key);
		said.set(key, hashOf(state));
		for (const oldest of said.keys()) {
			if (said.size <= SAID_LIMIT) break;
			said.delete(oldest);
		}
		this.#said.changed();
	}

	drop(key: string): void {
		if (this.#said.value.delete(key)) this.#said.changed();
	}
}

function hashOf(state: string): string {
	return sha256Hex(state);
}

function decodeSaid(value: unknown, leaveOut: LeaveOut): Map<string, string> {
	if (!isRecord(value))
		throw new JsonShapeRefused("it is not a hash for each notice said");
	return new Map(
		eachRead(
			Object.entries(value),
			leaveOut,
			([key]) => `前に伝えた通知（${named(key)}）`,
			([key, hash]) => {
				if (typeof hash !== "string")
					throw new JsonShapeRefused("its hash is not a text");
				return [key, hash];
			},
		),
	);
}
