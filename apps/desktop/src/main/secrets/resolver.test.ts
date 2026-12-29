import { describe, expect, it } from "vitest";
import { bothRead } from "../../model/refusal.js";
import { maskOf } from "../../model/redactions.js";
import { handedOut } from "./handedOut.js";
import {
	SECRETS_PAGE,
	secretRef,
	type DevhubRef,
} from "../../model/secretRef.js";
import { SecretMissing, SecretRefused, SecretResolver } from "./resolver.js";
import { OpSource, type OpRunResult } from "./sources/op.js";

const VALUE = "sk-test-DEVHUB-placed-secret";
const KEY = secretRef("devhub://work/anthropic-api-key");
const OP = secretRef("op://Private/Anthropic/credential");

/** A store in memory that counts its reads. */
function memory(values: Record<string, string> = { [KEY.uri]: VALUE }) {
	const reads: string[] = [];
	return {
		reads,
		store: {
			label: "file" as const,
			get: (ref: DevhubRef) => {
				reads.push(ref.uri);
				return Promise.resolve(values[ref.uri]);
			},
			has: (ref: DevhubRef) => Promise.resolve(ref.uri in values),
			whyAbsent: () => Promise.resolve(undefined),
		},
	};
}

/** No `op` here: a test that is not about 1Password never runs one. */
const NO_OP = new OpSource({
	program: () =>
		Promise.resolve({
			kind: "unavailable",
			configured: "op",
			lookup: { kind: "path", directories: [] },
		}),
});

/** `op`, faked: each run answers `answer`, and is counted. */
function fakeOp(answer: () => OpRunResult) {
	const calls: string[][] = [];
	return {
		calls,
		op: new OpSource({
			program: () =>
				Promise.resolve({ kind: "absolute_path", value: "/opt/op/bin/op" }),
			run: (_program, args) => {
				calls.push([...args]);
				return Promise.resolve(answer());
			},
		}),
	};
}

