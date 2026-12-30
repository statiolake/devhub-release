import { describe, expect, it } from "vitest";
import { secretRef, type OpRef } from "../../../model/secretRef.js";
import {
	OpRefused,
	OpSource,
	classifyOp,
	opSaid,
	parseItemList,
	spawnOp,
	type OpRunResult,
} from "./op.js";
import { opAnswering } from "../resolver.testKit.js";

const REF = secretRef("op://Private/GitHub/token") as OpRef;
/** A test value: no secret. */
const VALUE = "ghp-test-value-for-op";

async function refusal(run: Promise<unknown>): Promise<string> {
	const failure = await run.then(
		() => undefined,
		(error: unknown) => error as Error,
	);
	expect(failure).toBeInstanceOf(OpRefused);
	return failure!.message;
}

const failed = (stderr: string): OpRunResult => ({
	kind: "failed",
	stderr: `[ERROR] 2026/01/01 12:00:00 ${stderr}\n`,
	code: 1,
});

describe("1Password through op", () => {
	it("reads a value from op read's stdout, the reference alone in its argv", async () => {
		const calls: string[][] = [];
		const op = opAnswering(() => ({ kind: "output", stdout: VALUE }), calls);
		const value = await op.read(REF);
		expect(value.reveal("program")).toBe(VALUE);
		expect(`${value}`).not.toContain(VALUE);
		expect(calls).toEqual([["read", "--no-newline", REF.uri]]);
	});

	it("refuses an empty value, saying what to fix", async () => {
		const op = opAnswering(() => ({ kind: "output", stdout: "" }));
		expect(await refusal(op.read(REF))).toContain("空");
	});

	it("refuses a missing op, naming what to install and the setting of its path", async () => {
		const op = new OpSource({
			program: () =>
				Promise.resolve({
					kind: "unavailable",
					configured: "op",
					lookup: { kind: "path", directories: ["/usr/bin", "/bin"] },
				}),
			run: () => {
				throw new Error("not run without a program");
			},
		});
		const failure = await op.read(REF).then(
			() => undefined,
			(error: unknown) => error,
		);
		if (!(failure instanceof OpRefused)) throw new Error("not refused");
		for (const said of [failure.message, failure.shown]) {
			expect(said).toContain("見つからない");
			expect(said).toContain("brew install 1password-cli");
			expect(said).toContain("[runtimes] op");
			expect(said).toContain("1Password CLI と連携");
		}
		// The settings are the person's to write: an Agent asks them.
		expect(failure.message).toContain("op の絶対パスを書いてもらってください");
		expect(failure.shown).toContain("op の絶対パスを書いてください");
		// The places searched are for who asked, not in the person's sentence.
		expect(failure.message).toContain(
			"(PATH に op が見つかりません。探した場所: /usr/bin、/bin)",
		);
		expect(failure.shown).toContain("(PATH に op が見つかりません)");
		expect(failure.shown).not.toContain("/usr/bin");
	});

	it("refuses an op that cannot be started as a missing one", async () => {
		const op = opAnswering(() => ({ kind: "unstartable", reason: "EACCES" }));
		const said = await refusal(op.read(REF));
		expect(said).toContain("EACCES");
		expect(said).toContain("[runtimes] op");
	});

	it("refuses an op signed out or without the app integration, saying to unlock the app and turn it on", async () => {
		const op = opAnswering(() =>
			failed(
				"You are not currently signed in. Please run `op signin --help` for instructions",
			),
		);
		const said = await refusal(op.read(REF));
		expect(said).toContain("サインインしていない");
		expect(said).toContain("ロックを解除");
		expect(said).toContain("1Password CLI と連携");
		expect(said).toContain("op: You are not currently signed in.");
		expect(said).not.toContain("[ERROR]");
	});

	it("refuses an item not found, saying not to retry until it is fixed", async () => {
		const op = opAnswering(() =>
			failed(
				'could not read secret \'op://Private/GitHub/token\': could not get item Private/GitHub: "GitHub" isn\'t an item in the "Private" vault.',
			),
		);
		const said = await refusal(op.read(REF));
		expect(said).toContain(`1Password に ${REF.uri} が見つからなかった`);
		expect(said).toContain("再試行しても結果は変わりません");
	});

	it("refuses an approval the person did not give in 1Password, saying not to repeat it", async () => {
		const op = opAnswering(() =>
			failed("authorization prompt dismissed, please try again"),
		);
		const said = await refusal(op.read(REF));
		expect(said).toContain("1Password の承認をしなかった");
		expect(said).toContain("繰り返さないでください");
	});

	it("refuses when op cannot choose among several accounts, naming OP_ACCOUNT", async () => {
		const op = opAnswering(() =>
			failed(
				"multiple accounts found. Use the --account flag or set the OP_ACCOUNT environment variable",
			),
		);
		expect(await refusal(op.read(REF))).toContain("OP_ACCOUNT");
	});

	it("refuses an op that did not answer in time", async () => {
		const op = opAnswering(() => ({ kind: "timeout" }));
		expect(await refusal(op.read(REF))).toContain("分以内に答えなかった");
	});

	it("quotes what op said when its words are not known", async () => {
		const op = opAnswering(() => failed("something new went wrong"));
		const said = await refusal(op.read(REF));
		expect(said).toContain("終了コード 1");
		expect(said).toContain("something new went wrong");
	});

	it("lists a vault's Login items without their passwords", async () => {
		const calls: string[][] = [];
		const op = opAnswering(
			() => ({
				kind: "output",
				stdout: JSON.stringify([
					{
						id: "itm1",
						title: "Console",
						additional_information: "alice@example.com",
						urls: [{ primary: true, href: "https://console.example.com/x" }],
						tags: ["admin"],
					},
				]),
			}),
			calls,
		);
		expect(await op.logins("Private")).toEqual([
			{
				id: "itm1",
				title: "Console",
				user: "alice@example.com",
				origins: ["https://console.example.com"],
				hints: ["admin"],
			},
		]);
		expect(calls).toEqual([
			[
				"item",
				"list",
				"--categories",
				"Login",
				"--vault=Private",
				"--format",
				"json",
			],
		]);
	});

	it("reads an item's one-time code with op item get --otp, and says an item without one", async () => {
		const calls: string[][] = [];
		const op = opAnswering(
			() => ({ kind: "output", stdout: "123456\n" }),
			calls,
		);
		expect((await op.otp("Private", "itm1")).reveal("fill")).toBe("123456");
		expect(calls).toEqual([
			["item", "get", "itm1", "--vault=Private", "--otp"],
		]);
		const none = opAnswering(() =>
			failed('item "itm1" does not have a one-time password field'),
		);
		expect(await refusal(none.otp("Private", "itm1"))).toContain(
			"ワンタイムパスワードがない",
		);
	});

	it("runs one op at a time, so 1Password never asks twice at once", async () => {
		let running = 0;
		let most = 0;
		const op = opAnswering(async () => {
			running += 1;
			most = Math.max(most, running);
			await new Promise((resolve) => setTimeout(resolve, 5));
			running -= 1;
			return { kind: "output", stdout: VALUE };
		});
		await Promise.all([op.read(REF), op.read(REF), op.read(REF)]);
		expect(most).toBe(1);
	});

	it("goes on after a refused call", async () => {
		let first = true;
		const op = opAnswering(() => {
			if (first) {
				first = false;
				return failed("something new went wrong");
			}
			return { kind: "output", stdout: VALUE };
		});
		await expect(op.read(REF)).rejects.toThrow(OpRefused);
		expect((await op.read(REF)).reveal("program")).toBe(VALUE);
	});
});

