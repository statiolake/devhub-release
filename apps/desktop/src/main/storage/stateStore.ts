/**
 * `state.json` on disk, under the app's user-data dir. What the store
 * guarantees:
 *
 * - a write is atomic (`replaceFile`, with an fsync) and keeps a `.bak` of the last
 *   file that parsed, so a crash mid-write cannot lose the previous state;
 * - a file with something wrong in it is read without that (`Mend`), a copy
 *   of it kept aside, and the load says so;
 * - a file that does not read at all is moved aside rather than deleted, and
 *   the load says so;
 * - a file from a newer schema is an error, never a silent downgrade;
 * - the whole document is read before any of it is adopted
 *   (`model/stateRecord.ts`), so nothing the file says reaches the model as a
 *   shape the model does not have.
 */

import { isDenied } from "../../model/isMissing.js";
import { oneAtATime } from "../../model/inTurn.js";
import { isRecord } from "../../model/record.js";
import { namedSessions, type NamedSession } from "../../model/sessionMeta.js";
import { isNewer, keepAside as keepFileAside, setAside } from "./jsonFile.js";
import { constants } from "node:fs";
import { copyFile, readFile, stat } from "node:fs/promises";
import type { AgentProfile } from "../../model/agentProfile.js";
import { moveForward } from "../../model/stateMigrations.js";
import {
	detailOf,
	fail,
	StateError,
	type Mend,
	type Mended,
} from "../../model/stateReading.js";
import {
	readState,
	freshState,
	LAST_STATE_SCHEMA_VERSION,
	STATE_SCHEMA_VERSION,
	validateState,
	type PersistedAppState,
} from "../../model/stateRecord.js";
import {
	fillDurably,
	replaceFile,
	sweepStaged,
	isOpenToOthers,
} from "../../model/atomicFile.js";
import { isMissing } from "../../model/isMissing.js";

export type RecoveryReason =
	| "missing"
	| "corrupt_primary"
	| "corrupt_primary_and_backup";
export type StateOrigin = "primary" | "backup" | "fresh";

export interface LoadMetadata {
	readonly origin: StateOrigin;
	readonly recoveryReason?: RecoveryReason;
	/**
	 * Why the primary file would not load, in the words a person can act on.
	 *
	 * Present exactly when a file was refused: which field it was and what was
	 * in it. `recoveryReason` says *that* the file was rejected; this says what
	 * was wrong with it, and without it a quarantined state file is a session
	 * that vanished for no stated reason.
	 */
	readonly corruptionDetail?: string;
	/**
	 * Where each file is that has more in it than the state: moved there where
	 * it did not read, copied where an entry of it was left out. Any here, and
	 * the state is not the last one saved: what it does not name is not known to
	 * be gone.
	 */
	readonly setAside: readonly string[];
	/**
	 * Neither the file nor its `.bak` is there, though a DevHub has run on this
	 * data folder (`startingState`): it is no first run, and what the state said
	 * is not known.
	 */
	readonly gone?: true;
	readonly mended?: Mended;
	readonly migrated: boolean;
	/**
	 * What a migration changed that the person would otherwise not know about,
	 * one sentence each. Empty for almost every load.
	 */
	readonly migrationNotes: readonly string[];
}

/**
 * The run began from the last state saved: nothing of it was set aside
 * (`setAside`), it is not the `.bak`, which is the one before, and it is
 * there, or is the first (`gone`).
 */
export function stateWhole({ setAside, origin, gone }: LoadMetadata): boolean {
	return setAside.length === 0 && origin !== "backup" && gone !== true;
}

export interface StateLoad {
	readonly state: PersistedAppState;
	/** The names of CLI sessions the file has still, for `session-meta.json` (`SessionMetaFile.load`). */
	readonly sessionNames: readonly NamedSession[];
	readonly metadata: LoadMetadata;
}

type Candidate =
	| { kind: "missing" }
	| { kind: "unsafe" }
	| { kind: "bytes"; bytes: Buffer };