describe("the resolver", () => {
	it("reads DevHub's store, and masks the value from then on", async () => {
		const { store } = memory();
		const resolver = new SecretResolver({
			op: NO_OP,
			store,
			rememberUntilQuit: () => [],
		});
		const value = await resolver.resolve(KEY, "Claude の API キー");
		expect(value.reveal("program")).toBe(VALUE);
		expect(`${value}`).toBe(maskOf(VALUE.length));
		expect(handedOut.masked(`sent ${VALUE}`)).toBe(
			`sent ${maskOf(VALUE.length)}`,
		);
	});

	it("says why nothing is there as the store knows it, and never that it is to be registered", async () => {
		const { store } = memory({});
		const missing: string[] = [];
		const resolver = new SecretResolver({
			op: NO_OP,
			missing: (ref) => missing.push(ref),
			store: {
				...store,
				whyAbsent: (ref: DevhubRef) =>
					Promise.resolve(
						ref.uri === "devhub://local/cursor-api-key"
							? bothRead(`${ref.uri} はまだ移されていません。`)
							: undefined,
					),
			},
			rememberUntilQuit: () => [],
		});
		const failure = await resolver
			.resolve(
				secretRef("devhub://local/cursor-api-key"),
				"プロファイル Cursor",
			)
			.then(
				() => undefined,
				(error: unknown) => error as Error,
			);
		expect(failure).toBeInstanceOf(SecretRefused);
		expect(failure?.message).toBe(
			"プロファイル Cursor: devhub://local/cursor-api-key はまだ移されていません。",
		);
		expect(failure).not.toBeInstanceOf(SecretMissing);
		expect(missing).toEqual([]);
		expect(failure?.message).not.toContain(SECRETS_PAGE);
		// Never stored at all: the page it is registered on.
		for (const ref of [
			"devhub://local/github-token",
			"devhub://work/cursor-api-key",
		])
			await expect(resolver.resolve(secretRef(ref), "x")).rejects.toThrow(
				SECRETS_PAGE,
			);
	});

	it("reads again at each use, unless its source is remembered until quit", async () => {
		const plain = memory();
		const each = new SecretResolver({
			op: NO_OP,
			store: plain.store,
			rememberUntilQuit: () => [],
		});
		await each.resolve(KEY, "x");
		await each.resolve(KEY, "x");
		expect(plain.reads).toHaveLength(2);

		const kept = memory();
		const remembered = new SecretResolver({
			op: NO_OP,
			store: kept.store,
			rememberUntilQuit: () => ["devhub://work"],
		});
		await remembered.resolve(KEY, "x");
		await remembered.resolve(KEY, "x");
		expect(kept.reads).toHaveLength(1);
		remembered.forget();
		await remembered.resolve(KEY, "x");
		expect(kept.reads).toHaveLength(2);
	});

	it("refuses a reference with no value, saying which, why and what to ask the person, who is told", async () => {
		const { store } = memory({});
		const missing: string[] = [];
		const resolver = new SecretResolver({
			store,
			missing: (ref) => missing.push(ref),
			rememberUntilQuit: () => [],
			op: NO_OP,
		});
		const failure = await resolver
			.resolve(KEY, "プロファイル Codex の secret_env.OPENAI_API_KEY")
			.then(
				() => undefined,
				(error: unknown) => error as Error,
			);
		expect(failure).toBeInstanceOf(SecretMissing);
		expect((failure as SecretMissing).ref).toBe(KEY.uri);
		expect(failure?.message).toMatch(
			/^プロファイル Codex の secret_env\.OPENAI_API_KEY: devhub:\/\/work\/anthropic-api-key の値が DevHub の保存先 \(file\) に登録されていないため/u,
		);
		expect(failure?.message).toContain(SECRETS_PAGE);
		expect(failure?.message).toContain("マスターに頼んで");
		expect(failure?.message).not.toContain("pbpaste");
		expect(missing).toEqual([KEY.uri]);
	});

	it("says each use of a value, a kept one too, and none for asking whether it can be read", async () => {
		const { store } = memory();
		const used: string[] = [];
		const resolver = new SecretResolver({
			op: NO_OP,
			store,
			used: (ref) => used.push(ref.uri),
			rememberUntilQuit: () => ["devhub://work"],
		});
		await resolver.readable(KEY);
		expect(used).toEqual([]);
		await resolver.resolve(KEY, "x");
		await resolver.resolve(KEY, "x");
		expect(used).toEqual([KEY.uri, KEY.uri]);
	});

	it("reads a 1Password reference with op read, the reference in its argv and the value from its stdout, masked from then on", async () => {
		const { store, reads } = memory();
		const secret = "op-value-for-this-test";
		const { op, calls } = fakeOp(() => ({ kind: "output", stdout: secret }));
		const resolver = new SecretResolver({
			store,
			rememberUntilQuit: () => [],
			op,
		});
		const value = await resolver.resolve(OP, "Claude の API キー");
		expect(value.reveal("program")).toBe(secret);
		expect(calls).toEqual([["read", "--no-newline", OP.uri]]);
		expect(reads).toEqual([]);
		expect(handedOut.masked(secret)).toBe(maskOf(secret.length));
		// Not kept: read again, and 1Password asked again.
		await resolver.resolve(OP, "Claude の API キー");
		expect(calls).toHaveLength(2);
	});

	it("keeps a 1Password value until quit when its vault is in remember_until_quit: one read per run", async () => {
		const { store } = memory();
		const { op, calls } = fakeOp(() => ({ kind: "output", stdout: VALUE }));
		const resolver = new SecretResolver({
			store,
			rememberUntilQuit: () => ["op://Private"],
			op,
		});
		await resolver.resolve(OP, "x");
		await resolver.resolve(OP, "x");
		expect(calls).toHaveLength(1);
		resolver.forget();
		await resolver.resolve(OP, "x");
		expect(calls).toHaveLength(2);
	});

	it("counts a 1Password reference readable, asking nothing, until a read of it fails in this run", async () => {
		const { store } = memory();
		const { op, calls } = fakeOp(() => ({
			kind: "failed",
			stderr:
				'[ERROR] 2026/01/01 00:00:00 could not read secret: "Anthropic" isn\'t an item in the "Private" vault.\n',
			code: 1,
		}));
		const resolver = new SecretResolver({
			store,
			rememberUntilQuit: () => [],
			op,
		});
		expect(await resolver.readable(OP)).toBe(true);
		expect(calls).toEqual([]);
		const failure = await resolver.resolve(OP, "Claude の API キー").then(
			() => undefined,
			(error: unknown) => error as Error,
		);
		expect(failure).toBeInstanceOf(SecretRefused);
		expect(failure?.message).toMatch(/^Claude の API キー: 1Password に /u);
		expect(failure?.message).toContain("見つからなかった");
		// "No" would be that there is none, which nobody said.
		await expect(resolver.readable(OP)).rejects.toThrow("見つからなかった");
		resolver.forget();
		expect(await resolver.readable(OP)).toBe(true);
	});

	it("says whether one can be resolved without reading it", async () => {
		const { store, reads } = memory();
		const resolver = new SecretResolver({
			store,
			rememberUntilQuit: () => [],
			op: NO_OP,
		});
		expect(await resolver.readable(KEY)).toBe(true);
		expect(
			await resolver.readable(secretRef("devhub://work/nothing-here")),
		).toBe(false);
		expect(reads).toEqual([]);
	});

	it("says a store that fails, never a value", async () => {
		const missing: string[] = [];
		const resolver = new SecretResolver({
			op: NO_OP,
			store: {
				label: "Keychain" as const,
				get: () => Promise.reject(new Error("User canceled the operation.")),
				whyAbsent: () => Promise.resolve(undefined),
				has: () => Promise.reject(new Error("User canceled the operation.")),
			},
			rememberUntilQuit: () => [],
			missing: (ref) => missing.push(ref),
		});
		// Never taken for one that is not registered: that invites a new value
		// over the one that is there.
		await expect(resolver.readable(KEY)).rejects.toThrow("User canceled");
		await expect(resolver.resolve(KEY, "x")).rejects.toThrow(
			"x: devhub://work/anthropic-api-key を DevHub の保存先 (Keychain) から読めませんでした (User canceled the operation.)",
		);
		expect(missing).toEqual([]);
	});

	it("takes none for not registered while the store cannot say why nothing is there", async () => {
		const missing: string[] = [];
		const resolver = new SecretResolver({
			op: NO_OP,
			store: {
				label: "Keychain" as const,
				get: () => Promise.resolve(undefined),
				has: () => Promise.resolve(false),
				whyAbsent: () =>
					Promise.reject(new Error("User canceled the operation.")),
			},
			rememberUntilQuit: () => [],
			missing: (ref) => missing.push(ref),
		});
		const failure = await resolver
			.resolve(secretRef("devhub://local/github-token"), "x")
			.catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(SecretRefused);
		expect(failure).not.toBeInstanceOf(SecretMissing);
		expect((failure as Error).message).toContain("User canceled");
		expect(missing).toEqual([]);
	});
});