describe("op's words", () => {
	it("are one line without their [ERROR] prefixes", () => {
		expect(
			opSaid(
				"[ERROR] 2026/01/01 12:00:00 first\n[ERROR] 2026/01/01 12:00:01 second\n",
			),
		).toBe("first second");
	});

	it("are classified loosely", () => {
		expect(classifyOp("You are not currently signed in")).toBe("signedOut");
		expect(
			classifyOp(
				"error initializing client: connecting to desktop app: timeout",
			),
		).toBe("signedOut");
		expect(classifyOp('"x" isn\'t a vault in this account')).toBe("notFound");
		expect(classifyOp("authorization prompt dismissed")).toBe("denied");
		expect(classifyOp("multiple accounts found")).toBe("accounts");
		expect(classifyOp("no one-time password", true)).toBe("noOtp");
		expect(classifyOp("no one-time password", false)).toBe("other");
		expect(classifyOp("what")).toBe("other");
	});
});

describe("op as DevHub runs it", () => {
	const sh = (script: string, timeoutMs = 30_000) =>
		spawnOp("/bin/sh", ["-c", script], timeoutMs);

	it("comes back with its stdout, or with why not", async () => {
		expect(await sh("printf value")).toEqual({
			kind: "output",
			stdout: "value",
		});
		expect(await sh("printf half; echo why >&2; exit 3")).toEqual({
			kind: "failed",
			stderr: "why\n",
			code: 3,
		});
		expect(await spawnOp("/nonexistent/op", [], 30_000)).toEqual({
			kind: "unstartable",
			reason: "ENOENT",
		});
	});

	it("has nobody to read a question's answer from", async () => {
		expect(await sh("read -r line || printf closed")).toEqual({
			kind: "output",
			stdout: "closed",
		});
	});

	it("is killed when it takes too long, whatever it does with a signal", async () => {
		const script = "trap '' TERM; exec sleep 5";
		expect(await sh(script, 200)).toEqual({ kind: "timeout" });
	});
});

describe("an item list", () => {
	it("keeps items with a website, as origins; a website without a scheme is https", () => {
		expect(
			parseItemList(
				JSON.stringify([
					{ id: "a", title: "A", urls: [{ href: "example.com/login" }] },
					{ id: "b", title: "B", urls: [] },
					{ id: "c", title: "C" },
					{
						id: "d",
						title: "D",
						urls: [
							{ href: "ftp://example.org" },
							{ href: "http://x.test:8080" },
						],
					},
				]),
			),
		).toEqual([
			{
				id: "a",
				title: "A",
				user: "",
				origins: ["https://example.com"],
				hints: [],
			},
			{
				id: "d",
				title: "D",
				user: "",
				origins: ["http://x.test:8080"],
				hints: [],
			},
		]);
	});

	it("refuses an answer that is not a JSON array", () => {
		expect(() => parseItemList("not json")).toThrow(/JSON/u);
		expect(() => parseItemList("{}")).toThrow(/配列/u);
		expect(parseItemList("")).toEqual([]);
	});
});
