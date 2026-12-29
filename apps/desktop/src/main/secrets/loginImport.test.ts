/**
 * Saved passwords made DevHub login entries: what DevHub has of each told
 * before anything is written; a new one named by its site and the first free
 * number, one the person had replaced written in place, another namespace's
 * never touched, and no value in what is said.
 */

import { aLoginEntry } from "./logins.testKit.js";
import { SecretValue } from "./secretValue.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	devhubRef,
	isSecretName,
	type DevhubRef,
} from "../../model/secretRef.js";
import {
	importedName,
	planLoginImport,
	saveImportedLogins,
} from "./loginImport.js";
import { LoginBook } from "./logins.js";

let state = "";
beforeEach(() => {
	state = mkdtempSync(join(tmpdir(), "devhub-login-import-test-"));
});
afterEach(() => {
	rmSync(state, { recursive: true, force: true });
});

function memoryStore(failOn?: string) {
	const values = new Map<string, string>();
	const refs = new Map<string, DevhubRef>();
	return {
		values,
		set: async (ref: DevhubRef, value: string) => {
			// A store may quote what it was given.
			if (ref.uri === failOn)
				throw new Error(`${ref.uri} を保存できません: ${value}`);
			values.set(ref.uri, value);
			refs.set(ref.uri, ref);
		},
		get: async (ref: DevhubRef) => {
			if (ref.uri === failOn) throw new Error(`${ref.uri} を読めません`);
			return values.get(ref.uri);
		},
		list: async (namespace?: string) =>
			[...refs.values()].filter(
				(ref) => namespace === undefined || ref.namespace === namespace,
			),
	};
}

const HINT = "imported from Microsoft Edge（Default）";

describe("an imported entry's name", () => {
	it("is always a store name, within 64 characters", () => {
		expect(importedName("example.co.jp", 1)).toBe("example.co.jp-1");
		expect(importedName("[::1]", 2)).toBe("1--2");
		expect(importedName("___", 3)).toBe("site-3");
		const long = importedName(`${"a".repeat(80)}.example.test`, 12);
		expect(long).toHaveLength(64);
		for (const name of [long, importedName("Ünïcode.test", 1)])
			expect(isSecretName(name)).toBe(true);
	});
});

describe("saving imported logins", () => {
	it("takes the first free number, past a value already in the store with no entry", async () => {
		const book = new LoginBook(join(state, "logins.json"));
		const store = memoryStore();
		await store.set(devhubRef("web", "example.test-1"), "left behind");
		const tally = await saveImportedLogins(
			book,
			store,
			"web",
			[
				{
					origin: "https://a.example.test",
					user: "alice",
					password: new SecretValue("pa55-a"),
					standing: { kind: "new" },
				},
				{
					origin: "https://b.example.test",
					user: "bob",
					password: new SecretValue("pa55-b"),
					standing: { kind: "new" },
				},
			],
			HINT,
		);
		expect(tally).toEqual({ added: 2, replaced: [], failed: 0 });
		expect(book.list().map((record) => record.ref.uri)).toEqual([
			"devhub://web/example.test-2",
			"devhub://web/example.test-3",
		]);
		expect(store.values.get("devhub://web/example.test-1")).toBe("left behind");
	});

	it("replaces the entry it was planned for, keeping its other hints, and names it", async () => {
		const book = new LoginBook(join(state, "logins.json"));
		const store = memoryStore();
		book.add({
			ref: "devhub://web/console",
			origins: ["https://console.example.test", "https://other.example.test"],
			user: "alice",
			hints: ["admin"],
		});
		const tally = await saveImportedLogins(
			book,
			store,
			"web",
			[
				{
					origin: "https://console.example.test",
					user: "alice",
					password: new SecretValue("new-a"),
					standing: { kind: "differs", ref: "devhub://web/console" },
				},
				{
					origin: "https://console.example.test",
					user: "bob",
					password: new SecretValue("new-b"),
					standing: { kind: "new" },
				},
			],
			HINT,
		);
		expect(tally).toEqual({
			added: 1,
			replaced: [{ origin: "https://console.example.test", user: "alice" }],
			failed: 0,
		});
		expect(book.find("devhub://web/console")).toEqual({
			ref: devhubRef("web", "console"),
			origins: ["https://console.example.test", "https://other.example.test"],
			user: "alice",
			hints: ["admin", HINT],
		});
		expect(store.values.get("devhub://web/console")).toBe("new-a");
		expect(store.values.get("devhub://web/example.test-1")).toBe("new-b");
	});

	it("leaves the entry as it was when the store does not take the new password", async () => {
		const book = new LoginBook(join(state, "logins.json"));
		const store = memoryStore("devhub://web/console");
		const record = {
			ref: "devhub://web/console",
			origins: ["https://console.example.test"],
			user: "alice",
			hints: ["admin"],
		};
		book.add(record);
		const tally = await saveImportedLogins(
			book,
			store,
			"web",
			[
				{
					origin: "https://console.example.test",
					user: "alice",
					password: new SecretValue("new-a"),
					standing: { kind: "differs", ref: record.ref },
				},
			],
			HINT,
		);
		expect(tally).toMatchObject({ added: 0, replaced: [], failed: 1 });
		expect(book.find(record.ref)).toEqual({
			...record,
			ref: devhubRef("web", "console"),
		});
	});

	it("makes an entry anew for one deleted since it was planned", async () => {
		const book = new LoginBook(join(state, "logins.json"));
		const store = memoryStore();
		const tally = await saveImportedLogins(
			book,
			store,
			"web",
			[
				{
					origin: "https://example.test",
					user: "alice",
					password: new SecretValue("pa55"),
					standing: { kind: "differs", ref: "devhub://web/gone" },
				},
			],
			HINT,
		);
		expect(tally).toEqual({ added: 1, replaced: [], failed: 0 });
		expect(book.list().map((record) => record.ref.uri)).toEqual([
			"devhub://web/example.test-1",
		]);
	});

	it("leaves no entry whose password could not be stored, and says it without the value", async () => {
		const book = new LoginBook(join(state, "logins.json"));
		const store = memoryStore("devhub://web/example.test-1");
		const tally = await saveImportedLogins(
			book,
			store,
			"web",
			[
				{
					origin: "https://example.test",
					user: "alice",
					password: new SecretValue("pa55"),
					standing: { kind: "new" },
				},
			],
			HINT,
		);
		expect(tally.failed).toBe(1);
		expect(tally.failure).toContain("https://example.test alice");
		expect(tally.failure).not.toContain("pa55");
		expect(book.list()).toEqual([]);
	});
});