function mapIoError(error: unknown, path: string): StateError {
	const code = isDenied(error) ? "STATE_PERMISSION_DENIED" : "STATE_IO";
	return new StateError(code, { path, cause: error });
}

async function readCandidate(path: string): Promise<Candidate> {
	let stats;
	try {
		stats = await stat(path, { bigint: false });
	} catch (error) {
		if (isMissing(error)) return { kind: "missing" };
		throw mapIoError(error, path);
	}
	if (!stats.isFile()) {
		return { kind: "unsafe" };
	}
	if (isOpenToOthers(stats.mode)) {
		return { kind: "unsafe" };
	}
	try {
		return { kind: "bytes", bytes: await readFile(path) };
	} catch (error) {
		throw mapIoError(error, path);
	}
}

/**
 * What a file turned out to be.
 *
 * `corrupt` carries the reason it is corrupt — which field, and what is wrong
 * with it — which is what a person is told about a file DevHub quarantines.
 */
type Decoded =
	| (Omit<StateLoad, "metadata"> &
			Pick<LoadMetadata, "migrated" | "migrationNotes"> & {
				kind: "state";
				mends: readonly Mend[];
			})
	| Undecodable;

/** A document that is not used: why, for the first. */
type Undecodable =
	| { kind: "corrupt"; detail: string }
	| { kind: "newer_version" };

/** A document read and its version found, before any migration has run. */
type Parsed =
	| {
			kind: "document";
			object: Record<string, unknown>;
			version: number;
			legacy: unknown;
	  }
	| Undecodable;

function parseState(bytes: Buffer): Parsed {
	let value: unknown;
	try {
		value = JSON.parse(bytes.toString("utf8"));
	} catch (error) {
		return { kind: "corrupt", detail: detailOf(error) };
	}
	if (!isRecord(value)) {
		return { kind: "corrupt", detail: "the document is not a JSON object" };
	}
	const object = value as Record<string, unknown>;
	const schema = object["schema_version"];
	const legacy = object["version"];
	let version: number;
	if (typeof schema === "number" && typeof legacy === "number") {
		if (schema !== legacy) {
			return {
				kind: "corrupt",
				detail: `schema_version is ${schema} and version is ${legacy}`,
			};
		}
		version = schema;
	} else if (typeof schema === "number") {
		version = schema;
	} else if (typeof legacy === "number") {
		version = legacy;
	} else {
		return { kind: "corrupt", detail: "the document has no schema_version" };
	}
	if (isNewer(version, STATE_SCHEMA_VERSION)) {
		return { kind: "newer_version" };
	}
	if (version > LAST_STATE_SCHEMA_VERSION && version < STATE_SCHEMA_VERSION) {
		return {
			kind: "corrupt",
			detail: `schema_version is ${String(version)}, which no DevHub writes: ${String(LAST_STATE_SCHEMA_VERSION)} is followed by ${String(STATE_SCHEMA_VERSION)}`,
		};
	}
	return { kind: "document", object, version, legacy };
}

/** Decode a document. */
function decodeState(
	bytes: Buffer,
	profiles: readonly AgentProfile[],
): Decoded {
	const parsed = parseState(bytes);
	return parsed.kind === "document" ? decodeParsed(parsed, profiles) : parsed;
}

function decodeParsed(
	parsed: Extract<Parsed, { kind: "document" }>,
	profiles: readonly AgentProfile[],
): Decoded {
	const { object, version, legacy } = parsed;
	const migrated = version < STATE_SCHEMA_VERSION || legacy !== undefined;
	const migrationNotes = moveForward(object, version, profiles);
	const mends: Mend[] = [];
	try {
		return {
			kind: "state",
			state: readState(object, mends),
			sessionNames: namedSessions(
				"session_names",
				object["session_names"],
				mends,
			),
			migrated,
			migrationNotes,
			mends,
		};
	} catch (error) {
		if (error instanceof StateError) {
			return { kind: "corrupt", detail: detailOf(error) };
		}
		throw error;
	}
}

