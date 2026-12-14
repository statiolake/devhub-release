/**
 * Which DevHub this is, for the sessions it makes (`OWNER_OPTION` in
 * `tmux.ts`): a random id kept in the user-data directory, one per DevHub
 * profile on one Mac. A host's tmux server can hold the sessions of several
 * DevHubs — two Macs reaching one host, two profiles of one Mac — under the
 * same markers and even the same control-socket path; this is what tells
 * them apart, and the sweep closes only sessions that carry its own
 * (`sessionSweep.ts`).
 *
 * A file that is not there is the first run: a new id is made and kept. One
 * that does not read as an id is set aside and a new one made, said on the
 * log: every session the old id made is then another DevHub's to this one,
 * left running — the safe side.
 */

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { writeFileAtomic } from "../storage/jsonFile.js";
import { isOwnerId } from "./tmux.js";

export const OWNER_FILE = "devhub-owner";

export function devhubOwner(
	path: string,
	report: (sentence: string) => void,
): string {
	if (existsSync(path)) {
		const read = readFileSync(path, "utf8").trim();
		if (isOwnerId(read)) return read;
		const aside = `${path}.unread-${String(Date.now())}`;
		renameSync(path, aside);
		report(
			`${path} did not hold an owner id; it is set aside as ${aside}, and the terminal and Agent sessions the old id made are left running, as another DevHub's`,
		);
	}
	const made = randomBytes(16).toString("hex");
	writeFileAtomic(path, `${made}\n`);
	return made;
}
