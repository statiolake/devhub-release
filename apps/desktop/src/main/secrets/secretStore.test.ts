/**
 * DevHub's secret store: 0600 files where there is no Keychain (Linux), and
 * the macOS Keychain through `security` (a stub here), the value never in an
 * argv and never in what a listing says.
 */

import {
	chmodSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	FileSecretStore,
	KeychainSecretStore,
	platformSecretStore,
	type SecurityRunner,
	runProgram,
} from "./secretStore.js";
import { SECRET_FILE_BYTES } from "./secretFile.js";
import { Refusal } from "../../model/refusal.js";
import { devhubRef, SECRETS_PAGE } from "../../model/secretRef.js";

const SECRET = "sk-ant-api03-not-a-real-key";

/** The gitignored scratch root; never the OS temp directory. */
const SCRATCH_ROOT = fileURLToPath(
	new URL("../../../../../.spike/", import.meta.url),
);
const scratch: string[] = [];
afterEach(() => {
	for (const directory of scratch.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

function directory(): string {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	const made = mkdtempSync(join(SCRATCH_ROOT, "secrets-"));
	scratch.push(made);
	return join(made, "secrets");
}

const KEY = devhubRef("work", "anthropic-api-key");
const OTHER = devhubRef("local", "github-token");

describe("the file store", () => {
	it("keeps each secret in a 0600 file under its namespace's 0700 directory, and reads it back", async () => {
		const where = directory();
		const store = new FileSecretStore(where);
		await store.set(KEY, SECRET);
		expect(statSync(where).mode & 0o777).toBe(0o700);
		expect(statSync(join(where, "work")).mode & 0o777).toBe(0o700);
		expect(
			statSync(join(where, "work", "anthropic-api-key")).mode & 0o777,
		).toBe(0o600);
		expect(await store.get(KEY)).toBe(SECRET);
		expect(await store.has(KEY)).toBe(true);
		expect(await store.has(OTHER)).toBe(false);
	});

	it("keeps one of the most a secret may be, and refuses one byte more", async () => {
		const where = directory();
		const store = new FileSecretStore(where);
		const big = devhubRef("local", "big");
		await store.set(big, "k".repeat(SECRET_FILE_BYTES));
		expect(await store.get(big)).toBe("k".repeat(SECRET_FILE_BYTES));
		await expect(
			store.set(
				devhubRef("local", "bigger"),
				"k".repeat(SECRET_FILE_BYTES + 1),
			),
		).rejects.toThrow(`上限 ${String(SECRET_FILE_BYTES)} バイトを超えている`);
		expect((await store.list()).map((ref) => ref.uri)).toEqual([
			"devhub://local/big",
		]);
	});

	it("says what stands where its folder would be", async () => {
		const parent = directory();
		mkdirSync(parent);
		const where = join(parent, "secrets");
		writeFileSync(where, "not a folder");
		await expect(new FileSecretStore(where).set(KEY, SECRET)).rejects.toThrow(
			`${where} がフォルダではないため`,
		);
	});

	it("lists references only, of one namespace or all, replaces in place, and deletes", async () => {
		const store = new FileSecretStore(directory());
		await store.set(OTHER, "one");
		await store.set(KEY, "two");
		await store.set(KEY, "three");
		expect((await store.list()).map((ref) => ref.uri)).toEqual([
			"devhub://local/github-token",
			"devhub://work/anthropic-api-key",
		]);
		expect((await store.list("work")).map((ref) => ref.uri)).toEqual([
			"devhub://work/anthropic-api-key",
		]);
		expect(await store.list("nothing")).toEqual([]);
		expect(await store.get(KEY)).toBe("three");
		expect(await store.delete(KEY)).toBe(true);
		expect(await store.delete(KEY)).toBe(false);
		expect(await store.get(KEY)).toBeUndefined();
	});

	it("refuses a file others can read, and writes nothing over it until it is repaired or removed", async () => {
		const where = directory();
		const store = new FileSecretStore(where);
		await store.set(KEY, SECRET);
		const path = join(where, "work", "anthropic-api-key");
		chmodSync(path, 0o644);
		for (const asked of [
			() => store.get(KEY),
			() => store.has(KEY),
			() => store.set(KEY, "another-value"),
		]) {
			const refusal = await asked().then(
				() => undefined,
				(error: unknown) => error as Error,
			);
			expect(refusal).toBeInstanceOf(Refusal);
			expect(refusal?.message).toContain("0600");
			expect(refusal?.message).toContain(SECRETS_PAGE);
			expect(refusal?.message).not.toContain(SECRET);
		}
		// As it was, alone, and still among what is held.
		expect(readFileSync(path, "utf8")).toBe(SECRET);
		expect(statSync(path).mode & 0o777).toBe(0o644);
		expect(readdirSync(join(where, "work"))).toEqual(["anthropic-api-key"]);
		expect((await store.list()).map((ref) => ref.uri)).toEqual([KEY.uri]);
		chmodSync(path, 0o600);
		expect(await store.get(KEY)).toBe(SECRET);
		chmodSync(path, 0o644);
		expect(await store.delete(KEY)).toBe(true);
		await store.set(KEY, "another-value");
		expect(await store.get(KEY)).toBe("another-value");
	});

	it("neither follows a symlink where a secret would be nor puts a file in its place", async () => {
		const where = directory();
		const store = new FileSecretStore(where);
		await store.set(OTHER, "one");
		const target = join(where, "..", "elsewhere");
		writeFileSync(target, SECRET, { mode: 0o600 });
		const link = join(where, "local", "linked");
		symlinkSync(target, link);
		const ref = devhubRef("local", "linked");
		await expect(store.set(ref, "another-value")).rejects.toThrow(
			"シンボリックリンク",
		);
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
		expect(readFileSync(target, "utf8")).toBe(SECRET);
		// Listed, so that it can be removed; what it points at stays.
		expect((await store.list("local")).map((one) => one.uri)).toContain(
			ref.uri,
		);
		expect(await store.delete(ref)).toBe(true);
		expect(readFileSync(target, "utf8")).toBe(SECRET);
	});

	it("refuses an empty value", async () => {
		const store = new FileSecretStore(directory());
		await expect(store.set(KEY, "")).rejects.toThrow("値が空のため");
	});

	it("says a devhub://local/ reference whose old item is there is not moved yet, and nothing of another", async () => {
		const where = directory();
		mkdirSync(where, { recursive: true, mode: 0o700 });
		writeFileSync(join(where, "anthropic-api-key"), SECRET, { mode: 0o600 });
		const store = new FileSecretStore(where);
		const why = await store.whyAbsent(devhubRef("local", "anthropic-api-key"));
		expect(why?.message).toContain("devhub --tell secrets migrate");
		expect(why?.shown).not.toContain("マスター");
		for (const said of [why?.message, why?.shown]) {
			expect(said).toContain("devhub.anthropic-api-key");
			expect(said).not.toContain(SECRET);
		}
		expect(await store.whyAbsent(devhubRef("local", "other"))).toBeUndefined();
		expect(
			await store.whyAbsent(devhubRef("work", "anthropic-api-key")),
		).toBeUndefined();
	});

	it("reads, lists and deletes the items of before references, for migrate alone", async () => {
		const where = directory();
		mkdirSync(where, { recursive: true, mode: 0o700 });
		writeFileSync(join(where, "anthropic-api-key"), SECRET, { mode: 0o600 });
		const store = new FileSecretStore(where);
		await store.set(OTHER, "kept");
		expect(await store.legacy.list()).toEqual(["anthropic-api-key"]);
		expect(await store.legacy.has("anthropic-api-key")).toBe(true);
		expect(await store.legacy.get("anthropic-api-key")).toBe(SECRET);
		expect(await store.legacy.delete("anthropic-api-key")).toBe(true);
		expect(await store.legacy.has("anthropic-api-key")).toBe(false);
		expect(await store.legacy.list()).toEqual([]);
		await expect(store.legacy.get("../x")).rejects.toThrow(
			"以前のシークレットの名前ではありません",
		);
	});

	it("is the store wherever there is no Keychain", () => {
		expect(platformSecretStore("/state", "linux")).toBeInstanceOf(
			FileSecretStore,
		);
		expect(platformSecretStore("/state", "darwin")).toBeInstanceOf(
			KeychainSecretStore,
		);
	});
});

describe("running security", () => {
	it("says, by name, a run that stopped reading its input before it had it, and never what the input was", async () => {
		const input = `add-generic-password -X ${"ab".repeat(2 * 1024 * 1024)}\n`;
		const result = await runProgram("/bin/sh", ["-c", "exit 0"], input);
		expect(result.code).not.toBe(0);
		expect(result.failure).toBe("sh が入力を最後まで読まずに終わりました");
		expect(result.failure).not.toContain("abab");
		expect(result.failure).not.toContain("add-generic-password");
	});

	it("says, by name, a program that could not run", async () => {
		const result = await runProgram("/nonexistent/security", ["-i"], "x\n");
		expect(result.code).toBe(1);
		expect(result.failure).toBe(
			"/nonexistent/security か作業フォルダが見つからないため、起動できませんでした",
		);
	});

	it("gives a program's exit code and what it printed, one that reads no input too", async () => {
		expect(
			await runProgram("/bin/sh", ["-c", "echo out; echo why >&2; exit 44"]),
		).toEqual({ code: 44, stdout: "out\n", stderr: "why\n" });
	});

	it("says one that was stopped before its end", async () => {
		const result = await runProgram("/bin/sh", ["-c", "kill -9 $$"]);
		expect(result.code).toBe(1);
		expect(result.failure).toBe("/bin/sh がシグナル SIGKILL で終わりました");
	});

	it("puts the reason in the Keychain's refusal, the value never", async () => {
		const store = new KeychainSecretStore(() =>
			Promise.resolve({
				code: 1,
				stdout: "",
				stderr: "",
				failure: "/usr/bin/security stopped reading its input (write EPIPE)",
			}),
		);
		const refusal = store.set(KEY, SECRET);
		await expect(refusal).rejects.toThrow(
			"キーチェーンに devhub://work/anthropic-api-key を保存できませんでした（/usr/bin/security stopped reading its input (write EPIPE)）",
		);
		await refusal.catch((error: Error) => {
			expect(error.message).not.toContain(SECRET);
			expect(error.message).not.toContain(Buffer.from(SECRET).toString("hex"));
		});
	});
});

describe("the Keychain store", () => {
	function stub(
		answers: Record<
			string,
			{ code: number; stdout?: string; stderr?: string; failure?: string }
		>,
	) {
		const calls: { args: readonly string[]; stdin?: string }[] = [];
		const run: SecurityRunner = (args, stdin) => {
			calls.push(stdin === undefined ? { args } : { args, stdin });
			return Promise.resolve({
				stdout: "",
				stderr: "",
				...(answers[args[0]!] ?? { code: 0 }),
			});
		};
		return { calls, store: new KeychainSecretStore(run) };
	}

	it("writes through security -i, the service the reference, the value hex-encoded on stdin and in no argv", async () => {
		const { calls, store } = stub({});
		await store.set(KEY, SECRET);
		expect(calls).toHaveLength(1);
		expect(calls[0]!.args).toEqual(["-i"]);
		expect(calls[0]!.args.join(" ")).not.toContain(SECRET);
		expect(calls[0]!.stdin).not.toContain(SECRET);
		expect(calls[0]!.stdin).toBe(
			`add-generic-password -U -s devhub://work/anthropic-api-key -a devhub -X ${Buffer.from(SECRET).toString("hex")}\n`,
		);
	});

	it("refuses, asking nothing of the Keychain, a secret over the most a file may hold", async () => {
		const { calls, store } = stub({});
		await expect(
			store.set(KEY, "k".repeat(SECRET_FILE_BYTES + 1)),
		).rejects.toThrow(`上限 ${String(SECRET_FILE_BYTES)} バイト`);
		expect(calls).toEqual([]);
	});

	it("reads, probes without the value, deletes and lists the devhub:// items", async () => {
		const { calls, store } = stub({
			"find-generic-password": {
				code: 0,
				stderr: `password: "${SECRET}"\n`,
			},
			"dump-keychain": {
				code: 0,
				stdout: [
					'    "svce"<blob>="devhub://work/anthropic-api-key"',
					'    "svce"<blob>="someone-else"',
					'    "svce"<blob>="devhub.anthropic-admin-key"',
					'    "svce"<blob>="devhub://local/github-token"',
				].join("\n"),
			},
		});
		expect(await store.get(KEY)).toBe(SECRET);
		expect(await store.has(KEY)).toBe(true);
		expect((await store.list()).map((ref) => ref.uri)).toEqual([
			"devhub://local/github-token",
			"devhub://work/anthropic-api-key",
		]);
		expect(await store.legacy.list()).toEqual(["anthropic-admin-key"]);
		expect(await store.delete(KEY)).toBe(true);
		expect(calls.map((call) => call.args)).toEqual([
			[
				"find-generic-password",
				"-s",
				"devhub://work/anthropic-api-key",
				"-a",
				"devhub",
				"-g",
			],
			[
				"find-generic-password",
				"-s",
				"devhub://work/anthropic-api-key",
				"-a",
				"devhub",
			],
			["dump-keychain"],
			["dump-keychain"],
			[
				"delete-generic-password",
				"-s",
				"devhub://work/anthropic-api-key",
				"-a",
				"devhub",
			],
		]);
	});

	/** What `security` prints of a value for `-g` (`print_buffer`). */
	const printed = (value: string | Buffer): string => {
		const bytes = Buffer.from(value as string);
		const plain = (byte: number) =>
			byte >= 0x20 && byte <= 0x7e && byte !== 0x5c;
		const ascii = [...bytes]
			.map((byte) =>
				plain(byte)
					? String.fromCharCode(byte)
					: `\\${byte.toString(8).padStart(3, "0")}`,
			)
			.join("");
		const text = bytes.some(plain) ? `"${ascii}"` : "";
		if (bytes.every(plain)) return `password: ${text}\n`;
		const hex = bytes.toString("hex").toUpperCase();
		return `password: 0x${hex} ${text === "" ? "" : ` ${text}`}\n`;
	};

	it.each([
		["printable text", SECRET],
		["text with quotes", 'a"b" 0x41 "'],
		["a value that is hex digits", "e38391e382b9"],
		["a value that looks like what is printed of bytes", '0x41  "A"'],
		["a backslash", "a\\b\\134"],
		["Japanese", "合言葉"],
		["Japanese and ASCII", "合言葉 pass"],
		["lines", "-----BEGIN KEY-----\nabc\n-----END KEY-----\n"],
		["a lone line end", "\n"],
		["a byte order mark", "\ufeffa"],
	])("reads back what was stored: %s", async (_, value) => {
		const { store } = stub({
			"find-generic-password": { code: 0, stderr: printed(value) },
		});
		expect(await store.get(KEY)).toBe(value);
		expect(await store.legacy.get("github-token")).toBe(value);
	});

	it("has none in an empty item", async () => {
		const { store } = stub({
			"find-generic-password": { code: 0, stderr: printed("") },
		});
		expect(await store.get(KEY)).toBeUndefined();
	});

	it.each([
		["bytes that are no text", printed(Buffer.from([0x41, 0xff]))],
		["a form it does not know", `secret: ${SECRET}\n`],
	])("refuses, never guessing and never saying it, %s", async (_, stderr) => {
		const { store } = stub({ "find-generic-password": { code: 0, stderr } });
		const failure = await store.get(KEY).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(Refusal);
		expect((failure as Error).message).toContain("読めませんでした");
		expect((failure as Error).message).not.toContain(SECRET);
		expect((failure as Error).message).not.toContain("41FF");
	});

	it("says a refused write with every reason given, without the value", async () => {
		const hex = Buffer.from(SECRET).toString("hex");
		const { store } = stub({
			"-i": {
				code: 45,
				// An update that is refused goes on to add the item, which is there.
				stderr: [
					"security: SecKeychainItemModifyContent: User canceled the operation.",
					"security: SecKeychainItemCreateFromContent (<default>): The specified item already exists in the keychain.",
					`security: unknown command "${hex}"`,
					"add-generic-password: returned -25299",
				].join("\n"),
			},
		});
		const failure = await store
			.set(KEY, SECRET)
			.catch((error: unknown) => error as Error);
		expect(failure).toBeInstanceOf(Refusal);
		const said = (failure as Error).message;
		expect(said).toContain(
			"SecKeychainItemModifyContent: User canceled the operation. / SecKeychainItemCreateFromContent (<default>): The specified item already exists in the keychain.、security の終了コード 45",
		);
		expect(said).not.toContain(SECRET);
		expect(said).not.toContain(hex);
	});

	it("refuses, asking nothing of the Keychain, a value whose command `security` would cut off", async () => {
		const { calls, store } = stub({});
		await store.set(KEY, "k".repeat(2011));
		expect(calls[0]!.stdin!.length).toBeLessThanOrEqual(4095);
		await expect(store.set(KEY, "k".repeat(2012))).rejects.toThrow(
			"上限 2011 バイト",
		);
		expect(calls).toHaveLength(1);
	});

	const NOT_FOUND = {
		code: 44,
		stderr:
			"security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n",
	};

	it("takes errSecItemNotFound, and nothing else, for no item there", async () => {
		const { store } = stub({
			"find-generic-password": NOT_FOUND,
			"delete-generic-password": NOT_FOUND,
		});
		expect(await store.get(KEY)).toBeUndefined();
		expect(await store.has(KEY)).toBe(false);
		expect(await store.delete(KEY)).toBe(false);
		expect(await store.legacy.get("github-token")).toBeUndefined();
		expect(await store.legacy.has("github-token")).toBe(false);
		expect(await store.legacy.delete("github-token")).toBe(false);
	});

	it.each([
		[
			"cancelled",
			{ code: 128 },
			"キャンセルされました、security の終了コード 128",
		],
		["refused", { code: 51 }, "許可がありません、security の終了コード 51"],
		["locked, with no screen", { code: 36 }, "ロックされていて"],
		["one with no words", { code: 53 }, "security の終了コード 53"],
		[
			"a search that could not be begun",
			{
				code: 44,
				stderr: `security: SecKeychainSearchCreateFromAttributes: A default keychain could not be found.\n${NOT_FOUND.stderr}`,
			},
			"A default keychain could not be found.",
		],
		[
			"not run",
			{ code: 1, failure: "/usr/bin/security did not end within 120 seconds" },
			"did not end within 120 seconds",
		],
	])(
		"never says that nothing is there for one that is not told: %s",
		async (_, end, why) => {
			const { store } = stub({
				"find-generic-password": end,
				"delete-generic-password": end,
				"dump-keychain": end,
			});
			for (const asked of [
				() => store.get(KEY),
				() => store.has(KEY),
				() => store.delete(KEY),
				() => store.list(),
				() => store.whyAbsent(devhubRef("local", "github-token")),
				() => store.legacy.get("github-token"),
				() => store.legacy.has("github-token"),
				() => store.legacy.delete("github-token"),
				() => store.legacy.list(),
			]) {
				const failure = await asked().catch((error: unknown) => error);
				expect(failure).toBeInstanceOf(Refusal);
				expect((failure as Error).message).toContain(why);
			}
		},
	);
});
