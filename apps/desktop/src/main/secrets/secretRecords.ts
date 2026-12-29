/**
 * A record DevHub keeps of what values in its secret store are for: the
 * logins (`logins.ts`), and the SSH keys whose passphrases are remembered
 * (`ssh/passphrases.ts`). A file of DevHub's own (`storage/jsonFile.ts`):
 * private, written at once, with nothing secret in it. It is read at each
 * use, so one the person restores or repairs by hand is used from then on.
 *
 * One that is there and does not read stays as it is, and nothing stands in
 * for it: a record begun empty would leave values in the store that nothing
 * says the use of, and its next write would be over the only copy. So
 *
 * - every change is made from what the file holds (`change`): over one that
 *   does not read there is none;
 * - what must have the records is refused, in words that say what does not
 *   work until they read and what to do (`list`);
 * - what goes on without them has the same words to say so with (`look`);
 * - and the person is told when it is first met (`onUnread`).
 */

import { isStringList } from "../../model/record.js";
import { recordUnread, type FileSaid } from "../storage/fileSaid.js";
import { drawnLine } from "../../model/notice.js";
import { Refusal } from "../../model/refusal.js";
import { parseDevhubRef, type DevhubRef } from "../../model/secretRef.js";
import {
	JsonShapeRefused,
	readJsonFile,
	recordForm,
	type RecordForm,
} from "../storage/jsonFile.js";
import { writeFileAtomic } from "../../model/atomicFile.js";

export const FILE_LEFT_ALONE = "ファイルには手を付けていません。";

const FILE_VERSION = 1;

/** What `look` found. */
export interface RecordsSeen<T> {
	readonly records: readonly T[];
	/** Why they could not be read, for a person: `records` is then empty, and says nothing of what is kept. */
	readonly unread: string | undefined;
}

/** One record of the file, as it is there. */
export class RecordFields {
	readonly #fields: Record<string, unknown> | null;
	constructor(raw: unknown) {
		this.#fields = raw as Record<string, unknown> | null;
	}

	text(key: string): string {
		const said = this.#fields?.[key];
		if (typeof said !== "string")
			throw new JsonShapeRefused(`項目に ${key} がありません`);
		return said;
	}

	/** The reference of DevHub's store at `key`: what is none is no record of this file. */
	devhubRef(key: string): DevhubRef {
		const ref = parseDevhubRef(this.text(key));
		if ("problem" in ref)
			throw new JsonShapeRefused(
				`項目の ${key} が DevHub の保存先の参照ではありません`,
			);
		return ref;
	}

	texts(key: string): readonly string[] {
		const said = this.#fields?.[key];
		if (!isStringList(said))
			throw new JsonShapeRefused(`項目の ${key} が文字列の配列ではありません`);
		return said;
	}
}

export interface SecretRecordsShape<T> {
	/** The name the file has them under: `logins`. */
	readonly under: string;
	readonly decode: (fields: RecordFields) => T;
	/** What `decode` reads: a record as the file has it. */
	readonly encode: (record: T) => Readonly<Record<string, unknown>>;
	/** What does not work while they cannot be read: whole sentences. */
	readonly unread: string;
	/** What to do once the file is moved away, for one that cannot be mended. */
	readonly anew: string;
}

export abstract class SecretRecords<T> {
	readonly path: string;
	readonly #shape: SecretRecordsShape<T>;
	readonly #form: RecordForm;
	readonly #onUnread: (said: FileSaid) => void;
	/** `#onUnread` was told: once for as long as the file does not read, whatever is wrong with it. */
	#told = false;

	constructor(
		path: string,
		shape: SecretRecordsShape<T>,
		onUnread: (said: FileSaid) => void = () => undefined,
	) {
		this.path = path;
		this.#shape = shape;
		this.#form = recordForm(FILE_VERSION, shape.under);
		this.#onUnread = onUnread;
	}

	/** The records; refused while they cannot be read. */
	list(): readonly T[] {
		const read = this.#read();
		if (read instanceof Refusal) throw read;
		return read;
	}

	/** The records, or why they cannot be read, for what goes on without them. */
	look(): RecordsSeen<T> {
		const read = this.#read();
		return read instanceof Refusal
			? { records: [], unread: read.shown }
			: { records: read, unread: undefined };
	}

	/** The records as `next` makes them of what is there, on disk when this returns. */
	protected change(next: (records: readonly T[]) => readonly T[]): void {
		writeFileAtomic(
			this.path,
			this.#form.text(next(this.list()).map(this.#shape.encode)),
		);
	}

	#read(): readonly T[] | Refusal {
		const { under, decode, unread, anew } = this.#shape;
		let records: readonly T[];
		let said: FileSaid | undefined;
		try {
			records =
				readJsonFile(
					this.path,
					(value) => {
						const found = this.#form.body(value);
						if (!Array.isArray(found))
							throw new JsonShapeRefused(`${under} がリストではありません`);
						return found.map((raw: unknown) => decode(new RecordFields(raw)));
					},
					{
						refuse: ({ why, shown, newer }) => {
							const todo = newer
								? `使えるようにするには、その DevHub に更新してください。更新しないときは、別の場所に移してから、${anew}`
								: `使えるようにするには、このファイルを直してください。直せないときは、別の場所に移してから、${anew}`;
							said = {
								summary: recordUnread(this.path, shown),
								detail: `${this.path}: ${unread}${todo}`,
								technical: why,
							};
							return new Refusal(
								`${this.path} を読めませんでした (${why})。${unread}${todo}`,
								drawnLine(said),
							);
						},
					},
				).value ?? [];
		} catch (error: unknown) {
			if (!(error instanceof Refusal)) throw error;
			if (!this.#told && said !== undefined) {
				this.#told = true;
				this.#onUnread(said);
			}
			return error;
		}
		this.#told = false;
		return records;
	}
}