export class JsonStateStore {
	/** Every read and write in turn, so two saves cannot interleave their renames. */
	private readonly serialize = oneAtATime();
	/**
	 * The text this store last put at `path`, already validated before it was
	 * written: a primary that still reads back as exactly this needs no second
	 * decode to be trusted as the backup.
	 */
	private lastWritten: Buffer | undefined;
	/** The file the state was read from, as it was. */
	private loaded: { readonly path: string; readonly bytes: Buffer } | undefined;
	/** That file, where something of it was mended and a copy is kept. */
	private keptAside: Buffer | undefined;

	constructor(
		readonly path: string,
		/** The settings' profiles: what an older file leaves to them (`moveForward`). */
		private readonly profiles: readonly AgentProfile[] = [],
	) {}

	get backupPath(): string {
		return `${this.path}.bak`;
	}

	/**
	 * The state the file holds, moved forward to this build's version in memory
	 * alone: the file is written by the run that accepts it (`startState`). One
	 * it refuses stays as it was, and a start that ends before that write moves
	 * it forward again, and says again what that changed (`migrationNotes`).
	 */
	loadState(): Promise<StateLoad> {
		return this.serialize(() => this.loadStateLocked());
	}

	/**
	 * `load`, of whose file `mends` did not read either: what only the domain
	 * could tell (`hydrateModel`). Before the first save, which writes over it.
	 */
	mended(load: LoadMetadata, mends: readonly Mend[]): Promise<LoadMetadata> {
		return this.serialize(async () => ({
			...load,
			...(await this.mendedAt(mends, load.setAside, load.mended)),
		}));
	}

	saveState(state: PersistedAppState): Promise<void> {
		return this.serialize(() => this.saveStateLocked(state));
	}

	private async loadStateLocked(): Promise<StateLoad> {
		sweepStaged(this.path);
		sweepStaged(this.backupPath);
		const primary = await readCandidate(this.path);
		if (primary.kind === "missing") {
			return this.loadBackupOrFresh("missing", []);
		}
		if (primary.kind === "unsafe") {
			fail("STATE_UNSAFE_PATH");
		}
		const decoded = decodeState(primary.bytes, this.profiles);
		if (decoded.kind === "newer_version") {
			fail("STATE_NEWER_VERSION");
		}
		if (decoded.kind === "corrupt") {
			return this.loadBackupOrFresh(
				"corrupt_primary",
				[quarantine(this.path)],
				decoded.detail,
			);
		}
		this.loaded = { path: this.path, bytes: primary.bytes };
		// A file with a wrong value in it is read without that value, and not
		// passed over for a `.bak` that reads whole: it is the newer of the two,
		// and what was opened, closed and started since the `.bak` is worth more
		// than the value.
		return {
			state: decoded.state,
			sessionNames: decoded.sessionNames,
			metadata: {
				origin: "primary",
				...(await this.mendedAt(decoded.mends, [])),
				migrated: decoded.migrated,
				migrationNotes: decoded.migrationNotes,
			},
		};
	}

	private async loadBackupOrFresh(
		reason: RecoveryReason,
		setAside: readonly string[],
		primaryDetail?: string,
	): Promise<StateLoad> {
		const backup = await readCandidate(this.backupPath);
		if (backup.kind === "unsafe") {
			fail("STATE_UNSAFE_PATH");
		}
		if (backup.kind === "missing") {
			return {
				state: freshState(),
				sessionNames: [],
				metadata: {
					origin: "fresh",
					recoveryReason: reason,
					corruptionDetail: primaryDetail,
					setAside,
					migrated: false,
					migrationNotes: [],
				},
			};
		}
		const decoded = decodeState(backup.bytes, this.profiles);
		if (decoded.kind === "newer_version") {
			fail("STATE_NEWER_VERSION");
		}
		if (decoded.kind === "corrupt") {
			const backupAside = quarantine(this.backupPath);
			return {
				state: freshState(),
				sessionNames: [],
				metadata: {
					origin: "fresh",
					recoveryReason: "corrupt_primary_and_backup",
					corruptionDetail: primaryDetail ?? decoded.detail,
					setAside: [...setAside, backupAside],
					migrated: false,
					migrationNotes: [],
				},
			};
		}
		this.loaded = { path: this.backupPath, bytes: backup.bytes };
		return {
			state: decoded.state,
			sessionNames: decoded.sessionNames,
			metadata: {
				origin: "backup",
				recoveryReason: reason,
				corruptionDetail: primaryDetail,
				...(await this.mendedAt(decoded.mends, setAside)),
				migrated: decoded.migrated,
				migrationNotes: decoded.migrationNotes,
			},
		};
	}

