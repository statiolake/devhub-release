/**
 * Which DevHub this is, for the sessions it makes: a random id kept in the
 * user-data directory (`docs/terminal-mode.md`, "Whose sessions a
 * sweep may close"). What a host's
 * server holds of two DevHubs has the same markers and even the same
 * control-socket path; this id alone tells them apart.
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
/** The owner id it is said of, and `digestOf` it and the machine's own id. */
export const OWNER_MACHINE_FILE = "devhub-owner-machine";

/** It is written into tmux's argv and config as is. */
export function isOwnerId(value: string): boolean {
	return /^[0-9a-f]{32}$/u.test(value);
}

/**
 * What the person says of an id that is another machine's; undefined when
 * nobody answered.
 */
export type OwnerMoved = "took-over" | "beside" | undefined;

export interface DevhubOwner {
	readonly id: string;
	/** Whether a DevHub ran on this data directory before this one. */
	readonly before: boolean;
	/**
	 * The file did not read, and `id` is new: what became of it, and of what the
	 * old id made.
	 */
	readonly unread?: string;
	/** Why it is not known that no other machine's DevHub goes by `id` too. */
	readonly doubted?: string;
}

export async function devhubOwner(
	directory: string,
	parts: {
		/** Undefined where the machine does not say. */
		readonly machine: () => Promise<string | undefined>;
		/**
		 * Whether this data directory's DevHub was on a host, the third machine two
		 * of one id would both go to.
		 */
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

/** Undefined where `path` says none of this id. */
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

function leftAlone(what: string, owner: string | undefined): PortFailure {
	return portFailure("conflict", {
		reason: {
			message: `${what} is ${owner === undefined ? "no DevHub's own yet" : `another DevHub's (${owner})`}, so this DevHub does not touch it`,
			shown:
				"このターミナルのセッションは別の DevHub のものなので、この DevHub からは操作しません。それを開いている DevHub から操作してください。",
		},
	});
}

/** Not another DevHub's: `me`'s, or from before owners. */
export function isNotAnothers(owner: string | undefined, me: string): boolean {
	return owner === undefined || owner === me;
}

/** Marked as `me`'s, or from before owners and `named` by `me`'s own model. */
export function isOurs(
	owner: string | undefined,
	me: string,
	named: boolean,
): boolean {
	return owner === me || (owner === undefined && named);
}

export function refuseAnothers(
	what: string,
	owner: string | undefined,
	me: string,
): void {
	if (!isNotAnothers(owner, me)) throw leftAlone(what, owner);
}

/** Not `me`'s is refused, what nobody has adopted yet too. */
export function refuseEnding(
	what: string,
	owner: string | undefined,
	me: string,
): void {
	if (owner !== me) throw leftAlone(what, owner);
}

/** Whether `what` is to be made `me`'s: not when it is already. */
export function toAdopt(
	what: string,
	owner: string | undefined,
	me: string,
): boolean {
	refuseAnothers(what, owner, me);
	return owner === undefined;
}