describe("what DevHub has of a saved password, before any is brought in", () => {
	/** The entries, each with its password in the store (none: undefined). */
	async function kept(
		entries: Readonly<
			Record<string, { origins: string[]; user: string; password?: string }>
		>,
		failOn?: string,
	) {
		const book = new LoginBook(join(state, "logins.json"));
		const store = memoryStore(failOn);
		for (const [uri, { origins, user, password }] of Object.entries(entries)) {
			book.add(aLoginEntry({ ref: uri, origins, user }));
			if (password !== undefined) store.values.set(uri, password);
		}
		/** Each saved password as `origin user password`, and how it stands. */
		return async (...logins: readonly string[]) => {
			const asked: string[] = [];
			const { logins: planned } = await planLoginImport(
				book,
				store,
				"web",
				logins.map((login) => {
					const [origin, user, password] = login.split(" ");
					return { origin: `https://${origin!}`, user: user!, password };
				}),
				async ({ user, password }) => {
					asked.push(user);
					return new SecretValue(password!);
				},
			);
			return { standings: planned.map(({ standing }) => standing), asked };
		};
	}
	const console_ = {
		"devhub://web/console": {
			origins: ["https://console.example.test"],
			user: "alice",
			password: "pa55",
		},
	};

	it("is not known of any while DevHub's logins cannot be read: why is said, nothing is asked for", async () => {
		const path = join(state, "unreadable.json");
		writeFileSync(path, "{ not json");
		const passwordOf = vi.fn(async () => new SecretValue("pa55"));
		const { logins, unread } = await planLoginImport(
			new LoginBook(path),
			memoryStore(),
			"web",
			[{ origin: "https://console.example.test", user: "alice" }],
			passwordOf,
		);
		expect(logins).toEqual([]);
		expect(unread).toContain("を読めませんでした");
		expect(unread).toContain("このファイルを直してください");
		expect(passwordOf).not.toHaveBeenCalled();
	});

	it("is the same, another, or none, and only one with an entry is decrypted", async () => {
		const plan = await kept(console_);
		expect(await plan("console.example.test alice pa55")).toEqual({
			standings: [{ kind: "same", ref: "devhub://web/console" }],
			asked: ["alice"],
		});
		expect(
			await plan(
				"console.example.test alice newer",
				"console.example.test bob pa55",
				"other.example.test alice pa55",
			),
		).toEqual({
			standings: [
				{ kind: "differs", ref: "devhub://web/console" },
				{ kind: "new" },
				{ kind: "new" },
			],
			asked: ["alice"],
		});
	});

	it("is none of another namespace's: those are the person's own", async () => {
		const plan = await kept({
			"devhub://work/console": console_["devhub://web/console"],
		});
		expect((await plan("console.example.test alice newer")).standings).toEqual([
			{ kind: "new" },
		]);
	});

	it("is asked about when DevHub's cannot be read, and not when there is none", async () => {
		const unread = await kept(console_, "devhub://web/console");
		expect((await unread("console.example.test alice pa55")).standings).toEqual(
			[{ kind: "differs", ref: "devhub://web/console" }],
		);
		rmSync(join(state, "logins.json"));
		const { password: _none, ...entry } = console_["devhub://web/console"];
		const empty = await kept({ "devhub://web/console": entry });
		expect((await empty("console.example.test alice pa55")).standings).toEqual([
			{ kind: "new", ref: "devhub://web/console" },
		]);
	});

	it("is one login's for each entry, the one with its password first, whatever the order", async () => {
		const plan = await kept({
			"devhub://web/both": {
				origins: ["https://a.example.test", "https://b.example.test"],
				user: "alice",
				password: "pa55-a",
			},
		});
		// b's differs from the entry's, which is a's: b's is one of its own.
		expect(
			(await plan("b.example.test alice pa55-b", "a.example.test alice pa55-a"))
				.standings,
		).toEqual([{ kind: "new" }, { kind: "same", ref: "devhub://web/both" }]);
		// Neither has it: the first would replace it, and the other is new.
		expect(
			(await plan("a.example.test alice x", "b.example.test alice y"))
				.standings,
		).toEqual([{ kind: "differs", ref: "devhub://web/both" }, { kind: "new" }]);
	});
});
