/**
 * Who is signed in to the page for a phone (`docs/web-ui.md`).
 *
 * A phone signs in by reading a QR code DevHub shows in its own window
 * (Settings → Phone): the code carries a one-time sign-in code, good for a
 * few minutes and once, kept only in memory. Redeeming it gives the phone a
 * session, good for a week, of two random secrets, asked for together: one in
 * an HttpOnly cookie, which no script reads but which a browser sends to every
 * server at the address whatever its port, and one the page keeps itself,
 * which only this page has (`web/pageSecret.ts`).
 *
 * Sessions outlive a restart: they are kept in the user-data directory, in
 * `web-sessions.json` (mode 0600), each by the SHA-256 of its secrets, never
 * the secrets themselves, so the file does not sign anyone in; a sign-out is on
 * disk before it is answered, so it is not undone by a crash. Nothing extends a
 * session: within its last day the page says so, and the person reads a new
 * code from DevHub's window. No request to the page can make a code; that
 * is the point of showing it on the machine.
 */

import type { Brand } from "../../model/brand.js";
import { sha256Hex, isSha256Hex } from "../../model/sha256.js";
import { asRecord } from "../../model/record.js";
import { Listeners } from "../../model/listeners.js";
import type { FileSaid } from "../storage/fileSaid.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import {
	goneOnWithout,
	JsonShapeRefused,
	eachRead,
	type LeaveOut,
	readJsonFile,
	recordForm,
} from "../storage/jsonFile.js";
import { CODE_MS, SESSION_MS } from "../../ipc/web.js";
import { writeFileAtomic } from "../../model/atomicFile.js";
import { USER_DATA_FILES } from "../storage/recordFiles.js";
import { DAY_MS } from "../../model/clock.js";

/** Within this much of its end, the page asks for a new sign-in. */
export const RENEW_WARNING_MS = DAY_MS;
/** At most this many sessions; the oldest goes first beyond it. */
const MAX_SESSIONS = 20;

export function webSessionsPath(userDataPath: string): string {
	return join(userDataPath, USER_DATA_FILES.webSessions);
}

/** Which sign-in of a phone it is, not a conversation's (`SessionId`). */
export type WebSessionId = Brand<string, "WebSessionId">;

export interface WebSession {
	readonly id: WebSessionId;
	readonly createdAt: number;
	readonly expiresAt: number;
}

interface StoredWebSession extends WebSession {
	/** SHA-256 of the cookie's secret, hex. */
	readonly hash: string;
	/** SHA-256 of the page's, hex. */
	readonly pageHash: string;
}

/** What a phone shows that it is signed in: both, or it is not. */
export interface PhoneSecrets {
	readonly cookie: string;
	readonly page: string;
}

const isHash = (value: unknown): boolean =>
	typeof value === "string" && isSha256Hex(value);

function hashOf(secret: string): string {
	return sha256Hex(secret);
}

function sameHash(a: string, b: string): boolean {
	const left = Buffer.from(a, "hex");
	const right = Buffer.from(b, "hex");
	return left.length === right.length && timingSafeEqual(left, right);
}

function isStored(value: unknown): value is StoredWebSession {
	const each = asRecord(value);
	return (
		each !== undefined &&
		typeof each["id"] === "string" &&
		isHash(each["hash"]) &&
		isHash(each["pageHash"]) &&
		typeof each["createdAt"] === "number" &&
		typeof each["expiresAt"] === "number"
	);
}

const SESSIONS = recordForm(2, "sessions");
/**
 * Its sessions have no secret the page keeps, so none of them is a sign-in:
 * each phone signs in once more, and its own page says so. The file is
 * DevHub's all the same, and the next sign-in writes it anew.
 */
const WITHOUT_PAGE_SECRETS = 1;

function decodeSessions(
	value: unknown,
	leaveOut: LeaveOut,
): StoredWebSession[] {
	if ((value as { version?: unknown } | null)?.version === WITHOUT_PAGE_SECRETS)
		return [];
	const rows = SESSIONS.body(value);
	if (!Array.isArray(rows))
		throw new JsonShapeRefused("it has no list of sessions");
	return eachRead(
		rows.entries(),
		leaveOut,
		([index]) => `${String(index + 1)} 台目のスマートフォンのサインイン`,
		([, row]: [number, unknown]) => {
			if (!isStored(row))
				throw new JsonShapeRefused("it is not a sign-in's hashes and times");
			return row;
		},
	);
}

export class WebSessions {
	readonly #path: string;
	readonly #now: () => number;
	#sessions: StoredWebSession[];
	/** Who is told that a phone was signed out (`onEnded`). */
	readonly #endedListeners = new Listeners<() => void>();
	/** Who is told that who is signed in changed (`onChanged`). */
	readonly #changedListeners = new Listeners<() => void>();
	/** Codes shown and not yet read: hash → when it stops being good. */
	readonly #codes = new Map<string, number>();
	/** Why the file could not be read at start, for the window to say. */
	readonly problem: FileSaid | undefined;

	constructor(path: string, now: () => number = Date.now) {
		this.#path = path;
		this.#now = now;
		const { sessions, problem, withoutSome } = WebSessions.#load(path);
		this.#sessions = sessions;
		this.problem = problem;
		// Written now: the next start has nothing of it to say again.
		if (withoutSome) this.#save();
	}

