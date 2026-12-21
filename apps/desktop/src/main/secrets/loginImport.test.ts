/**
 * Saved passwords made DevHub login entries: a new one named by its site
 * and the first free number, one already there updated in place, another
 * namespace's never touched, and no value in what is said.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	devhubRef,
	isSecretName,
	type DevhubRef,
} from "../../model/secretRef.js";
import { importedName, saveImportedLogins } from "./loginImport.js";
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
			if (ref.uri === failOn) throw new Error(`${ref.uri} を保存できません`);
			values.set(ref.uri, value);
			refs.set(ref.uri, ref);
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
				{ origin: "https://a.example.test", user: "alice", password: "pa55-a" },
				{ origin: "https://b.example.test", user: "bob", password: "pa55-b" },
			],
			HINT,
		);
		expect(tally).toEqual({ added: 2, replaced: 0, failed: 0 });
		expect(book.list().map((record) => record.ref)).toEqual([
			"devhub://web/example.test-2",
			"devhub://web/example.test-3",
		]);
		expect(store.values.get("devhub://web/example.test-1")).toBe("left behind");
	});

	it("updates an entry of the namespace for the same origin and user id, and leaves other namespaces alone", async () => {
		const book = new LoginBook(join(state, "logins.json"));
		const store = memoryStore();
		book.add({
			ref: "devhub://web/console",
			origins: ["https://console.example.test", "https://other.example.test"],
			user: "alice",
			hints: ["admin"],
		});
		book.add({
			ref: "devhub://work/console",
			origins: ["https://console.example.test"],
			user: "bob",
			hints: [],
		});
		const tally = await saveImportedLogins(
			book,
			store,
			"web",
			[
				{
					origin: "https://console.example.test",
					user: "alice",
					password: "new-a",
				},
				{
					origin: "https://console.example.test",
					user: "bob",
					password: "new-b",
				},
			],
			HINT,
		);
		expect(tally).toEqual({ added: 1, replaced: 1, failed: 0 });
		expect(book.find("devhub://web/console")).toEqual({
			ref: "devhub://web/console",
			origins: ["https://console.example.test", "https://other.example.test"],
			user: "alice",
			hints: ["admin", HINT],
		});
		expect(book.find("devhub://work/console")?.hints).toEqual([]);
		expect(store.values.get("devhub://web/console")).toBe("new-a");
		expect(store.values.get("devhub://web/example.test-1")).toBe("new-b");
		expect(store.values.has("devhub://work/console")).toBe(false);
	});

	it("updates an entry once a run: the same user on a second origin it lists is a new entry", async () => {
		const book = new LoginBook(join(state, "logins.json"));
		const store = memoryStore();
		book.add({
			ref: "devhub://web/both",
			origins: ["https://a.example.test", "https://b.example.test"],
			user: "alice",
			hints: [],
		});
		const tally = await saveImportedLogins(
			book,
			store,
			"web",
			[
				{ origin: "https://a.example.test", user: "alice", password: "pa55-a" },
				{ origin: "https://b.example.test", user: "alice", password: "pa55-b" },
			],
			HINT,
		);
		expect(tally).toEqual({ added: 1, replaced: 1, failed: 0 });
		expect(store.values.get("devhub://web/both")).toBe("pa55-a");
		expect(store.values.get("devhub://web/example.test-1")).toBe("pa55-b");
	});

	it("leaves no entry whose password could not be stored, and says it without the value", async () => {
		const book = new LoginBook(join(state, "logins.json"));
		const store = memoryStore("devhub://web/example.test-1");
		const tally = await saveImportedLogins(
			book,
			store,
			"web",
			[{ origin: "https://example.test", user: "alice", password: "pa55" }],
			HINT,
		);
		expect(tally.failed).toBe(1);
		expect(tally.failure).toContain("https://example.test alice");
		expect(tally.failure).not.toContain("pa55");
		expect(book.list()).toEqual([]);
	});
});
