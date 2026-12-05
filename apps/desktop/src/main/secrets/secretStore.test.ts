/**
 * DevHub's secret store: 0600 files where there is no Keychain (Linux), and
 * the macOS Keychain through `security` (a stub here), the value never in an
 * argv and never in what a listing says.
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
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

describe("the file store", () => {
	it("keeps each secret in a 0600 file in a 0700 directory, and reads it back", async () => {
		const where = directory();
		const store = new FileSecretStore(where);
		await store.set("anthropic-api-key", SECRET);
		expect(statSync(where).mode & 0o777).toBe(0o700);
		expect(statSync(join(where, "anthropic-api-key")).mode & 0o777).toBe(0o600);
		expect(await store.get("anthropic-api-key")).toBe(SECRET);
		expect(store.locate("anthropic-api-key")).toEqual({
			kind: "file",
			path: join(where, "anthropic-api-key"),
		});
	});

	it("keeps one of the most a secret may be, and refuses one byte more", async () => {
		const where = directory();
		const store = new FileSecretStore(where);
		await store.set("big", "k".repeat(SECRET_FILE_BYTES));
		expect(await store.get("big")).toBe("k".repeat(SECRET_FILE_BYTES));
		await expect(
			store.set("bigger", "k".repeat(SECRET_FILE_BYTES + 1)),
		).rejects.toThrow(`over the ${String(SECRET_FILE_BYTES)}`);
		expect(await store.list()).toEqual(["big"]);
	});

	it("lists names only, replaces in place, and deletes", async () => {
		const store = new FileSecretStore(directory());
		await store.set("b-key", "one");
		await store.set("a-key", "two");
		await store.set("a-key", "three");
		expect(await store.list()).toEqual(["a-key", "b-key"]);
		expect(await store.get("a-key")).toBe("three");
		expect(await store.delete("a-key")).toBe(true);
		expect(await store.delete("a-key")).toBe(false);
		expect(await store.get("a-key")).toBeUndefined();
		expect(await store.list()).toEqual(["b-key"]);
	});

	it("refuses a file others can read", async () => {
		const where = directory();
		const store = new FileSecretStore(where);
		await store.set("anthropic-api-key", SECRET);
		chmodSync(join(where, "anthropic-api-key"), 0o644);
		await expect(store.get("anthropic-api-key")).rejects.toThrow(/0600/u);
	});

	it("refuses a name that could be a path", async () => {
		const store = new FileSecretStore(directory());
		await expect(store.set("../x", SECRET)).rejects.toThrow(
			/not a secret name/u,
		);
		expect(() => store.locate("A B")).toThrow(/not a secret name/u);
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
		expect(result.failure).toMatch(
			/^\/bin\/sh stopped reading its input \(.+\)$/u,
		);
		expect(result.failure).not.toContain("abab");
		expect(result.failure).not.toContain("add-generic-password");
	});

	it("says, by name, a program that could not run", async () => {
		const result = await runProgram("/nonexistent/security", ["-i"], "x\n");
		expect(result.code).toBe(1);
		expect(result.failure).toMatch(/^\/nonexistent\/security could not run/u);
	});

	it("puts the reason in the Keychain's refusal, the value never", async () => {
		const store = new KeychainSecretStore(() =>
			Promise.resolve({
				code: 1,
				stdout: "",
				failure: "/usr/bin/security stopped reading its input (write EPIPE)",
			}),
		);
		const refusal = store.set("anthropic-api-key", SECRET);
		await expect(refusal).rejects.toThrow(
			"the Keychain refused to keep anthropic-api-key: /usr/bin/security stopped reading its input (write EPIPE)",
		);
		await refusal.catch((error: Error) => {
			expect(error.message).not.toContain(SECRET);
			expect(error.message).not.toContain(Buffer.from(SECRET).toString("hex"));
		});
	});
});

describe("the Keychain store", () => {
	function stub(answers: Record<string, { code: number; stdout: string }>) {
		const calls: { args: readonly string[]; stdin?: string }[] = [];
		const run: SecurityRunner = (args, stdin) => {
			calls.push(stdin === undefined ? { args } : { args, stdin });
			return Promise.resolve(answers[args[0]!] ?? { code: 0, stdout: "" });
		};
		return { calls, store: new KeychainSecretStore(run) };
	}

	it("writes through security -i, the value hex-encoded on stdin and in no argv", async () => {
		const { calls, store } = stub({});
		await store.set("anthropic-api-key", SECRET);
		expect(calls).toHaveLength(1);
		expect(calls[0]!.args).toEqual(["-i"]);
		expect(calls[0]!.args.join(" ")).not.toContain(SECRET);
		expect(calls[0]!.stdin).not.toContain(SECRET);
		expect(calls[0]!.stdin).toBe(
			`add-generic-password -U -s devhub.anthropic-api-key -a devhub -X ${Buffer.from(SECRET).toString("hex")}\n`,
		);
	});

	it("refuses, asking nothing of the Keychain, a secret over the most a file may hold", async () => {
		const { calls, store } = stub({});
		await expect(
			store.set("bigger", "k".repeat(SECRET_FILE_BYTES + 1)),
		).rejects.toThrow(`over the ${String(SECRET_FILE_BYTES)}`);
		expect(calls).toEqual([]);
	});

	it("reads, deletes and lists the devhub.* items", async () => {
		const { calls, store } = stub({
			"find-generic-password": { code: 0, stdout: `${SECRET}\n` },
			"dump-keychain": {
				code: 0,
				stdout: [
					'    "svce"<blob>="devhub.anthropic-api-key"',
					'    "svce"<blob>="someone-else"',
					'    "svce"<blob>="devhub.anthropic-admin-key"',
				].join("\n"),
			},
		});
		expect(await store.get("anthropic-api-key")).toBe(SECRET);
		expect(await store.list()).toEqual([
			"anthropic-admin-key",
			"anthropic-api-key",
		]);
		expect(await store.delete("anthropic-api-key")).toBe(true);
		expect(calls.map((call) => call.args)).toEqual([
			[
				"find-generic-password",
				"-s",
				"devhub.anthropic-api-key",
				"-a",
				"devhub",
				"-w",
			],
			["dump-keychain"],
			[
				"delete-generic-password",
				"-s",
				"devhub.anthropic-api-key",
				"-a",
				"devhub",
			],
		]);
	});

	it("says a refused write, without the value", async () => {
		const { store } = stub({ "-i": { code: 1, stdout: "" } });
		const failure = await store
			.set("anthropic-api-key", SECRET)
			.catch((error: unknown) => error as Error);
		expect(failure).toBeInstanceOf(Error);
		expect((failure as Error).message).not.toContain(SECRET);
	});
});