	static #load(path: string): {
		sessions: StoredWebSession[];
		problem?: FileSaid;
		withoutSome?: boolean;
	} {
		try {
			const { value, refused } = readJsonFile(
				path,
				decodeSessions,
				"すべてのスマートフォンをサインアウトしました",
			);
			return {
				sessions: value ?? [],
				...(refused === undefined
					? {}
					: { problem: refused, withoutSome: value !== undefined }),
			};
		} catch (error) {
			// The page for a phone is not what DevHub's start hangs on: it runs
			// with nobody signed in, and says so.
			return {
				sessions: [],
				problem: goneOnWithout(
					path,
					error,
					"どのスマートフォンもサインインしていない状態で始めました",
				),
			};
		}
	}

	#save(): void {
		writeFileAtomic(this.#path, SESSIONS.text(this.#sessions));
	}

	#prune(): boolean {
		const now = this.#now();
		const before = this.#sessions.length;
		this.#sessions = this.#sessions.filter((each) => each.expiresAt > now);
		for (const [hash, until] of this.#codes) {
			if (until <= now) this.#codes.delete(hash);
		}
		return this.#sessions.length !== before;
	}

	/** A new code for the window to show: good for `CODE_MS`, once. */
	mintCode(): { readonly code: string; readonly expiresAt: number } {
		this.#prune();
		const code = randomBytes(24).toString("base64url");
		const expiresAt = this.#now() + CODE_MS;
		this.#codes.set(hashOf(code), expiresAt);
		return { code, expiresAt };
	}

	/**
	 * A code read from the window, for a session: the secrets to keep in the
	 * cookie and in the page, and when it ends. Unknown, used or stale:
	 * undefined.
	 */
	redeem(
		code: string,
	):
		| { readonly secrets: PhoneSecrets; readonly session: WebSession }
		| undefined {
		this.#prune();
		const hash = hashOf(code);
		let found: string | undefined;
		for (const known of this.#codes.keys()) {
			if (sameHash(known, hash)) found = known;
		}
		if (found === undefined) return undefined;
		this.#codes.delete(found);
		const secrets: PhoneSecrets = {
			cookie: randomBytes(32).toString("base64url"),
			page: randomBytes(32).toString("base64url"),
		};
		const now = this.#now();
		const stored: StoredWebSession = {
			id: randomBytes(6).toString("hex") as WebSessionId,
			hash: hashOf(secrets.cookie),
			pageHash: hashOf(secrets.page),
			createdAt: now,
			expiresAt: now + SESSION_MS,
		};
		this.#sessions = [...this.#sessions, stored].slice(-MAX_SESSIONS);
		this.#changedListeners.tell();
		this.#save();
		return { secrets, session: publicOf(stored) };
	}

	/**
	 * Told as soon as a sign-in was ended, one phone's or every one's: what
	 * is open with it is to be let go (`stands` says which). Gives what stops
	 * the telling.
	 */
	onEnded(listener: () => void): () => void {
		return this.#endedListeners.add(listener);
	}

	/** Told as a phone signs in or out, not as a sign-in runs out. */
	onChanged(listener: () => void): () => void {
		return this.#changedListeners.add(listener);
	}

	/** The sign-ins left are kept, and whoever holds something of one ended lets go. */
	#ended(): void {
		// Told first: a file that cannot be written keeps no page open.
		this.#endedListeners.tell();
		this.#changedListeners.tell();
		this.#save();
	}

	/** The session that both of `secrets` are of, while it lasts. */
	check(secrets: PhoneSecrets): WebSession | undefined {
		if (this.#prune()) this.#trySave();
		const hash = hashOf(secrets.cookie);
		const pageHash = hashOf(secrets.page);
		const found = this.#sessions.find((each) => {
			// Both are always compared: how long it takes says nothing of either.
			const cookies = sameHash(each.hash, hash);
			const pages = sameHash(each.pageHash, pageHash);
			return cookies && pages;
		});
		return found === undefined ? undefined : publicOf(found);
	}

	/** Whether the session `id`, checked before, still lasts. */
	stands(id: WebSessionId): boolean {
		if (this.#prune()) this.#trySave();
		return this.#sessions.some((each) => each.id === id);
	}

	/** Sign out the phone of the session `id`. */
	end(id: WebSessionId): void {
		const before = this.#sessions.length;
		this.#sessions = this.#sessions.filter((each) => each.id !== id);
		if (this.#sessions.length !== before) this.#ended();
	}

	/** Sign out every phone, and forget the codes shown. */
	endAll(): void {
		this.#sessions = [];
		this.#codes.clear();
		this.#ended();
	}

	list(): readonly WebSession[] {
		if (this.#prune()) this.#trySave();
		return this.#sessions.map(publicOf);
	}

	#trySave(): void {
		try {
			this.#save();
		} catch {
			// Dropping an ended session from the file can wait for the next write.
		}
	}
}

function publicOf(stored: StoredWebSession): WebSession {
	return {
		id: stored.id,
		createdAt: stored.createdAt,
		expiresAt: stored.expiresAt,
	};
}
