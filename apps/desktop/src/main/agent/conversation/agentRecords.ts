/**
 * Something main keeps for each GUI Agent across a restart of DevHub, in a
 * file of its own beside `state.json`: an Agent's unsent draft
 * (`drafts.ts`), what DevHub is to do about the usage limit it stopped at
 * (`limitResume.ts`), the messages held for it (`heldMessages.ts`).
 *
 * A record lives exactly as long as its Agent, and the store is told which
 * Agents there are (`accounted`) rather than trusting anyone to remember to
 * say one went away: a record set for an Agent that is not there is dropped,
 * and `prune` (run whenever the projection changes, and at load) drops every
 * record whose Agent has gone. That is why these are not in the Agent's own
 * host directory, which lives as long but sits on the Agent's machine — an
 * SSH round trip per write, and a write that could not finish after main is
 * told to quit — nor in `state.json`, whose every save is a snapshot of the
 * whole model. Being beside it, they outlive a `state.json` that does not
 * read, and are kept through a run that began without it (`keptIds`).
 *
 * Each write replaces the file whole (`storage/jsonFile.ts`) and is
 * synchronous, so a record main has set is on disk before anything after it
 * can run: a message marked as being sent is marked before it is sent.
 */

import type { FileSaid } from "../../storage/fileSaid.js";
import {
	JsonShapeRefused,
	readJsonFile,
	recordForm,
} from "../../storage/jsonFile.js";
import { writeFileAtomic } from "../../../model/atomicFile.js";

const VERSION = 1;

/** A record in the file that is not one: what was wrong with it. */
export class RecordRefused extends JsonShapeRefused {}

export interface AgentRecordsKind<T> {
	/** The key the records are under in the file: `drafts`. */
	readonly key: string;
	/** What starts empty when the file cannot be read, in a clause: `the Agents' unsent drafts start empty`. */
	readonly lost: string;
	/** One record as the file has it; throws `RecordRefused` for one that is not. */
	readonly decode: (value: unknown, agentId: string) => T;
	/** A record of the file in the form it had once, as the records it is now; absent: it had no other. */
	readonly before?: (
		agentId: string,
		value: unknown,
	) => readonly (readonly [agentId: string, value: unknown])[];
	/** The record as the file is to have it; absent: as it is. */
	readonly encode?: (record: T) => unknown;
}

/** What of the store a user of one kind of record needs: each Agent's, read and set. */
export interface AgentRecordStore<T> {
	get(agentId: string): T | undefined;
	set(agentId: string, record: T | undefined): void;
}

/** Whose records are kept. */
export type KeptIds = Pick<ReadonlySet<string>, "has">;

/**
 * Whose records are kept in this run, `there` being whose there are now: only
 * those, where the run began from the last state saved (`whole`). Where that did
 * not read, one this run never had is not known to be gone, and its record is
 * kept too: put back, the state names it again.
 */
export function keptIds(
	there: () => ReadonlySet<string>,
	whole: boolean,
): () => KeptIds {
	if (whole) return there;
	const seen = new Set<string>();
	return () => {
		const now = there();
		for (const id of now) seen.add(id);
		return { has: (id) => now.has(id) || !seen.has(id) };
	};
}

export class AgentRecords<T> implements AgentRecordStore<T> {
	readonly #path: string;
	readonly #kind: AgentRecordsKind<T>;
	readonly #accounted: () => KeptIds;
	readonly #records: Map<string, T>;

	private constructor(
		path: string,
		kind: AgentRecordsKind<T>,
		accounted: () => KeptIds,
		records: Map<string, T>,
	) {
		this.#path = path;
		this.#kind = kind;
		this.#accounted = accounted;
		this.#records = records;
	}

	/**
	 * The records at `path`, none when there is no file yet. A file that does
	 * not read as records is moved aside to `<path>.corrupt` and the store
	 * starts empty; `refused` says so, for the caller to tell the person.
	 */
	static load<T>(
		path: string,
		kind: AgentRecordsKind<T>,
		accounted: () => KeptIds,
	): {
		readonly records: AgentRecords<T>;
		readonly refused: FileSaid | undefined;
	} {
		const { value, refused } = readJsonFile(
			path,
			(read) => decode(read, kind),
			kind.lost,
		);
		const records = new AgentRecords(path, kind, accounted, value ?? new Map());
		records.prune();
		return { records, refused };
	}

	get(agentId: string): T | undefined {
		return this.#records.get(agentId);
	}

	/** The Agents that have a record. */
	agents(): readonly string[] {
		return [...this.#records.keys()];
	}

	/**
	 * The Agent's record is now `record`; undefined is none. Dropped when the
	 * Agent is not there: a record set after its Agent went away is a record
	 * of nothing. Throws when it could not be written, the record as it was.
	 */
	set(agentId: string, record: T | undefined): void {
		if (!this.#accounted().has(agentId)) {
			if (this.#records.delete(agentId)) this.#write();
			return;
		}
		const current = this.#records.get(agentId);
		if (JSON.stringify(current) === JSON.stringify(record)) return;
		const put = (one: T | undefined) => {
			if (one === undefined) this.#records.delete(agentId);
			else this.#records.set(agentId, one);
		};
		put(record);
		try {
			this.#write();
		} catch (error: unknown) {
			// What is not on disk is not kept: set again, it is written again.
			put(current);
			throw error;
		}
	}

	/** Drop the record of every Agent that is not there any more. */
	prune(): void {
		const accounted = this.#accounted();
		let dropped = false;
		for (const agentId of [...this.#records.keys()]) {
			if (accounted.has(agentId)) continue;
			this.#records.delete(agentId);
			dropped = true;
		}
		if (dropped) this.#write();
	}

	#write(): void {
		writeFileAtomic(
			this.#path,
			recordForm(VERSION, this.#kind.key).text(
				Object.fromEntries(
					[...this.#records].map(([agentId, record]) => [
						agentId,
						this.#kind.encode?.(record) ?? record,
					]),
				),
			),
		);
	}
}

function decode<T>(value: unknown, kind: AgentRecordsKind<T>): Map<string, T> {
	const records = recordForm(VERSION, kind.key).body(value) as object;
	if (Array.isArray(records))
		throw new RecordRefused(`its ${kind.key} are not an object`);
	const decoded = new Map<string, T>();
	for (const [id, value] of Object.entries(records))
		for (const [agentId, record] of kind.before?.(id, value) ?? [[id, value]])
			decoded.set(agentId, kind.decode(record, agentId));
	return decoded;
}
