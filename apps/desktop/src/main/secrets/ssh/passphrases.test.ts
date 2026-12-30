import { SecretValue } from "../secretValue.js";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Refusal } from "../../../model/refusal.js";
import type { DevhubRef } from "../../../model/secretRef.js";
import { openKeyFile, PassphraseBook, passphraseRef } from "./passphrases.js";
import { SshKeyRefused } from "./sshKeys.js";
import { writeKey } from "./sshKeys.testKit.js";
import { makeTempDir } from "../../../model/temp.testKit.js";

/** A test value: no secret. */
const TEXT = "passphrase-for-tests-only";
const PASSPHRASE = new SecretValue(TEXT);

let state = "";
beforeEach(() => {
	state = makeTempDir("devhub-passphrases-");
});
function setup() {
	const values = new Map<string, string>();
	const store = {
		set: (ref: DevhubRef, value: string) => {
			values.set(ref.uri, value);
			return Promise.resolve();
		},
		delete: (ref: DevhubRef) => Promise.resolve(values.delete(ref.uri)),
	};
	const book = new PassphraseBook(join(state, "ssh-passphrases.json"), store);
	return { book, store, values };
}

function keyFile(name: string): string {
	const path = join(state, name);
	writeKey(path, name, TEXT);
	return path;
}

describe("the remembered passphrases", () => {
	it("keep the value in the store alone, and which file it opens in a 0600 file", async () => {
		const { book, values } = setup();
		const file = keyFile("id_a");
		const key = openKeyFile(file, PASSPHRASE);
		const kept = await book.keep(file, key, PASSPHRASE);
		expect(kept.ref).toEqual(passphraseRef(key.blob));
		expect(values.get(kept.ref.uri)).toBe(TEXT);
		const path = join(state, "ssh-passphrases.json");
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(readFileSync(path, "utf8")).not.toContain(TEXT);
		expect(book.list()).toEqual([kept]);
	});

	it("keep one value for one key at two files, until neither is named", async () => {
		const { book, values } = setup();
		const file = keyFile("id_a");
		const copy = join(state, "id_copy");
		writeFileSync(copy, readFileSync(file), { mode: 0o600 });
		const key = openKeyFile(file, PASSPHRASE);
		await book.keep(file, key, PASSPHRASE);
		await book.keep(copy, key, PASSPHRASE);
		expect(book.list().map((one) => one.file)).toEqual([file, copy]);
		expect(values.size).toBe(1);
		// The copy becomes another key: the first file still needs the value.
		const other = keyFile("id_copy");
		await book.keep(other, openKeyFile(other, PASSPHRASE), PASSPHRASE);
		expect(values.size).toBe(2);
		expect(await book.remove(passphraseRef(key.blob))).toBe(true);
		expect(await book.remove(passphraseRef(key.blob))).toBe(false);
		expect(values.size).toBe(1);
	});

	it("keep a value whose record is written while another change is on its way", async () => {
		const { book, values } = setup();
		const file = keyFile("id_a");
		const key = openKeyFile(file, PASSPHRASE);
		await book.keep(file, key, PASSPHRASE);
		await Promise.all([
			book.remove(passphraseRef(key.blob)),
			book.keep(file, key, PASSPHRASE),
		]);
		expect(book.list().map((one) => one.ref.uri)).toEqual([...values.keys()]);
		expect(values.size).toBe(1);
	});

	it("touch neither the file nor the store while which keys they are for cannot be read", async () => {
		const { book, values } = setup();
		const file = keyFile("id_a");
		const kept = await book.keep(
			file,
			openKeyFile(file, PASSPHRASE),
			PASSPHRASE,
		);
		const path = join(state, "ssh-passphrases.json");
		writeFileSync(path, "{ half");
		const other = keyFile("id_b");
		const key = openKeyFile(other, PASSPHRASE);
		await expect(book.keep(other, key, PASSPHRASE)).rejects.toThrow(Refusal);
		await expect(book.remove(passphraseRef(key.blob))).rejects.toThrow(Refusal);
		expect([...values]).toEqual([[kept.ref.uri, TEXT]]);
		expect(readFileSync(path, "utf8")).toBe("{ half");
		expect(book.look().unread).toContain(path);
		expect(book.look().unread).not.toContain(TEXT);
	});

	it("keep which key one is for while the store does not take its value away", async () => {
		const { book, store } = setup();
		const file = keyFile("id_a");
		const kept = await book.keep(
			file,
			openKeyFile(file, PASSPHRASE),
			PASSPHRASE,
		);
		store.delete = () => Promise.reject(new Refusal("locked"));
		await expect(
			book.remove(passphraseRef(openKeyFile(file, PASSPHRASE).blob)),
		).rejects.toThrow("locked");
		expect(book.list()).toEqual([kept]);
	});

	it("keep no value that no record names, when the record could not be written", async () => {
		const { book, store, values } = setup();
		const file = keyFile("id_a");
		const { set } = store;
		store.set = (ref, value) => {
			// A folder stands where the record goes: it cannot be put there.
			mkdirSync(join(state, "ssh-passphrases.json"));
			return set(ref, value);
		};
		await expect(
			book.keep(file, openKeyFile(file, PASSPHRASE), PASSPHRASE),
		).rejects.toThrow();
		expect([...values]).toEqual([]);
	});

	it("tell a key that has none from one whose passphrase is wrong", () => {
		const file = keyFile("id_a");
		for (const passphrase of [undefined, new SecretValue("wrong")])
			expect(() => openKeyFile(file, passphrase)).toThrow(SshKeyRefused);
	});
});