	/** The loaded file as it was, kept aside once where something of it was mended. */
	private async mendedAt(
		mends: readonly Mend[],
		setAside: readonly string[],
		before?: LoadMetadata["mended"],
	): Promise<Pick<LoadMetadata, "setAside" | "mended">> {
		if (this.loaded === undefined || mends.length === 0)
			return { setAside, ...(before === undefined ? {} : { mended: before }) };
		const file = before?.file ?? keepAside(this.loaded.path);
		this.keptAside = this.loaded.bytes;
		return {
			setAside:
				mends.some((one) => one.how === "out") && !setAside.includes(file)
					? [...setAside, file]
					: setAside,
			mended: { file, mends: [...(before?.mends ?? []), ...mends] },
		};
	}

	private async saveStateLocked(state: PersistedAppState): Promise<void> {
		validateState(state);
		const text = `${JSON.stringify(state, undefined, 2)}\n`;
		try {
			await replaceFile(this.path, async (staged) => {
				await fillDurably(staged, text);
				await this.prepareBackup();
			});
		} catch (error) {
			throw error instanceof StateError ? error : mapIoError(error, this.path);
		}
		this.lastWritten = Buffer.from(text, "utf8");
	}

	/**
	 * The `.bak` is only ever a copy of a file that read whole. One that was
	 * mended is kept aside, and the `.bak` there is stays.
	 */
	private async prepareBackup(): Promise<void> {
		const primary = await readCandidate(this.path);
		if (primary.kind === "missing") return;
		if (primary.kind === "unsafe") {
			fail("STATE_UNSAFE_PATH");
		}
		if (this.keptAside?.equals(primary.bytes)) return;
		// The file this store wrote last time, byte for byte: it was validated
		// before it was written, and decoding it again — a parse and a full
		// decode of the whole state, on main's thread, on every save — would
		// only say so again.
		const decoded = this.lastWritten?.equals(primary.bytes)
			? ({ kind: "state", mends: [] } as const)
			: decodeState(primary.bytes, this.profiles);
		if (decoded.kind === "newer_version") {
			fail("STATE_NEWER_VERSION");
		}
		if (decoded.kind === "corrupt") {
			quarantine(this.path);
			return;
		}
		if (decoded.mends.length > 0) {
			keepAside(this.path);
			return;
		}
		try {
			await replaceFile(this.backupPath, (staged) =>
				copyFile(this.path, staged, constants.COPYFILE_EXCL),
			);
		} catch (error) {
			throw mapIoError(error, this.path);
		}
	}
}

/**
 * Keep the file at `path` as it is now beside it, and answer where
 * (`jsonFile.ts`). One that cannot be kept is a refusal of the whole load or
 * save, which would write over the only copy.
 */
function keepAside(path: string): string {
	try {
		return keepFileAside(path);
	} catch (error) {
		throw mapIoError(error, path);
	}
}

/**
 * Move a file that does not read out of the way instead of deleting it: the
 * person's state is theirs, and might be recoverable by hand.
 */
function quarantine(path: string): string {
	try {
		return setAside(path);
	} catch (error) {
		throw mapIoError(error, path);
	}
}
