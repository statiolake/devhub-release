/**
 * A folder DevHub follows. The extension host does so with this too
 * (`extensionHost/lsp/rootWatcher.ts`), which is why this imports nothing of
 * main's.
 *
 * `Following` is the rule, whatever the watch is made of (`fs.watch` here, a
 * poll on another machine):
 * - One that ends is begun again by itself, after a pause that grows from
 *   `FIRST_PAUSE_MS` to `LAST_PAUSE_MS`, for as long as it is wanted.
 * - What happened while nothing followed it was missed, so everything is read
 *   anew (`anew`): when it ends, at each try while it cannot be followed, and
 *   when it is followed again.
 * - One that still cannot be followed after `SAID_AFTER` tries is said
 *   (`trouble`), until it is followed again. A folder that is not there is not:
 *   whoever reads it finds it gone and says so in its own words.
 *
 * Node says very little of a watch that no longer sees anything: a folder
 * removed or replaced ends in a `rename` naming the folder itself, one whose
 * parent was replaced in nothing at all, and neither is an `error`. So
 * `followFolder` remembers which folder is watched, and compares it with the
 * one at its path: when it names itself, and every `LOOK_MS`.
 */

import { meansAbsent } from "../../model/meansAbsent.js";
import { isDenied } from "../../model/isMissing.js";
import {
	statSync,
	watch,
	type BigIntStats,
	type FSWatcher,
	type Stats,
	type WatchEventType,
} from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { failureStack, failureText } from "../../model/failure.js";
import { Listeners } from "../../model/listeners.js";
import { REREAD_EVERY_MS } from "../../model/unfollowedWords.js";

export const FIRST_PAUSE_MS = 250;
export const LAST_PAUSE_MS = REREAD_EVERY_MS;
export const SAID_AFTER = 4;
export const LOOK_MS = 10_000;
const ANSWER_MS = 5_000;

/** Why a folder is not followed; `undefined`: it is again, or no longer has to be. */
export type FollowFailed = (failure: unknown) => void;

export interface FolderWatch {
	close(): void;
}

export interface FollowingPorts {
	/** For the log. */
	readonly what: string;
	/** Follow it (again); the watch it answers with says its own end with `lost`. */
	begin(): Promise<FolderWatch>;
	/** What happened was missed. */
	anew(): void;
	trouble: FollowFailed;
	/** Whether why it cannot be followed is said already (a machine that does not answer). */
	saidElsewhere?(): boolean;
}

export class Following {
	readonly #ports: FollowingPorts;
	#held: FolderWatch | undefined;
	#heldSince = 0;
	#tries = 0;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#trying = false;
	/** Asked for `again` while a try was under way: that try may be too early. */
	#onceMore = false;
	#closed = false;
	/** In words. */
	#said: string | undefined;

	constructor(ports: FollowingPorts) {
		this.#ports = ports;
	}

	/** The first watch, which its owner made. */
	began(held: FolderWatch): void {
		this.#held = held;
		this.#heldSince = Date.now();
	}

