/**
 * Where the cookie key comes from: the Keychain on macOS, the Secret
 * Service or KWallet on Linux, and what is said when none answers.
 */

import { describe, expect, it } from "vitest";
import { CHROMIUM_BROWSERS } from "./chromiumStore.js";
import {
	chromiumKey,
	LINUX_ITERATIONS,
	MAC_ITERATIONS,
} from "./cookieCrypto.js";
import {
	cookieKeys,
	KeyUnavailable,
	type RunTool,
	secretOfLabel,
	type ToolResult,
} from "./cookieKeys.js";

const [chrome, edge] = CHROMIUM_BROWSERS as [
	(typeof CHROMIUM_BROWSERS)[number],
	(typeof CHROMIUM_BROWSERS)[number],
];

function tools(answers: Record<string, Partial<ToolResult>>): {
	run: RunTool;
	calls: string[][];
} {
	const calls: string[][] = [];
	return {
		calls,
		run: async (file, args) => {
			calls.push([file, ...args]);
			const answer = answers[file] ?? { missing: true };
			return {
				missing: answer.missing ?? false,
				code: answer.code ?? (answer.missing === true ? null : 0),
				stdout: answer.stdout ?? Buffer.alloc(0),
			};
		},
	};
}

describe("on macOS", () => {
	it("reads the browser's Safe Storage password from the Keychain, on standard output", async () => {
		const { run, calls } = tools({
			"/usr/bin/security": { stdout: Buffer.from("pass\n") },
		});
		const { keys } = await cookieKeys(edge, "darwin", run);
		expect(calls).toEqual([
			[
				"/usr/bin/security",
				"find-generic-password",
				"-w",
				"-a",
				"Microsoft Edge",
				"-s",
				"Microsoft Edge Safe Storage",
			],
		]);
		expect(keys.v10).toEqual([chromiumKey("pass", MAC_ITERATIONS)]);
		expect(keys.v11).toEqual([]);
	});

	it("says a refusal or a missing item, in the person's words", async () => {
		await expect(
			cookieKeys(
				chrome,
				"darwin",
				tools({ "/usr/bin/security": { code: 51 } }).run,
			),
		).rejects.toThrow(KeyUnavailable);
		await expect(
			cookieKeys(
				chrome,
				"darwin",
				tools({ "/usr/bin/security": { code: 44 } }).run,
			),
		).rejects.toThrow(/キーチェーンに「Chrome Safe Storage」がありません/u);
	});
});

describe("on Linux", () => {
	it("finds the item by its label in the Secret Service", async () => {
		const { run } = tools({
			"secret-tool": {
				stdout: Buffer.from(
					[
						"[/org/freedesktop/secrets/collection/login/1]",
						"label = Chrome Safe Storage",
						"secret = other",
						"[/org/freedesktop/secrets/collection/login/2]",
						"label = Chromium Safe Storage",
						"secret = edge-pass",
						"attribute.application = chromium",
					].join("\n"),
				),
			},
		});
		const { keys, keyringProblem } = await cookieKeys(edge, "linux", run);
		expect(keyringProblem).toBeUndefined();
		expect(keys.v11[0]).toEqual(chromiumKey("edge-pass", LINUX_ITERATIONS));
		expect(keys.v10[0]).toEqual(chromiumKey("peanuts", LINUX_ITERATIONS));
	});

	it("falls back to KWallet's network wallet", async () => {
		const { run, calls } = tools({
			"secret-tool": { missing: true },
			"dbus-send": { stdout: Buffer.from("   mywallet\n") },
			"kwallet-query": { stdout: Buffer.from("kw-pass\n") },
		});
		const { keys } = await cookieKeys(chrome, "linux", run);
		expect(keys.v11[0]).toEqual(chromiumKey("kw-pass", LINUX_ITERATIONS));
		expect(calls.at(-1)).toEqual([
			"kwallet-query",
			"--read-password",
			"Chrome Safe Storage",
			"--folder",
			"Chrome Keys",
			"mywallet",
		]);
	});

	it("says which keyring gave nothing, and keeps peanuts for v10", async () => {
		const { keys, keyringProblem } = await cookieKeys(
			chrome,
			"linux",
			tools({}).run,
		);
		expect(keyringProblem).toBe(
			"secret-tool がインストールされていません。kwallet-query がインストールされていません。",
		);
		expect(keys.v10[0]).toEqual(chromiumKey("peanuts", LINUX_ITERATIONS));
		expect(keys.v11).toEqual([chromiumKey("", LINUX_ITERATIONS)]);
	});
});

describe("secret-tool's output", () => {
	it("gives the secret of the labelled item only", () => {
		const output = Buffer.from(
			"[/a]\nsecret = x\nlabel = Other\n[/b]\nlabel = Chrome Safe Storage\nsecret = y = z\n",
		);
		expect(secretOfLabel(output, "Chrome Safe Storage")?.toString()).toBe(
			"y = z",
		);
		expect(secretOfLabel(output, "Missing")).toBeUndefined();
	});
});
