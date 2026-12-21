import { describe, expect, it } from "vitest";
import { Redactions, maskOf } from "../../model/redactions.js";
import { secretRef, type DevhubRef } from "../../model/secretRef.js";
import { SecretRefused, SecretResolver } from "./resolver.js";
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
			label: "file",
			get: (ref: DevhubRef) => {
				reads.push(ref.uri);
				return Promise.resolve(values[ref.uri]);
			},
			has: (ref: DevhubRef) => Promise.resolve(ref.uri in values),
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
		const redactions = new Redactions();
		const resolver = new SecretResolver({
			op: NO_OP,
			store,
			rememberUntilQuit: () => [],
			redactions,
		});
		const value = await resolver.resolve(KEY, "Claude の API キー");
		expect(value.reveal("program")).toBe(VALUE);
		expect(`${value}`).toBe(maskOf(VALUE.length));
		expect(redactions.apply(`sent ${VALUE}`)).toBe(
			`sent ${maskOf(VALUE.length)}`,
		);
	});

	it("names secrets migrate, not secrets set, for a devhub://local/ key whose old item is still there", async () => {
		const { store } = memory({});
		const resolver = new SecretResolver({
			op: NO_OP,
			store: {
				...store,
				legacy: {
					has: (name: string) => Promise.resolve(name === "cursor-api-key"),
				},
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
		expect(failure?.message).toContain("devhub --tell secrets migrate");
		expect(failure?.message).toContain("devhub.cursor-api-key");
		expect(failure?.message).not.toContain("secrets set");
		expect(
			await resolver.problem(secretRef("devhub://local/cursor-api-key")),
		).toContain("secrets migrate");
		// Never stored at all: the command that puts one in.
		expect(
			await resolver.problem(secretRef("devhub://local/github-token")),
		).toContain("devhub --tell secrets set devhub://local/github-token");
		expect(
			await resolver.problem(secretRef("devhub://work/cursor-api-key")),
		).toContain("secrets set");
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

	it("refuses a reference with no value, saying which, why and the command that puts it in", async () => {
		const { store } = memory({});
		const resolver = new SecretResolver({
			store,
			rememberUntilQuit: () => [],
			op: NO_OP,
		});
		const failure = await resolver
			.resolve(KEY, "プロファイル Codex の secret_env.OPENAI_API_KEY")
			.then(
				() => undefined,
				(error: unknown) => error as Error,
			);
		expect(failure).toBeInstanceOf(SecretRefused);
		expect(failure?.message).toMatch(
			/^プロファイル Codex の secret_env\.OPENAI_API_KEY: devhub:\/\/work\/anthropic-api-key は DevHub の保存先 \(file\) にないため/u,
		);
		expect(failure?.message).toContain(
			"devhub --tell secrets set devhub://work/anthropic-api-key",
		);
	});

	it("reads a 1Password reference with op read, the reference in its argv and the value from its stdout, masked from then on", async () => {
		const { store, reads } = memory();
		const redactions = new Redactions();
		const { op, calls } = fakeOp(() => ({ kind: "output", stdout: VALUE }));
		const resolver = new SecretResolver({
			store,
			rememberUntilQuit: () => [],
			redactions,
			op,
		});
		const value = await resolver.resolve(OP, "Claude の API キー");
		expect(value.reveal("program")).toBe(VALUE);
		expect(calls).toEqual([["read", "--no-newline", OP.uri]]);
		expect(reads).toEqual([]);
		expect(redactions.apply(VALUE)).toBe(maskOf(VALUE.length));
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
		expect(await resolver.problem(OP)).toBeUndefined();
		expect(calls).toEqual([]);
		const failure = await resolver.resolve(OP, "Claude の API キー").then(
			() => undefined,
			(error: unknown) => error as Error,
		);
		expect(failure).toBeInstanceOf(SecretRefused);
		expect(failure?.message).toMatch(/^Claude の API キー: 1Password に /u);
		expect(failure?.message).toContain("見つからなかった");
		expect(await resolver.readable(OP)).toBe(false);
		expect(await resolver.problem(OP)).toContain("見つからなかった");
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
		expect(await resolver.problem(KEY)).toBeUndefined();
		expect(
			await resolver.readable(secretRef("devhub://work/nothing-here")),
		).toBe(false);
		expect(reads).toEqual([]);
	});

	it("says a store that fails, never a value", async () => {
		const resolver = new SecretResolver({
			op: NO_OP,
			store: {
				label: "Keychain",
				get: () => Promise.reject(new Error("User canceled the operation.")),
				has: () => Promise.resolve(true),
			},
			rememberUntilQuit: () => [],
		});
		await expect(resolver.resolve(KEY, "x")).rejects.toThrow(
			"x: devhub://work/anthropic-api-key を DevHub の保存先 (Keychain) から読めませんでした (User canceled the operation.)",
		);
	});
});