	/** The watch at work sees nothing any more. */
	lost(failure: unknown): void {
		if (this.#closed || this.#held === undefined) return;
		this.#held.close();
		this.#held = undefined;
		// One that ends again soon after each beginning is not begun ever
		// faster; a folder removed and made again is no failure of the watch.
		if (isGone(failure) || Date.now() - this.#heldSince > LAST_PAUSE_MS)
			this.#tries = 0;
		this.#wait(failure);
		this.#ports.anew();
	}

	failed(failure: unknown): void {
		if (this.#closed) return;
		this.#wait(failure);
		if (!this.#quiet(failure)) this.#ports.anew();
	}

	/** Try now rather than when the pause is over. */
	again(): void {
		if (this.#closed || this.#held !== undefined) return;
		this.#tries = 0;
		if (this.#trying) {
			this.#onceMore = true;
			return;
		}
		if (this.#timer !== undefined) clearTimeout(this.#timer);
		void this.#try();
	}

	close(): void {
		this.#closed = true;
		if (this.#timer !== undefined) clearTimeout(this.#timer);
		this.#held?.close();
		this.#held = undefined;
		this.#say(undefined);
	}

	#quiet(failure: unknown): boolean {
		return isGone(failure) || this.#ports.saidElsewhere?.() === true;
	}

	#wait(failure: unknown): void {
		this.#tries += 1;
		if (this.#quiet(failure)) this.#say(undefined);
		else if (this.#tries >= SAID_AFTER) this.#say(failure);
		this.#timer = setTimeout(
			() => void this.#try(),
			Math.min(FIRST_PAUSE_MS * 2 ** (this.#tries - 1), LAST_PAUSE_MS),
		);
	}

	async #try(): Promise<void> {
		this.#timer = undefined;
		this.#trying = true;
		this.#onceMore = false;
		let held: FolderWatch;
		try {
			held = await this.#ports.begin();
		} catch (failure: unknown) {
			this.#trying = false;
			this.failed(failure);
			if (this.#onceMore) this.again();
			return;
		}
		this.#trying = false;
		if (this.#closed) {
			held.close();
			return;
		}
		this.began(held);
		this.#say(undefined);
		this.#ports.anew();
	}

	#say(failure: unknown): void {
		const words = failure === undefined ? undefined : failureText(failure);
		if (words === this.#said) return;
		this.#said = words;
		if (failure !== undefined)
			console.error(
				`[devhub] ${this.#ports.what} is not followed`,
				failureStack(failure),
			);
		this.#ports.trouble(failure);
	}
}

/** That `folder` is not there, or is not the folder that was watched. */
export function goneFailure(folder: string, message = "does not exist"): Error {
	return Object.assign(new Error(`${folder} ${message}`), { code: "ENOENT" });
}

export function isGone(failure: unknown): boolean {
	return meansAbsent(failure);
}

export interface FollowFolder {
	readonly folder: string;
	/** Everything under it, not only its own entries. */
	readonly recursive?: boolean;
	/** Where the folder is now, asked before each new beginning; `folder` without it. */
	where?(): Promise<string>;
	/** The entry's name, when the platform says it. */
	changed(name: string | null): void;
	anew(): void;
	trouble: FollowFailed;
}

/**
 * What changes after this returns is told, or read anew (`interrupted`). The
 * first look asks the disk on main's own thread, so a folder of a disk that may
 * not answer is read before it is followed; each later one is asked for on
 * another thread first.
 */
export function followFolder(asked: FollowFolder): FolderWatch {
	let folder = asked.folder;
	let disk = folder;
	let closed = false;
	const watched = (): FolderWatch => {
		const held = watchFolder({
			folder,
			recursive: asked.recursive ?? false,
			looked: true,
			changed: asked.changed,
			missed: (since) => {
				void anyChange(folder, since, asked.recursive ?? false).then((any) => {
					if (any && !closed) asked.anew();
				});
			},
			ended: (failure) => {
				following.lost(failure);
			},
		});
		disk = held.disk;
		return held;
	};
	const following = new Following({
		what: asked.folder,
		begin: async () => {
			if (silent.has(disk)) throw unanswered(folder);
			folder = (await asked.where?.()) ?? asked.folder;
			await askDisk(folder, disk);
			return watched();
		},
		anew: asked.anew,
		trouble: asked.trouble,
	});
	try {
		following.began(watched());
	} catch (failure: unknown) {
		following.failed(failure);
	}
	return {
		close: () => {
			closed = true;
			following.close();
		},
	};
}

export interface WatchFolder {
	readonly folder: string;
	readonly recursive: boolean;
	/**
	 * Compare it with the folder at its path every `LOOK_MS`. Not needed of
	 * one whose parent is watched too: that says when it is replaced.
	 */
	readonly looked: boolean;
	/** The entry's name, when the platform says it, and whether it came or went. */
	changed(name: string | null, event: WatchEventType): void;
	/** What another watch's coming or going may have lost of it from `since` on (epoch milliseconds, `interrupted`): look for it. */
	missed(since: number): void;
	/** It sees nothing any more: said once, and the watch is still to be closed. */
	ended(failure: unknown): void;
}

/** Throws when there is no such folder to watch. */
export function watchFolder(
	asked: WatchFolder,
): FolderWatch & { readonly disk: string } {
	const { folder } = asked;
	const found = statSync(folder, { bigint: true });
	let over = false;
	const one: Watched = {
		folder,
		disk: String(found.dev),
		identity: identityOf(folder, found),
		ended: (failure) => {
			if (over) return;
			over = true;
			asked.ended(failure);
		},
	};
	const watcher: FSWatcher = watch(
		folder,
		{ recursive: asked.recursive },
		(event, name) => {
			if (over) return;
			if (name === null || name === "" || name === basename(folder))
				void look(one);
			asked.changed(
				name === "" ? null : name,
				event === "rename" ? "rename" : "change",
			);
		},
	);
	watcher.on("error", one.ended);
	if (asked.looked) follow(one);
	const begun = interrupted();
	const noLongerAtWork = atWork.add((since) => {
		asked.missed(Math.max(since, begun));
	});
	return {
		disk: one.disk,
		close: () => {
			noLongerAtWork();
			interrupted();
			over = true;
			unfollow(one);
			watcher.close();
		},
	};
}

const atWork = new Listeners<(since: number) => void>();
/**
 * How long after the last watch began or ended each looks for what it was not
 * told.
 */
export const INTERRUPTED_MS = 1_000;
/** How long the system holds an event before it tells it (libuv's `latency`), rounded up. */
const HELD_MS = 100;
/** Since when changes may not have been told, while that is so. */
let untoldSince: number | undefined;
let lookAgain: ReturnType<typeof setTimeout> | undefined;

/**
 * A watch began or ends now, the time it answers. On macOS that interrupts
 * every other: libuv keeps one FSEvents stream for all of a thread's, and for
 * each that comes or goes it throws that stream away, with the events it
 * holds, and makes another that tells what happens from then on, on a thread
 * of its own and after `fs.watch` has returned (`uv__fsevents_reschedule`).
 * So once it has had the time to, each looks for what it was not told of.
 */
function interrupted(): number {
	const now = Date.now();
	if (process.platform !== "darwin") return now;
	untoldSince ??= now - HELD_MS;
	if (lookAgain !== undefined) clearTimeout(lookAgain);
	lookAgain = setTimeout(() => {
		const since = untoldSince ?? now;
		untoldSince = undefined;
		lookAgain = undefined;
		atWork.tell(since);
	}, INTERRUPTED_MS);
	lookAgain.unref();
	return now;
}

interface ChangedEntry {
	readonly path: string;
	readonly stats: Stats;
}

/**
 * `folder` and what is in it, under each folder there that `enters` too, as
 * far as it changed since `since`: a file written, put there or given
 * another mode, a folder an entry came to or went from (one not entered: one
 * made). What went is not known, only the folder it was in. One that is gone meanwhile, or that this
 * user may not read, is passed over; it throws for any other failure.
 */
export async function* changedSince(
	folder: string,
	since: number,
	enters: (name: string) => boolean,
): AsyncGenerator<ChangedEntry> {
	try {
		const stats = await lstat(folder);
		if (stats.mtimeMs >= since) yield { path: folder, stats };
		for (const entry of await readdir(folder, { withFileTypes: true })) {
			const path = join(folder, entry.name);
			if (entry.isDirectory() && enters(entry.name)) {
				yield* changedSince(path, since, enters);
				continue;
			}
			const at = await lstat(path).catch((failure: unknown) => {
				if (isGone(failure)) return undefined;
				throw failure;
			});
			if (at === undefined) continue;
			const time = at.isDirectory() ? at.birthtimeMs : at.ctimeMs;
			if (time >= since) yield { path, stats: at };
		}
	} catch (failure: unknown) {
		if (!isGone(failure) && !isDenied(failure)) throw failure;
	}
}

/** Where that cannot be told, yes: whoever reads the folder says why. */
async function anyChange(
	folder: string,
	since: number,
	recursive: boolean,
): Promise<boolean> {
	try {
		const { done } = await changedSince(folder, since, () => recursive).next();
		return done !== true;
	} catch {
		return true;
	}
}

interface Watched extends Pick<WatchFolder, "folder" | "ended"> {
	readonly disk: string;
	readonly identity: string;
}

const followed = new Set<Watched>();
let looks: ReturnType<typeof setInterval> | undefined;
let looking = false;

function follow(one: Watched): void {
	followed.add(one);
	looks ??= setInterval(() => void lookAtFollowed(), LOOK_MS);
	looks.unref();
}

function unfollow(one: Watched): void {
	followed.delete(one);
	if (followed.size > 0 || looks === undefined) return;
	clearInterval(looks);
	looks = undefined;
}

/** The disks that have not answered are asked nothing more until they do. */
const silent = new Set<string>();

/**
 * Fails once the disk has not answered for `ANSWER_MS`. Until it does, whatever
 * else is asked of that disk fails at once (`fileThreads.ts` says why).
 */
async function askDisk(folder: string, disk: string): Promise<BigIntStats> {
	if (silent.has(disk)) throw unanswered(folder);
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			silent.add(disk);
			reject(unanswered(folder));
		}, ANSWER_MS);
		stat(folder, { bigint: true })
			.finally(() => {
				clearTimeout(timer);
				silent.delete(disk);
			})
			.then(resolve, reject);
	});
}

function unanswered(folder: string): Error {
	return new Error(`ETIMEDOUT: the disk of ${folder} does not answer`);
}

export async function lookAtFollowed(): Promise<void> {
	if (looking) return;
	looking = true;
	try {
		for (const one of [...followed]) await look(one);
	} finally {
		looking = false;
	}
}

async function look(one: Watched): Promise<void> {
	let failure: unknown;
	try {
		const now = await askDisk(one.folder, one.disk);
		if (identityOf(one.folder, now) === one.identity) return;
		failure = goneFailure(one.folder, "was replaced");
	} catch (error: unknown) {
		failure = error;
	}
	one.ended(failure);
}

/** Which folder it is: a number is given again once its folder is removed, its birth is not. */
function identityOf(
	folder: string,
	found: Pick<BigIntStats, "dev" | "ino" | "birthtimeNs" | "isDirectory">,
): string {
	if (!found.isDirectory()) throw goneFailure(folder, "is not a folder");
	return `${String(found.dev)}:${String(found.ino)}:${String(found.birthtimeNs)}`;
}
