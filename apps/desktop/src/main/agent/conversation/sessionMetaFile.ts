/**
 * `session-meta.json`, beside `state.json`: the names and the metadata of the
 * Agents that ran each CLI session, kept once the Agent is stopped or closed
 * (`model/sessionMeta.ts` has what is kept and for how long).
 *
 * Read once at startup. Each write replaces the file whole
 * (`storage/jsonFile.ts`) and is synchronous: once an Agent is closed this is
 * the only place its session's metadata is. A file that does not read as this
 * one is moved aside to `<path>.corrupt` and the index starts empty;
 * `refused` says so, for the caller to tell the person. An entry that does not
 * read is left out, the file as it was kept there, and `mended` says so.
 */

import type { FileSaid } from "../../storage/fileSaid.js";
import type { AgentMeta } from "../../../model/agentMeta.js";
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
import type { SessionNameKind } from "../../../model/agentProfile.js";
import type { SessionId } from "../../../model/ids.js";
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
	/** What of it did not read, and where the file as it was is kept. */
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
	 * The file at `path`. `names`: what an older `state.json` kept of the names,
	 * taken in and on disk when this returns.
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
		// Written now: the next start has nothing of it to say again, and the
		// names are nowhere else once `state.json` is written.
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

	of(kind: SessionNameKind, session: SessionId): SessionMetaRecord | undefined {
		return sessionMetaOf(this.#records, kind, session);
	}

	/**
	 * The session's metadata is now `meta`, under `name`
	 * (`rememberSessionMeta`). Written at once when that changes anything;
	 * whether it did.
	 */
	remember(
		kind: SessionNameKind,
		session: SessionId,
		meta: AgentMeta,
		name?: { readonly name: string; readonly named: boolean },
		managed = false,
		model?: string,
	): boolean {
		const next = rememberSessionMeta(this.#records, {
			kind,
			session,
			meta,
			...(managed ? { managed: true as const } : {}),
			...(model === undefined ? {} : { model }),
			...(name === undefined
				? {}
				: { name: name.name, ...(name.named ? { named: true } : {}) }),
			at: this.#now(),
		});
		if (next === this.#records) return false;
		this.#records = next;
		writeFileAtomic(this.#path, encodeSessionMeta(this.#records));
		return true;
	}
}
