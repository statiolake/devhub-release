/**
 * The passphrases of SSH keys the person had DevHub remember
 * (`docs/secrets.md`, "SSH"; `docs/decisions/secrets.md`, record 15).
 *
 * A passphrase is a value of DevHub's store under its key's identity,
 * `devhub://ssh-passphrases/<SHA-256 of the public key, in hex>`: a
 * namespace only DevHub's SSH agent reads (`PASSPHRASE_NAMESPACE`), so no
 * setting, Agent or program is given one. `<state>/ssh-passphrases.json`
 * (0600) says which file each opens: the reference, the file's path and the
 * key's fingerprint, none of them secret.
 *
 * One is kept only after it opened the key (`openKeyFile`), so what is
 * remembered worked when it was; a file that has become another key since is
 * told by its fingerprint (`sshSecrets.ts`).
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
} from "../../../model/secretRef.js";
import type { KeyFile } from "../../../model/keyFile.js";
import { SecretRecords, FILE_LEFT_ALONE } from "../secretRecords.js";
import { putSecret, type SecretStore } from "../secretStore.js";
import type { SecretValue } from "../secretValue.js";
import { fingerprint, parsePrivateKey, type HeldKey } from "./sshKeys.js";

/** Which key file a remembered passphrase opens: nothing in it is secret. */
export interface RememberedPassphrase extends KeyFile {
	/** Where the passphrase is: `devhub://ssh-passphrases/<digest>`. */
	readonly ref: DevhubRef;
}

/**
 * The key at `file`, opened with `passphrase` (`undefined`: as it is, which
 * only a key that has none allows); throws saying why it was not.
 */
export function openKeyFile(
	file: string,
	passphrase: SecretValue | undefined,
): HeldKey {
	return parsePrivateKey(readFileSync(file, "utf8"), passphrase?.reveal("ssh"));
}

/** Where the passphrase of the key with this public blob is kept. */
export function passphraseRef(blob: Buffer): DevhubRef {
	return devhubRef(PASSPHRASE_NAMESPACE, sha256Hex(blob));
}

/** `<state>/ssh-passphrases.json` (`../secretRecords.ts`) and the passphrases it names. */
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
				unread: `これは、覚えた SSH の鍵のパスフレーズがどの鍵のファイルのものかの記録です。${FILE_LEFT_ALONE}読めるようになるまで、覚えたパスフレーズは使われず (ssh が要るときに尋ねます)、新しく覚えることも消すこともできません。パスフレーズは保存先に残っています。`,
				anew: `${SECRETS_PAGE}でパスフレーズを登録し直してください。`,
				encode: withRefUri,
			},
			onUnread,
		);
		this.#store = store;
	}

	/**
	 * Remember `passphrase`, which opened `key` at `file`: the value first,
	 * then the record, and the value taken back when the record could not be
	 * written, so none is kept that nothing names. A file it was remembered
	 * for as another key is this key's now.
	 */
	keep(
		file: string,
		key: HeldKey,
		passphrase: SecretValue,
	): Promise<RememberedPassphrase> {
		return this.#inTurn(() => this.#kept(file, key, passphrase));
	}

	/** `keep`, within its turn. */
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
			if (!before.some((one) => one.ref.uri === ref.uri))
				await this.#store.delete(ref);
			throw failure;
		}
		// The key that was at this path is at no path any more.
		for (const gone of before)
			if (gone.file === file && gone.ref.uri !== ref.uri)
				await this.#dropValue(gone.ref);
		return kept;
	}

	/**
	 * Forget the passphrase at `ref`, and every file it opens: the record stays
	 * when the value could not be taken away. Whether there was one.
	 */
	remove(ref: DevhubRef): Promise<boolean> {
		return this.#inTurn(async () => {
			// Read first: nothing is taken away while the record cannot be written.
			const recorded = this.list().some((one) => one.ref.uri === ref.uri);
			const deleted = await this.#store.delete(ref);
			if (recorded)
				this.change((all) => all.filter((one) => one.ref.uri !== ref.uri));
			return deleted || recorded;
		});
	}

	/** The value at `ref`, unless a record still names it. */
	async #dropValue(ref: DevhubRef): Promise<void> {
		if (this.list().some((one) => one.ref.uri === ref.uri)) return;
		await this.#store.delete(ref);
	}
}
