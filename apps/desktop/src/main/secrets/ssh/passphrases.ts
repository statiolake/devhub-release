/**
 * The passphrases of SSH keys the person had DevHub remember
 * (`docs/secrets.md`, "SSH").
 */

import { oneAtATime } from "../../../model/inTurn.js";
import { sha256Hex } from "../../../model/sha256.js";
import type { FileSaid } from "../../storage/fileSaid.js";
import { readFileSync } from "node:fs";

import {
	devhubRef,
	PASSPHRASE_NAMESPACE,
	SECRETS_PAGE,
	type DevhubRef,
	withRefUri,
	KEPT_PASSPHRASE,
} from "../../../model/secretRef.js";
import type { KeyFile } from "../../../model/keyFile.js";
import { SecretRecords, FILE_LEFT_ALONE } from "../secretRecords.js";
import { putSecret, type SecretStore } from "../secretStore.js";
import type { SecretValue } from "../secretValue.js";
import { fingerprint, parsePrivateKey, type HeldKey } from "./sshKeys.js";

export interface RememberedPassphrase extends KeyFile {
	readonly ref: DevhubRef;
}

/** `passphrase` undefined: as it is, which only a key that has none allows. */
export function openKeyFile(
	file: string,
	passphrase: SecretValue | undefined,
): HeldKey {
	return parsePrivateKey(readFileSync(file, "utf8"), passphrase?.reveal("ssh"));
}

export function passphraseRef(blob: Buffer): DevhubRef {
	return devhubRef(PASSPHRASE_NAMESPACE, sha256Hex(blob));
}

const names = (
	records: readonly RememberedPassphrase[],
	ref: DevhubRef,
): boolean => records.some((one) => one.ref.uri === ref.uri);

/** `<state>/ssh-passphrases.json`, and the values it names. */
export class PassphraseBook extends SecretRecords<RememberedPassphrase> {
	readonly #store: Pick<SecretStore, "set" | "delete">;
	/**
	 * A passphrase is two writes, its record and its value, so what changes
	 * one is over before the next begins: else a value is taken away that a
	 * record written meanwhile names.
	 */
	readonly #inTurn = oneAtATime();

	constructor(
		path: string,
		store: Pick<SecretStore, "set" | "delete">,
		onUnread?: (said: FileSaid) => void,
	) {
		super(
			path,
			{
				under: "keys",
				decode: (fields) => ({
					ref: fields.devhubRef("ref"),
					file: fields.text("file"),
					fingerprint: fields.text("fingerprint"),
				}),
				unread: `これは、${KEPT_PASSPHRASE}がどの鍵のファイルのものかの記録です。${FILE_LEFT_ALONE}読めるようになるまで、覚えたパスフレーズは使われず (ssh が要るときに尋ねます)、新しく覚えることも消すこともできません。パスフレーズは保存先に残っています。`,
				anew: `${SECRETS_PAGE}でパスフレーズを登録し直してください。`,
				encode: withRefUri,
			},
			onUnread,
		);
		this.#store = store;
	}

	/**
	 * The value is taken back when the record could not be written, so that none
	 * is kept that nothing names.
	 */
	keep(
		file: string,
		key: HeldKey,
		passphrase: SecretValue,
	): Promise<RememberedPassphrase> {
		return this.#inTurn(() => this.#kept(file, key, passphrase));
	}

	async #kept(
		file: string,
		key: HeldKey,
		passphrase: SecretValue,
	): Promise<RememberedPassphrase> {
		const ref = passphraseRef(key.blob);
		const kept = {
			ref,
			file,
			fingerprint: fingerprint(key.blob),
		};
		const before = this.list();
		await putSecret(this.#store, ref, passphrase);
		try {
			this.change((all) => [...all.filter((one) => one.file !== file), kept]);
		} catch (failure: unknown) {
			if (!names(before, ref)) await this.#store.delete(ref);
			throw failure;
		}
		// The key that was at this path is at no path any more.
		for (const gone of before)
			if (gone.file === file && gone.ref.uri !== ref.uri)
				await this.#dropValue(gone.ref);
		return kept;
	}

	/** The record stays when the value could not be taken away. */
	remove(ref: DevhubRef): Promise<boolean> {
		return this.#inTurn(async () => {
			// Read first: nothing is taken away while the record cannot be written.
			const recorded = names(this.list(), ref);
			const deleted = await this.#store.delete(ref);
			if (recorded)
				this.change((all) => all.filter((one) => one.ref.uri !== ref.uri));
			return deleted || recorded;
		});
	}

	async #dropValue(ref: DevhubRef): Promise<void> {
		if (names(this.list(), ref)) return;
		await this.#store.delete(ref);
	}
}
