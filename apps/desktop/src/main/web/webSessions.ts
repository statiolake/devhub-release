/**
 * Who is signed in to the page for a phone (`docs/web-ui.md`).
 *
 * A phone signs in by reading a QR code DevHub shows in its own window
 * (Settings → Phone): the code carries a one-time sign-in code, good for a
 * few minutes and once, kept only in memory. Redeeming it gives the phone a
 * session — a random secret in an HttpOnly cookie — good for a week.
 *
 * Sessions outlive a restart: they are kept in the user-data directory, in
 * `web-sessions.json` (mode 0600), each by the SHA-256 of its secret, never
 * the secret itself, so the file does not sign anyone in. Nothing extends a
 * session: within its last day the page says so, and the person reads a new
 * code from DevHub's window. No request to the page can make a code; that
 * is the point of showing it on the machine.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
	chmodSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

/** How long a session lasts. */
export const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
/** Within this much of its end, the page asks for a new sign-in. */
export const RENEW_WARNING_MS = 24 * 60 * 60 * 1000;
/** How long a code shown in the window may be read. */
export const CODE_MS = 5 * 60 * 1000;
/** At most this many sessions; the oldest goes first beyond it. */
const MAX_SESSIONS = 20;

export function webSessionsPath(userDataPath: string): string {
	return join(userDataPath, "web-sessions.json");
}

export interface WebSession {
	readonly id: string;
	readonly createdAt: number;
	readonly expiresAt: number;
}

interface StoredSession extends WebSession {
	/** SHA-256 of the secret, hex. */
	readonly hash: string;
}

function hashOf(secret: string): string {
	return createHash("sha256").update(secret).digest("hex");
}

function sameHash(a: string, b: string): boolean {
	const left = Buffer.from(a, "hex");
	const right = Buffer.from(b, "hex");
	return left.length === right.length && timingSafeEqual(left, right);
}

function isStored(value: unknown): value is StoredSession {
	if (typeof value !== "object" || value === null) return false;
	const each = value as Record<string, unknown>;
	return (
		typeof each["id"] === "string" &&
		typeof each["hash"] === "string" &&
		/^[0-9a-f]{64}$/.test(each["hash"]) &&
		typeof each["createdAt"] === "number" &&
		typeof each["expiresAt"] === "number"
	);
}

export class WebSessions {
	readonly #path: string;
	readonly #now: () => number;
	#sessions: StoredSession[];
	/** Codes shown and not yet read: hash → when it stops being good. */
	readonly #codes = new Map<string, number>();
	/** Why the file could not be read at start, for the window to say. */
	readonly problem: string | undefined;

	constructor(path: string, now: () => number = Date.now) {
		this.#path = path;
		this.#now = now;
		const { sessions, problem } = WebSessions.#load(path);
		this.#sessions = sessions;
		this.problem = problem;
	}

	static #load(path: string): {
		sessions: StoredSession[];
		problem?: string;
	} {
		let text: string;
		try {
			text = readFileSync(path, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				return { sessions: [] };
			}
			return {
				sessions: [],
				problem: `サインイン情報を読めませんでした: ${(error as Error).message}`,
			};
		}
		try {
			const parsed = JSON.parse(text) as { sessions?: unknown };
			const rows = Array.isArray(parsed.sessions) ? parsed.sessions : [];
			return { sessions: rows.filter(isStored) };
		} catch {
			return {
				sessions: [],
				problem:
					"サインイン情報のファイルが壊れていたため、すべてサインアウトしました。",
			};
		}
	}

	#save(): void {
		mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
		const temporary = `${this.#path}.${process.pid}.tmp`;
		writeFileSync(
			temporary,
			`${JSON.stringify({ version: 1, sessions: this.#sessions }, null, "\t")}\n`,
			{ mode: 0o600 },
		);
		chmodSync(temporary, 0o600);
		renameSync(temporary, this.#path);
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
	 * A code read from the window, for a session: the secret to keep in the
	 * cookie, and when it ends. Unknown, used or stale: undefined.
	 */
	redeem(
		code: string,
	): { readonly secret: string; readonly session: WebSession } | undefined {
		this.#prune();
		const hash = hashOf(code);
		let found: string | undefined;
		for (const known of this.#codes.keys()) {
			if (sameHash(known, hash)) found = known;
		}
		if (found === undefined) return undefined;
		this.#codes.delete(found);
		const secret = randomBytes(32).toString("base64url");
		const now = this.#now();
		const stored: StoredSession = {
			id: randomBytes(6).toString("hex"),
			hash: hashOf(secret),
			createdAt: now,
			expiresAt: now + SESSION_MS,
		};
		this.#sessions = [...this.#sessions, stored].slice(-MAX_SESSIONS);
		this.#save();
		return { secret, session: publicOf(stored) };
	}

	/** The session a cookie's secret is, while it lasts. */
	check(secret: string): WebSession | undefined {
		if (this.#prune()) this.#trySave();
		const hash = hashOf(secret);
		const found = this.#sessions.find((each) => sameHash(each.hash, hash));
		return found === undefined ? undefined : publicOf(found);
	}

	/** Sign out the phone with this secret. */
	end(secret: string): void {
		const hash = hashOf(secret);
		const before = this.#sessions.length;
		this.#sessions = this.#sessions.filter(
			(each) => !sameHash(each.hash, hash),
		);
		if (this.#sessions.length !== before) this.#save();
	}

	/** Sign out every phone, and forget the codes shown. */
	endAll(): void {
		this.#sessions = [];
		this.#codes.clear();
		this.#save();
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

function publicOf(stored: StoredSession): WebSession {
	return {
		id: stored.id,
		createdAt: stored.createdAt,
		expiresAt: stored.expiresAt,
	};
}
