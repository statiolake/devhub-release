/**
 * `session-meta.json`, beside `state.json`: the metadata of the Agents that
 * ran each CLI session, kept once the Agent is stopped or closed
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
	type SessionMetaRecord,
	SESSION_META_VERSION,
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

	static load(
		path: string,
		now: () => number = Date.now,
	): {
		readonly index: SessionMetaFile;
		readonly refused: FileSaid | undefined;
		/** What of it did not read, and where the file as it was is kept. */
		readonly mended?: Mended;
	} {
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
			"止めたセッションのメタデータは空から始めます",
		);
		const index = new SessionMetaFile(path, value ?? [], now);
		if (mends.length === 0) return { index, refused };
		const file = keepAside(path);
		// Written now, so that the next start has nothing of it to say again.
		writeFileAtomic(path, encodeSessionMeta(index.records));
		return { index, refused, mended: { file, mends } };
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
	 * The session's metadata is now `meta` (none: its entry goes), under
	 * `name`. Written at once when that changes anything; whether it did.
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
