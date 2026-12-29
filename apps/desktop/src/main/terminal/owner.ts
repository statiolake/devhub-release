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
 *
 * The user-data directory can come to be on a second machine: moved there, or
 * copied with the first still in use. Two that go by one id would each sweep
 * the other's sessions off a host, so beside the id is which machine it is of
 * (`OWNER_MACHINE_FILE`: the owner id it is said of, and a digest of the
 * machine's own id with it, which says nothing anywhere else, and goes
 * nowhere). On another machine, where DevHub was on a third that both would
 * go to, the person is asked once, before anything is made with the id,
 * whether that one took over from the first (the id is kept, and with it all
 * that runs) or runs beside it (a new id). Where it was on no other, nothing
 * runs by the id that this one could reach: it has a new one, unasked. A file
 * that does not read, or says it of another id, says nothing of this one: the
 * id is this machine's, and nobody is asked.
 */

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setAside } from "../storage/jsonFile.js";
import { writeFileAtomic } from "../../model/atomicFile.js";
import { sha256Hex } from "../../model/sha256.js";
import { failureText } from "../../model/failure.js";
import { portFailure, type PortFailure } from "./ports.js";

export const OWNER_FILE = "devhub-owner";
export const OWNER_MACHINE_FILE = "devhub-owner-machine";

/** What an owner id may be: it is written into tmux's argv and config as is. */
export function isOwnerId(value: string): boolean {
	return /^[0-9a-f]{32}$/u.test(value);
}

/** What the person says of an id that is another machine's; undefined: nobody answered. */
export type OwnerMoved = "took-over" | "beside" | undefined;

/** Which DevHub this is, in this run. */
export interface DevhubOwner {
	readonly id: string;
	/** Whether a DevHub ran on this data directory before this one. */
	readonly before: boolean;
	/** The file did not read, and `id` is new: what became of it. */
	readonly unread?: string;
	/**
	 * Why it is not known that no other machine's DevHub goes by `id` too: what
	 * is only known by it to be this one's is then swept off no other machine.
	 */
	readonly doubted?: string;
}

/** This DevHub's owner, as `directory` (the user-data directory) keeps it. */
export async function devhubOwner(
	directory: string,
	parts: {
		/** This machine's own id; undefined where it does not say. */
		readonly machine: () => Promise<string | undefined>;
		/** Whether DevHub was on any other machine, a host, on this data directory. */
		readonly elsewhere: () => boolean;
		readonly ask: () => Promise<OwnerMoved>;
	},
): Promise<DevhubOwner> {
	const path = join(directory, OWNER_FILE);
	const of = join(directory, OWNER_MACHINE_FILE);
	const machine = await parts.machine();
	const madeHere = (id = randomBytes(16).toString("hex")): string => {
		writeFileAtomic(path, `${id}\n`);
		if (machine === undefined) return id;
		try {
			writeFileAtomic(of, `${id} ${digestOf(id, machine)}\n`);
		} catch (failure: unknown) {
			// Not said, it is said at the next start: no reason not to start.
			console.warn(`[devhub] ${of} was not written: ${failureText(failure)}`);
		}
		return id;
	};
	if (!existsSync(path)) return { id: madeHere(), before: false };
	const id = readFileSync(path, "utf8").trim();
	if (!isOwnerId(id)) {
		const aside = setAside(path);
		return {
			id: madeHere(),
			before: true,
			unread: `${path} did not hold an owner id; it is set aside as ${aside}, and the terminal and Agent sessions the old id made are left running, as another DevHub's`,
		};
	}
	const bound = saidOf(id, of);
	if (machine === undefined)
		return bound === undefined
			? { id, before: true }
			: {
					id,
					before: true,
					doubted: "this machine did not say its own id",
				};
	// Not said of this id yet, by a DevHub from before this was kept.
	if (bound === undefined) madeHere(id);
	if (bound === undefined || bound === digestOf(id, machine))
		return { id, before: true };
	const moved = parts.elsewhere() ? await parts.ask() : "beside";
	if (moved === undefined)
		return {
			id,
			before: true,
			doubted: `${path} was made on another machine, and nobody has said whether this one took over from it`,
		};
	return {
		id: moved === "beside" ? madeHere() : madeHere(id),
		before: true,
	};
}

/** The digest `path` has of the machine `id` is of; undefined where it says none of this id. */
function saidOf(id: string, path: string): string | undefined {
	if (!existsSync(path)) return undefined;
	try {
		const said = /^(\S+) ([0-9a-f]{64})$/u.exec(
			readFileSync(path, "utf8").trim(),
		);
		return said?.[1] === id ? said[2] : undefined;
	} catch (failure: unknown) {
		console.warn(`[devhub] ${path} was not read: ${failureText(failure)}`);
		return undefined;
	}
}

const digestOf = (id: string, machine: string): string =>
	sha256Hex(`${id}\n${machine}`);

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

/**
 * Whether what `owner` made is `me`'s: it is marked so, or it is from before
 * owners and `me`'s own model names it (`named`).
 */
export function isOurs(
	owner: string | undefined,
	me: string,
	named: boolean,
): boolean {
	return owner === me || (owner === undefined && named);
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
