/**
 * Every request to a model, one row each, in a SQLite database
 * (`token-usage.db`): the one place what was used is kept and summed from,
 * whether a plan or the API key paid.
 *
 * **One request, one row.** A row is its CLI's key for the request
 * (`UsageEvent.key`). It is told of more than once — live, as the answer
 * arrives; by the transcript, a line per block; by the transcript of a
 * session forked or gone on with — and a later saying only raises a count
 * that was short. A request once paid for by the API stays so. The session
 * that said it first keeps it.
 *
 * **Nothing is let go of.** A transcript that is deleted or rewritten takes
 * no row with it: what was used was used. `files` alone, how far each
 * transcript was read, is pruned.
 *
 * Every write is on main's thread, for it is a row or a file's rows: the
 * database is in WAL mode and waits for the disk at a checkpoint only.
 */

import { named } from "../../model/cutText.js";
import { chmodSync, closeSync, mkdirSync, openSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import type { TranscriptOf } from "../agent/conversation/claude/sessionFiles.js";
import type { ListedFile } from "./transcriptMachine.js";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { PRIVATE_FILE, PRIVATE_FOLDER } from "../../model/atomicFile.js";
import { asSessionId } from "../../model/ids.js";
import { isMachineId, type MachineId } from "../../model/machineId.js";
import type { SessionOwner } from "../../model/tokenReport.js";
import type {
	UsageEvent,
	UsageRecord,
	SessionKey,
} from "../../model/tokenRequest.js";
import {
	type TokenCli,
	type TranscriptState,
} from "../../model/tokenTranscripts.js";
import type { FileSaid } from "../storage/fileSaid.js";
import {
	saidWithoutSome,
	freeAside,
	JsonShapeRefused,
	eachRead,
	goneOnUnread,
	goneOnWithout,
	isNewer,
	JsonNewer,
	type RecordLeftOut,
} from "../storage/jsonFile.js";

export const USAGE_DB_VERSION = 1;

const SCHEMA = `
CREATE TABLE sessions (
	id INTEGER PRIMARY KEY,
	machine TEXT NOT NULL,
	cli TEXT NOT NULL,
	session TEXT NOT NULL,
	cwd TEXT,
	owner TEXT,
	UNIQUE (machine, cli, session)
);
CREATE TABLE requests (
	key TEXT PRIMARY KEY,
	at INTEGER NOT NULL,
	session INTEGER NOT NULL REFERENCES sessions (id),
	subagent TEXT,
	model TEXT NOT NULL,
	input INTEGER NOT NULL,
	output INTEGER NOT NULL,
	cache_read INTEGER NOT NULL,
	cache_write_5m INTEGER NOT NULL,
	cache_write_1h INTEGER NOT NULL,
	fast INTEGER NOT NULL,
	api INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX requests_at ON requests (at);
CREATE INDEX requests_api ON requests (at) WHERE api = 1;
CREATE TABLE subagents (
	session INTEGER NOT NULL REFERENCES sessions (id),
	subagent TEXT NOT NULL,
	label TEXT NOT NULL,
	PRIMARY KEY (session, subagent)
) WITHOUT ROWID;
CREATE TABLE files (
	machine TEXT NOT NULL,
	path TEXT NOT NULL,
	cli TEXT NOT NULL,
	read_to INTEGER NOT NULL,
	mtime INTEGER NOT NULL,
	state TEXT NOT NULL,
	PRIMARY KEY (machine, path)
) WITHOUT ROWID;
PRAGMA user_version = ${String(USAGE_DB_VERSION)};
`;

/** What is left out, as its notice calls it: what a session used. */
export const usageOf = (session: unknown) =>
	`セッション ${named(String(session))} の使用量`;

/** A row of `sessions` that does not read. */
interface SessionLeftOut extends RecordLeftOut {
	readonly id: number;
}

/** What `take` makes of each row; those it refuses, with why. */
function eachUnread(
	rows: Iterable<Record<string, unknown>>,
	take: (row: Record<string, unknown>) => void,
) {
	const unread: SessionLeftOut[] = [];
	for (const row of rows)
		eachRead(
			[row],
			(record, why) => unread.push({ id: Number(row["id"]), record, why }),
			() => usageOf(row["session"]),
			take,
		);
	return unread;
}

function sessionOfRow(row: Record<string, unknown>): StoredUsageSession {
	const { machine, session, cwd, owner } = row;
	const id = asSessionId(session);
	if (!isMachineId(machine) || id === undefined)
		throw new JsonShapeRefused(
			`it is of ${JSON.stringify([machine, session])}, which is no session on a machine`,
		);
	return {
		id: Number(row["id"]),
		machine,
		cli: row["cli"] as TokenCli,
		session: id,
		cwd: (cwd as string | null) ?? undefined,
		owner: owner === null ? undefined : (parsed(owner) as SessionOwner),
	};
}

/** The JSON of a column. */
function parsed(text: unknown): unknown {
	try {
		return JSON.parse(String(text));
	} catch (error: unknown) {
		if (error instanceof SyntaxError)
			throw new JsonShapeRefused("who ran it is not JSON");
		throw error;
	}
}

/** How far a transcript was read, and what its lines said besides usage. */
export interface ReadFile {
	/** The byte after the last whole line read. */
	readonly readTo: number;
	readonly state: TranscriptState;
}

/** What is known of a session besides its requests. */
export type AboutSession = Pick<
	UsageRecord,
	"cwd" | "subagent" | "subagentLabel"
>;

interface StoredUsageSession extends SessionKey {
	readonly id: number;
	cwd: string | undefined;
	owner: SessionOwner | undefined;
}

/** A session, and who ran it. */
export interface OwnedSession extends SessionKey {
	readonly owner: SessionOwner;
}

const nameOf = ({ machine, cli, session }: SessionKey) =>
	`${machine}\u0000${cli}\u0000${session}`;

/** What is said of the requests when the database cannot be used. */
const LOST = "使用したトークンは、残っているトランスクリプトから数え直します";

export class UsageStore {
	readonly #db: DatabaseSync;
	readonly #sessions = new Map<string, StoredUsageSession>();
	readonly #byId = new Map<number, StoredUsageSession>();
	readonly #statements = new Map<string, StatementSync>();
	/** The rows of `sessions` that do not read, none of whose requests is counted. */
	#unread: readonly SessionLeftOut[] = [];

	private constructor(db: DatabaseSync) {
		this.#db = db;
		const version = this.#version();
		if (isNewer(version, USAGE_DB_VERSION))
			throw new JsonNewer(version, USAGE_DB_VERSION);
		db.exec(
			"PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 1000;",
		);
		if (version === 0) this.#whole(() => db.exec(SCHEMA));
		this.#readSessions();
	}

	/** The database at `path`; none: in memory alone, for a test. */
	static in(path = ":memory:"): UsageStore {
		const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
		if (path !== ":memory:") {
			mkdirSync(dirname(path), { recursive: true, mode: PRIVATE_FOLDER });
			// Made private before SQLite opens it: its journals take its mode.
			closeSync(openSync(path, "a", PRIVATE_FILE));
			chmodSync(path, PRIVATE_FILE);
		}
		const db = new DatabaseSync(path);
		try {
			return new UsageStore(db);
		} catch (error: unknown) {
			db.close();
			throw error;
		}
	}

	/**
	 * The database at `path`, or, where that one cannot be used, what goes on
	 * without it: one that does not read is set aside for a new one; a newer
	 * DevHub's, or one that cannot be opened, stays as it is. A session in it
	 * that does not read is let go of, a copy with it kept.
	 */
	static open(path: string): {
		readonly store: UsageStore;
		readonly refused: FileSaid | undefined;
	} {
		try {
			const store = UsageStore.in(path);
			return { store, refused: store.#letGoUnread(path) };
		} catch (error: unknown) {
			const damaged = [SQLITE_CORRUPT, SQLITE_NOTADB].includes(
				Number((error as { errcode?: unknown }).errcode),
			);
			if (!damaged && !(error instanceof JsonNewer))
				return {
					store: UsageStore.in(),
					refused: goneOnWithout(path, error, LOST),
				};
			const refused = goneOnUnread(path, error, LOST);
			if (!damaged) return { store: UsageStore.in(), refused };
			// What is left of the one set aside is no part of a new one.
			for (const end of ["-wal", "-shm"]) rmSync(path + end, { force: true });
			return { store: UsageStore.in(path), refused };
		}
	}

	close(): void {
		this.#db.close();
	}

	#sql(text: string): StatementSync {
		let made = this.#statements.get(text);
		if (made === undefined) {
			made = this.#db.prepare(text);
			this.#statements.set(text, made);
		}
		return made;
	}

	/** All that `write` does, or none of it. */
	#whole(write: () => void): void {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			write();
			this.#db.exec("COMMIT");
		} catch (error: unknown) {
			// A full disk may have ended it already.
			if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
			this.#readSessions();
			throw error;
		}
	}

	/** The version of the schema the database was written with; 0: nothing written yet. */
	#version(): number {
		return Number(
			this.#db.prepare("PRAGMA user_version").get()?.["user_version"],
		);
	}

	#readSessions(): void {
		this.#sessions.clear();
		this.#byId.clear();
		this.#unread = [];
		if (this.#version() === 0) return;
		this.#unread = eachUnread(
			this.#db.prepare("SELECT * FROM sessions").iterate(),
			(row) => this.#known(sessionOfRow(row)),
		);
	}

	/**
	 * The sessions that did not read, and their requests, out of the database at
	 * `path`: the next start has nothing of it to say again. What was in it is in
	 * the copy.
	 */
	#letGoUnread(path: string): FileSaid | undefined {
		const unread = this.#unread;
		if (unread.length === 0) return undefined;
		const copy = freeAside(path);
		// Not a link, as of a file that is replaced whole: this one is written in place.
		this.#sql("VACUUM INTO ?").run(copy);
		this.#whole(() => {
			for (const { id } of unread) {
				this.#sql("DELETE FROM requests WHERE session = ?").run(id);
				this.#sql("DELETE FROM subagents WHERE session = ?").run(id);
				this.#sql("DELETE FROM sessions WHERE id = ?").run(id);
			}
		});
		this.#unread = [];
		return saidWithoutSome(path, unread, copy);
	}

	#known(session: StoredUsageSession): StoredUsageSession {
		this.#sessions.set(nameOf(session), session);
		this.#byId.set(session.id, session);
		return session;
	}

	#session(key: SessionKey): StoredUsageSession {
		const known = this.#sessions.get(nameOf(key));
		if (known !== undefined) return known;
		const { lastInsertRowid } = this.#sql(
			"INSERT INTO sessions (machine, cli, session) VALUES (?, ?, ?)",
		).run(key.machine, key.cli, key.session);
		return this.#known({
			...key,
			id: Number(lastInsertRowid),
			cwd: undefined,
			owner: undefined,
		});
	}

	/** Who ran a session, once DevHub saw it. */
	ownerOf(key: SessionKey): SessionOwner | undefined {
		return this.#sessions.get(nameOf(key))?.owner;
	}

	#own(key: SessionKey, owner: SessionOwner): void {
		const session = this.#session(key);
		const text = JSON.stringify(owner);
		if (JSON.stringify(session.owner) === text) return;
		this.#sql("UPDATE sessions SET owner = ? WHERE id = ?").run(
			text,
			session.id,
		);
		session.owner = owner;
	}

	/** DevHub sees these sessions run by these. */
	owned(sessions: readonly OwnedSession[]): void {
		if (sessions.length === 0) return;
		this.#whole(() => {
			for (const { owner, ...key } of sessions) this.#own(key, owner);
		});
	}

	/** The folder a session ran in, and what a subagent of it was asked. */
	about(key: SessionKey, said: AboutSession): void {
		this.#whole(() => this.#about(this.#session(key), said));
	}

	#about(
		session: StoredUsageSession,
		{ cwd, subagent, subagentLabel }: AboutSession,
	): void {
		if (cwd !== undefined && cwd !== session.cwd) {
			this.#sql("UPDATE sessions SET cwd = ? WHERE id = ?").run(
				cwd,
				session.id,
			);
			session.cwd = cwd;
		}
		if (subagent !== undefined && subagentLabel !== undefined)
			this.#sql("INSERT OR REPLACE INTO subagents VALUES (?, ?, ?)").run(
				session.id,
				subagent,
				subagentLabel,
			);
	}

	/** Requests heard as they were answered. */
	heard(
		requests: readonly (SessionKey &
			Partial<Pick<OwnedSession, "owner">> & {
				readonly request: UsageEvent;
				readonly api: boolean;
			})[],
	): void {
		this.#whole(() => {
			for (const { owner, request, api, ...key } of requests) {
				if (owner !== undefined) this.#own(key, owner);
				this.#put(this.#session(key), request, api, "live");
			}
		});
	}

	/** What was read of a transcript, and how far that is. */
	read(
		file: SessionKey & TranscriptOf & Pick<ListedFile, "path">,
		read: ReadFile &
			Pick<ListedFile, "mtimeMs"> &
			Pick<AboutSession, "subagentLabel"> & {
				readonly events: readonly UsageEvent[];
			},
		billed: (request: UsageEvent) => boolean,
	): void {
		this.#whole(() => {
			const session = this.#session(file);
			const { cwd } = read.state;
			this.#about(session, {
				// A subagent can work in another folder than its session.
				...(cwd === undefined ||
				(file.subagent !== undefined && session.cwd !== undefined)
					? {}
					: { cwd }),
				...(file.subagent === undefined || read.subagentLabel === undefined
					? {}
					: { subagent: file.subagent, subagentLabel: read.subagentLabel }),
			});
			for (const event of read.events) {
				const subagent = event.subagent ?? file.subagent;
				this.#put(
					session,
					subagent === undefined ? event : { ...event, subagent },
					billed(event),
					"transcript",
				);
			}
			this.#sql("INSERT OR REPLACE INTO files VALUES (?, ?, ?, ?, ?, ?)").run(
				file.machine,
				file.path,
				file.cli,
				read.readTo,
				Math.floor(read.mtimeMs),
				JSON.stringify(read.state),
			);
		});
	}

	/**
	 * The transcript names the model and the subagent as they are; what was
	 * heard live, only as they were known then.
	 */
	#put(
		session: StoredUsageSession,
		event: UsageEvent,
		api: boolean,
		from: "live" | "transcript",
	): void {
		const { counts } = event;
		this.#sql(
			`INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (key) DO UPDATE SET
				input = max(input, excluded.input),
				output = max(output, excluded.output),
				cache_read = max(cache_read, excluded.cache_read),
				cache_write_5m = max(cache_write_5m, excluded.cache_write_5m),
				cache_write_1h = max(cache_write_1h, excluded.cache_write_1h),
				fast = max(fast, excluded.fast),
				api = max(api, excluded.api)
				${
					from === "live"
						? ""
						: ", model = excluded.model, subagent = coalesce(excluded.subagent, subagent)"
				}`,
		).run(
			event.key,
			Math.floor(event.at),
			session.id,
			event.subagent ?? null,
			event.model,
			counts.input,
			counts.output,
			counts.cacheRead,
			counts.cacheWrite5m,
			counts.cacheWrite1h,
			event.fast === true ? 1 : 0,
			api ? 1 : 0,
		);
	}

	/** How far the transcript at `path` was read; undefined: not at all. */
	file(machine: MachineId, path: string): ReadFile | undefined {
		const row = this.#sql(
			"SELECT read_to, state FROM files WHERE machine = ? AND path = ?",
		).get(machine, path);
		return row === undefined
			? undefined
			: {
					readTo: Number(row["read_to"]),
					state: JSON.parse(String(row["state"])) as TranscriptState,
				};
	}

	/** How many transcripts of `cli` under `root` were read. */
	filesUnder(machine: MachineId, cli: TokenCli, root: string): number {
		const under = `${root}/`;
		return Number(
			this.#sql(
				"SELECT count(*) AS n FROM files WHERE machine = ? AND cli = ? AND substr(path, 1, ?) = ?",
			).get(machine, cli, under.length, under)?.["n"],
		);
	}

	/** Forget how far the transcripts not written to since `before` were read: they are listed no more. */
	forgetFiles(before: number): void {
		this.#sql("DELETE FROM files WHERE mtime < ?").run(before);
	}

	/** Whether what a subagent was asked is known. */
	labelled(key: SessionKey, subagent: string): boolean {
		const session = this.#sessions.get(nameOf(key));
		return (
			session !== undefined &&
			this.#sql(
				"SELECT 1 FROM subagents WHERE session = ? AND subagent = ?",
			).get(session.id, subagent) !== undefined
		);
	}

	/** The requests from `from` to `to`, the oldest first; `api`: those DevHub's API key paid for alone. */
	*requests(
		from: number,
		to: number,
		only?: "api",
	): Generator<UsageRecord, void> {
		// All at once: a statement half read would be in the way of a write.
		const rows = this.#sql(
			`SELECT requests.*, label FROM requests LEFT JOIN subagents USING (session, subagent)
			WHERE at BETWEEN ? AND ? ${only === "api" ? "AND api = 1" : ""} ORDER BY at`,
		).all(Math.ceil(from), Math.floor(to));
		for (const row of rows) {
			const session = this.#byId.get(Number(row["session"]));
			if (session === undefined) continue;
			const { machine, cli, cwd } = session;
			const { subagent, label } = row;
			yield {
				key: String(row["key"]),
				at: Number(row["at"]),
				model: String(row["model"]),
				counts: {
					input: Number(row["input"]),
					output: Number(row["output"]),
					cacheRead: Number(row["cache_read"]),
					cacheWrite5m: Number(row["cache_write_5m"]),
					cacheWrite1h: Number(row["cache_write_1h"]),
				},
				machine,
				cli,
				session: session.session,
				...(row["fast"] === 1 ? { fast: true as const } : {}),
				...(row["api"] === 1 ? { api: true as const } : {}),
				...(cwd === undefined ? {} : { cwd }),
				...(typeof subagent === "string" ? { subagent } : {}),
				...(typeof label === "string" ? { subagentLabel: label } : {}),
			};
		}
	}
}

/** SQLite's codes for a database that is damaged, and for a file that is none. */
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;
