/**
 * Which DevHub this is, for the sessions it makes (`OWNER_OPTION` in
 * `tmuxSessions.ts`): a random id kept in the user-data directory, one per DevHub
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
import { existsSync, readFileSync } from "node:fs";
import { setAside } from "../storage/jsonFile.js";
import { writeFileAtomic } from "../../model/atomicFile.js";
import { portFailure, type PortFailure } from "./ports.js";

export const OWNER_FILE = "devhub-owner";

/** What an owner id may be: it is written into tmux's argv and config as is. */
export function isOwnerId(value: string): boolean {
	return /^[0-9a-f]{32}$/u.test(value);
}

export function devhubOwner(
	path: string,
	report: (sentence: string) => void,
): string {
	if (existsSync(path)) {
		const read = readFileSync(path, "utf8").trim();
		if (isOwnerId(read)) return read;
		const aside = setAside(path);
		report(
			`${path} did not hold an owner id; it is set aside as ${aside}, and the terminal and Agent sessions the old id made are left running, as another DevHub's`,
		);
	}
	const made = randomBytes(16).toString("hex");
	writeFileAtomic(path, `${made}\n`);
	return made;
}

/** What DevHub leaves alone because it is another DevHub's, or nobody's yet. */
function leftAlone(what: string, owner: string | undefined): PortFailure {
	return portFailure("conflict", {
		reason: {
			message: `${what} is ${owner === undefined ? "no DevHub's own yet" : `another DevHub's (${owner})`}, so this DevHub does not touch it`,
			shown:
				"このターミナルのセッションは別の DevHub のものなので、この DevHub からは操作しません。それを開いている DevHub から操作してください。",
		},
	});
}

/** Whether what `owner` made is not another DevHub's: `me`'s, or from before owners. */
export function isNotAnothers(owner: string | undefined, me: string): boolean {
	return owner === undefined || owner === me;
}

/** Refuse to act on `what` when it is another DevHub's than `me`. */
export function refuseAnothers(
	what: string,
	owner: string | undefined,
	me: string,
): void {
	if (!isNotAnothers(owner, me)) throw leftAlone(what, owner);
}

/**
 * Refuse to end `what`, whose owner is `owner`, unless it is `me`'s: another
 * DevHub's stays, and so does one nobody has adopted yet.
 */
export function refuseEnding(
	what: string,
	owner: string | undefined,
	me: string,
): void {
	if (owner !== me) throw leftAlone(what, owner);
}

/** Whether `what`, whose owner is `owner`, is to be made `me`'s: not when it is already, and another's is refused. */
export function toAdopt(
	what: string,
	owner: string | undefined,
	me: string,
): boolean {
	refuseAnothers(what, owner, me);
	return owner === undefined;
}
