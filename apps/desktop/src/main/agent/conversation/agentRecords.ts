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

import { existsSync } from "node:fs";
import { sameJson } from "../../../model/jsonValue.js";
import type { AgentId } from "../../../model/ids.js";
import type { FileSaid } from "../../storage/fileSaid.js";
import { named } from "../../../model/cutText.js";
import {
	eachRead,
	JsonShapeRefused,
	type LeaveOut,
	readJsonFile,
	recordForm,
} from "../../storage/jsonFile.js";
import { writeFileAtomic } from "../../../model/atomicFile.js";
import { type NamingFile, namingFile } from "../../storage/namedFiles.js";

const VERSION = 1;

/** A record in the file that is not one: what was wrong with it. */
export class RecordRefused extends JsonShapeRefused {}

/** Where the words of messages left unsent are still to be read. */
export const WORDS_KEPT = "（本文は元のファイルにあります）";

/** `K`: what a record is kept by, an Agent's id where nothing else is said. */
export interface AgentRecordsKind<T, K = AgentId> {
	/** What a record of the file is under, as such a key; undefined: it is none. */
	readonly id: (written: string) => K | undefined;
	/** What the file has a record under: two keys are the same when theirs are. */
	readonly written: (id: K) => string;
	/** The key the records are under in the file: `drafts`. */
	readonly key: string;
	/** What starts empty when the file cannot be read, in a clause: `the Agents' unsent drafts start empty`. */
	readonly lost: string;
	/** What a record is to the person: `送っていない下書き`. */
	readonly called: string;
	/**
	 * One record as the file has it; throws `RecordRefused` for one that is not,
	 * which is left out. `leaveOut`: for a record that is a list, one of it.
	 */
	readonly decode: (value: unknown, id: K, leaveOut: LeaveOut) => T;
	/** A record of the file in the form it had once, as the records it is now; absent: it had no other. */
	readonly before?: (
		written: string,
		value: unknown,
	) => readonly (readonly [written: string, value: unknown])[];
	/** The record as the file is to have it; absent: as it is. */
	readonly encode?: (record: T) => unknown;
}

/** What of the store a user of one kind of record needs: each Agent's, read and set. */
export interface AgentRecordStore<T, K = AgentId> {
	get(id: K): T | undefined;
	set(id: K, record: T | undefined): void;
}

/** Whose records are kept. */
export type KeptIds<K = AgentId> = Pick<ReadonlySet<K>, "has">;

/**
 * Whose records are kept in this run, `there` being whose there are now: only
 * those, where the run began from the last state saved (`whole`). Where that did
 * not read, one this run never had is not known to be gone, and its record is
 * kept too: put back, the state names it again.
 */
export function keptIds<K extends string>(
	there: () => ReadonlySet<K>,
	whole: boolean,
): () => KeptIds<K> {
	if (whole) return there;
	const seen = new Set<K>();
	return () => {
		const now = there();
		for (const id of now) seen.add(id);
		return { has: (id) => now.has(id) || !seen.has(id) };
	};
}

/** A record, and what it is kept by. */
interface Kept<T, K> {
	readonly id: K;
	readonly record: T;
}

export class AgentRecords<T, K = AgentId> implements AgentRecordStore<T, K> {
	readonly #path: string;
	readonly #kind: AgentRecordsKind<T, K>;
	readonly #accounted: () => KeptIds<K>;
	/** By what the file has each under. */
	readonly #records: Map<string, Kept<T, K>>;

	private constructor(
		path: string,
		kind: AgentRecordsKind<T, K>,
		accounted: () => KeptIds<K>,
		records: Map<string, Kept<T, K>>,
	) {
		this.#path = path;
		this.#kind = kind;
		this.#accounted = accounted;
		this.#records = records;
	}

	/**
	 * The records at `path`, none when there is no file yet. A file that does
	 * not read as records is moved aside to `<path>.corrupt` and the store
	 * starts empty; a record that does not is left out, the rest gone on with
	 * and the file kept there as it was. `refused` says so, for the caller to
	 * tell the person. `read`: how it read, for whoever keeps files it names.
	 */
	static load<T, K>(
		path: string,
		kind: AgentRecordsKind<T, K>,
		accounted: () => KeptIds<K>,
	): {
		readonly records: AgentRecords<T, K>;
		readonly refused: FileSaid | undefined;
		readonly read: NamingFile;
	} {
		const there = existsSync(path);
		const { value, refused } = readJsonFile(
			path,
			(read, leaveOut) => decode(read, kind, leaveOut),
			kind.lost,
		);
		const records = new AgentRecords(path, kind, accounted, value ?? new Map());
		records.prune();
		// Written now: the next start has nothing of it to say again.
		if (value !== undefined && refused !== undefined) records.#write();
		return { records, refused, read: namingFile(path, there, refused) };
	}

	get(id: K): T | undefined {
		return this.#records.get(this.#kind.written(id))?.record;
	}

	/** What has a record. */
	ids(): readonly K[] {
		return [...this.#records.values()].map(({ id }) => id);
	}

	/**
	 * The Agent's record is now `record`; undefined is none. Dropped when the
	 * Agent is not there: a record set after its Agent went away is a record
	 * of nothing. Throws when it could not be written, the record as it was.
	 */
	set(id: K, record: T | undefined): void {
		const written = this.#kind.written(id);
		if (!this.#accounted().has(id)) {
			if (this.#records.delete(written)) this.#write();
			return;
		}
		const current = this.#records.get(written)?.record;
		if (sameJson(current, record)) return;
		const put = (one: T | undefined) => {
			if (one === undefined) this.#records.delete(written);
			else this.#records.set(written, { id, record: one });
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
		for (const [written, { id }] of [...this.#records]) {
			if (accounted.has(id)) continue;
			this.#records.delete(written);
			dropped = true;
		}
		if (dropped) this.#write();
	}

	#write(): void {
		writeFileAtomic(
			this.#path,
			recordForm(VERSION, this.#kind.key).text(
				Object.fromEntries(
					[...this.#records].map(([written, { record }]) => [
						written,
						this.#kind.encode?.(record) ?? record,
					]),
				),
			),
		);
	}
}

function decode<T, K>(
	value: unknown,
	kind: AgentRecordsKind<T, K>,
	leaveOut: LeaveOut,
): Map<string, Kept<T, K>> {
	const records = recordForm(VERSION, kind.key).body(value) as object;
	if (Array.isArray(records))
		throw new RecordRefused(`its ${kind.key} are not an object`);
	return new Map(
		eachRead(
			Object.entries(records),
			leaveOut,
			([written]) => `${kind.called}（${named(written)}）`,
			([written, value]) => {
				const now = kind.before?.(written, value) ?? [
					[written, value] as const,
				];
				return now.map(([key, value]) => {
					const id = kind.id(key);
					if (id === undefined)
						throw new RecordRefused("its key is nothing a record is kept by");
					const record = kind.decode(value, id, leaveOut);
					return [kind.written(id), { id, record }] as const;
				});
			},
		).flat(),
	);
}
