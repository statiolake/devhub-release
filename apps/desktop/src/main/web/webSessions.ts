/**
 * Who is signed in to the page for a phone (`docs/web-ui.md`, "Signing in a
 * phone" and "Authentication and exposure").
 *
 * No request to the page can make a code.
 *
 * A session is two secrets, asked for together: a cookie, which no script
 * reads, and one the page keeps itself (`web/pageSecret.ts`). The file holds
 * their hashes, so it signs nobody in. A sign-out is on disk before it is
 * answered, so a crash does not undo it.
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
	readInPart,
} from "../storage/jsonFile.js";
import { type PhoneSignInWire, CODE_MS, SESSION_MS } from "../../ipc/web.js";
import { writeFileAtomic } from "../../model/atomicFile.js";
import { USER_DATA_FILES } from "../storage/recordFiles.js";
import { DAY_MS } from "../../model/clock.js";

/** Within this much of its end, the page asks for a new sign-in. */
export const RENEW_WARNING_MS = DAY_MS;
/** The oldest goes first beyond it. */
const MAX_SESSIONS = 20;

export function webSessionsPath(userDataPath: string): string {
	return join(userDataPath, USER_DATA_FILES.webSessions);
}

/** Which sign-in of a phone it is, not a conversation's (`SessionId`). */
export type WebSessionId = Brand<string, "WebSessionId">;

export interface WebSession extends PhoneSignInWire {
	readonly id: WebSessionId;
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

const newSecret = (): string => randomBytes(32).toString("base64url");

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
	readonly #endedListeners = new Listeners<() => void>();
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
		if (withoutSome) this.#save();
	}

	static #load(path: string): {
		sessions: StoredWebSession[];
		problem?: FileSaid;
		withoutSome?: boolean;
	} {
		try {
			const read = readJsonFile(
				path,
				decodeSessions,
				"すべてのスマートフォンをサインアウトしました",
			);
			return {
				sessions: read.value ?? [],
				...(read.refused === undefined
					? {}
					: { problem: read.refused, withoutSome: readInPart(read) }),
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

	mintCode(): { readonly code: string; readonly expiresAt: number } {
		this.#prune();
		const code = randomBytes(24).toString("base64url");
		const expiresAt = this.#now() + CODE_MS;
		this.#codes.set(sha256Hex(code), expiresAt);
		return { code, expiresAt };
	}

	/** Unknown, used or stale: `undefined`. */
	redeem(
		code: string,
	):
		| { readonly secrets: PhoneSecrets; readonly session: WebSession }
		| undefined {
		this.#prune();
		const hash = sha256Hex(code);
		let found: string | undefined;
		for (const known of this.#codes.keys()) {
			if (sameHash(known, hash)) found = known;
		}
		if (found === undefined) return undefined;
		this.#codes.delete(found);
		const secrets: PhoneSecrets = {
			cookie: newSecret(),
			page: newSecret(),
		};
		const now = this.#now();
		const stored: StoredWebSession = {
			id: randomBytes(6).toString("hex") as WebSessionId,
			hash: sha256Hex(secrets.cookie),
			pageHash: sha256Hex(secrets.page),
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

	#ended(): void {
		// Told first: a file that cannot be written keeps no page open.
		this.#endedListeners.tell();
		this.#changedListeners.tell();
		this.#save();
	}

	/** The session that both of `secrets` are of, while it lasts. */
	check(secrets: PhoneSecrets): WebSession | undefined {
		if (this.#prune()) this.#trySave();
		const hash = sha256Hex(secrets.cookie);
		const pageHash = sha256Hex(secrets.page);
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

	end(id: WebSessionId): void {
		const before = this.#sessions.length;
		this.#sessions = this.#sessions.filter((each) => each.id !== id);
		if (this.#sessions.length !== before) this.#ended();
	}

	/** Forgets the codes shown too. */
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
