import { type Result, ok, refused } from "../../model/result.js";
/**
 * A record DevHub keeps of what values in its secret store are for: the logins
 * (`logins.ts`), and the SSH keys whose passphrases are remembered
 * (`ssh/passphrases.ts`). Nothing in it is secret.
 *
 * One that does not read stays as it is, and nothing stands in for it
 * (`docs/secrets.md`, "A file that cannot be read"): a record begun empty would
 * leave values in the store that nothing says the use of, and its next write
 * would be over the only copy.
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

export interface RecordsSeen<T> {
	readonly records: readonly T[];
	/** Why they could not be read, for a person: `records` is then empty, and says nothing of what is kept. */
	readonly unread: string | undefined;
}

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

	devhubRef(key: string): DevhubRef {
		const ref = parseDevhubRef(this.text(key));
		if (ref.kind === "refused")
			throw new JsonShapeRefused(
				`項目の ${key} が DevHub の保存先の参照ではありません`,
			);
		return ref.value;
	}

	texts(key: string): readonly string[] {
		const said = this.#fields?.[key];
		if (!isStringList(said))
			throw new JsonShapeRefused(`項目の ${key} が文字列の配列ではありません`);
		return said;
	}
}

export interface SecretRecordsShape<T> {
	readonly under: string;
	readonly decode: (fields: RecordFields) => T;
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

	list(): readonly T[] {
		const read = this.#read();
		if (read.kind === "refused") throw read.refusal;
		return read.value;
	}

	/** The records, or why they cannot be read, for what goes on without them. */
	look(): RecordsSeen<T> {
		const read = this.#read();
		return read.kind === "refused"
			? { records: [], unread: read.refusal.shown }
			: { records: read.value, unread: undefined };
	}

	/**
	 * Made from what the file holds: over one that does not read there is no
	 * change.
	 */
	protected change(next: (records: readonly T[]) => readonly T[]): void {
		writeFileAtomic(
			this.path,
			this.#form.text(next(this.list()).map(this.#shape.encode)),
		);
	}

	#read(): Result<readonly T[], Refusal> {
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
			return refused(error);
		}
		this.#told = false;
		return ok(records);
	}
}
