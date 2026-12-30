/**
 * `session-meta.json` (`model/sessionMeta.ts` has what is kept and for how
 * long). A write is synchronous: once an Agent is closed this is the only place
 * its session's metadata is.
 */

import type { FileSaid } from "../../storage/fileSaid.js";
import {
	decodeSessionMeta,
	encodeSessionMeta,
	rememberSessionMeta,
	SessionMetaRefused,
	sessionMetaOf,
	type NamedSession,
	type SessionMetaRecord,
	SESSION_META_VERSION,
	withNamedSessions,
} from "../../../model/sessionMeta.js";
import type { CliSession } from "../../../model/draft.js";
import type { Mend, Mended } from "../../../model/stateReading.js";
import {
	JsonShapeRefused,
	keepAside,
	readJsonFile,
	refuseNewer,
} from "../../storage/jsonFile.js";
import { writeFileAtomic } from "../../../model/atomicFile.js";

export interface SessionMetaLoad {
	readonly index: SessionMetaFile;
	readonly refused: FileSaid | undefined;
	readonly mended?: Mended;
}

export class SessionMetaFile {
	readonly #path: string;
	readonly #now: () => number;
	#records: readonly SessionMetaRecord[];

	private constructor(
		path: string,
		records: readonly SessionMetaRecord[],
		now: () => number,
	) {
		this.#path = path;
		this.#records = records;
		this.#now = now;
	}

	/**
	 * `names`: what an older `state.json` kept of the names, taken in and on disk
	 * when this returns.
	 */
	static load(
		path: string,
		now: () => number = Date.now,
		names: readonly NamedSession[] = [],
	): SessionMetaLoad {
		const mends: Mend[] = [];
		const { value, refused } = readJsonFile(
			path,
			(read) => {
				refuseNewer(read, SESSION_META_VERSION);
				try {
					return decodeSessionMeta(read, now(), mends);
				} catch (error: unknown) {
					if (error instanceof SessionMetaRefused)
						throw new JsonShapeRefused(error.message);
					throw error;
				}
			},
			"止めたセッションの名前とメタデータは空から始めます",
		);
		const read = value ?? [];
		const records = withNamedSessions(read, names, now());
		const index = new SessionMetaFile(path, records, now);
		const mended =
			mends.length === 0 ? undefined : { file: keepAside(path), mends };
		// Written now (`readInPart` in `storage/jsonFile.ts` says why): the names are
		// nowhere else once `state.json` is written.
		if (mended !== undefined || records !== read)
			writeFileAtomic(path, encodeSessionMeta(records));
		return { index, refused, ...(mended === undefined ? {} : { mended }) };
	}

	get path(): string {
		return this.#path;
	}

	/** Newest first. */
	get records(): readonly SessionMetaRecord[] {
		return this.#records;
	}

	of(session: CliSession): SessionMetaRecord | undefined {
		return sessionMetaOf(this.#records, session);
	}

	/** Written at once when it changes anything; whether it did. */
	remember(record: Omit<SessionMetaRecord, "at">): boolean {
		const next = rememberSessionMeta(this.#records, {
			...record,
			at: this.#now(),
		});
		if (next === this.#records) return false;
		this.#records = next;
		writeFileAtomic(this.#path, encodeSessionMeta(this.#records));
		return true;
	}
}
