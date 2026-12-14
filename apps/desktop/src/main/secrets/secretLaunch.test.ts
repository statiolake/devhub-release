/**
 * A profile's secrets on their way to a program: the reader's rule and the
 * check before a start are one rule, and a profile becomes its program's
 * environment in one place (`profileProcess`).
 */

import { spawn, spawnSync, type execFile } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ownGroup, signalGroup } from "../ownedProcess.testKit.js";
import { ORCHESTRATOR_LAUNCH_ID } from "../../model/domain.js";
import { shellQuote } from "../runtime/quote.js";
import type { SecretLocation } from "./secretStore.js";
import {
	placeSecret,
	profileProcess,
	secretUnreadable,
	withSecretReader,
	type ProcessProfile,
} from "./secretLaunch.js";

const VALUE = "sk-test-DEVHUB-launch-secret";

let scratch: string;
beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "devhub-secret-launch-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

/** What the reader in front of a program gives it as `$K`, and what it said. */
function readByReader(location: SecretLocation): {
	readonly code: number | null;
	readonly value: string;
	readonly said: string;
} {
	const [file, ...args] = withSecretReader(
		["/bin/sh", "-c", 'printf %s "$K"'],
		{ K: location },
	);
	const run = spawnSync(file!, args, { encoding: "utf8" });
	return { code: run.status, value: run.stdout, said: run.stderr };
}

describe("the reader and the check before a start", () => {
	const cases: readonly (readonly [string, (path: string) => void, boolean])[] =
		[
			[
				"a 0600 file",
				(path) => writeFileSync(path, VALUE, { mode: 0o600 }),
				true,
			],
			[
				"a 0400 file",
				(path) => {
					writeFileSync(path, VALUE, { mode: 0o600 });
					chmodSync(path, 0o400);
				},
				true,
			],
			[
				"a file others can read",
				(path) => {
					writeFileSync(path, VALUE, { mode: 0o600 });
					chmodSync(path, 0o644);
				},
				false,
			],
			[
				"a 0700 file",
				(path) => {
					writeFileSync(path, VALUE, { mode: 0o600 });
					chmodSync(path, 0o700);
				},
				false,
			],
			[
				"a symlink to a 0600 file",
				(path) => {
					writeFileSync(`${path}.real`, VALUE, { mode: 0o600 });
					symlinkSync(`${path}.real`, path);
				},
				false,
			],
			["a directory", (path) => mkdirSync(path, { mode: 0o700 }), false],
			[
				"an empty file",
				(path) => writeFileSync(path, "\n", { mode: 0o600 }),
				false,
			],
			["nothing", () => undefined, false],
		];

	it.each(cases)("agree on %s", async (_, make, taken) => {
		const path = join(scratch, "key");
		make(path);
		const location: SecretLocation = { kind: "file", path };
		const why = await secretUnreadable(location);
		expect(why === undefined).toBe(taken);
		const read = readByReader(location);
		if (taken) {
			expect(read).toEqual({ code: 0, value: VALUE, said: "" });
		} else {
			expect(read.code).not.toBe(0);
			expect(read.value).toBe("");
			expect(read.said).toContain(
				`DevHub could not read K from the file ${path}`,
			);
		}
		expect(read.said).not.toContain(VALUE);
	});

	it("put the value in no argv: the reader's lines name where, not what", () => {
		const path = join(scratch, "key");
		writeFileSync(path, VALUE, { mode: 0o600 });
		const argv = withSecretReader(["prog", "--flag"], {
			K: { kind: "file", path },
		});
		expect(argv.join("\0")).not.toContain(VALUE);
		expect(argv.slice(-2)).toEqual(["prog", "--flag"]);
		expect(withSecretReader(["prog"], {})).toEqual(["prog"]);
	});

	it("ask the Keychain for the value itself, and let it go", async () => {
		const security = vi.fn(
			(
				_file: string,
				args: readonly string[],
				_options: unknown,
				done: (error: Error | null, stdout: string) => void,
			) => {
				done(null, args.includes("-w") ? `${VALUE}\n` : "");
			},
		);
		const keychain: SecretLocation = {
			kind: "keychain",
			service: "devhub.openai-key",
		};
		expect(
			await secretUnreadable(keychain, security as unknown as typeof execFile),
		).toBeUndefined();
		expect(security.mock.calls[0]?.[1]).toEqual([
			"find-generic-password",
			"-s",
			"devhub.openai-key",
			"-w",
		]);
		const empty = vi.fn(
			(
				_file: string,
				_args: readonly string[],
				_options: unknown,
				done: (error: Error | null, stdout: string) => void,
			) => {
				done(null, "\n");
			},
		);
		expect(
			await secretUnreadable(keychain, empty as unknown as typeof execFile),
		).toBe("it is empty");
	});
});

describe("a profile as its program's environment", () => {
	const profile = (over: Partial<ProcessProfile> = {}): ProcessProfile => ({
		id: "codex",
		displayName: "Codex",
		env: new Map([["OPENAI_BASE_URL", "https://example.test"]]),
		args: [],
		secrets: new Map(),
		...over,
	});
	const store = (path: (name: string) => string) => ({
		label: "file",
		locate: (name: string): SecretLocation => ({
			kind: "file",
			path: path(name),
		}),
		get: () => Promise.resolve(VALUE),
	});
	const nowhere = () => {
		throw new Error("a profile without secrets asks nothing of the machine");
	};

	it("is its env, and asks nothing of the machine, without secrets", async () => {
		expect(await profileProcess(profile(), nowhere, undefined)).toEqual({
			env: { OPENAI_BASE_URL: "https://example.test" },
			secrets: {},
		});
	});

	it("takes an empty value under a key's name: it takes an inherited key away", async () => {
		expect(
			await profileProcess(
				profile({ env: new Map([["OPENAI_API_KEY", ""]]) }),
				nowhere,
				undefined,
			),
		).toEqual({ env: { OPENAI_API_KEY: "" }, secrets: {} });
	});

	it.each([
		[{ env: new Map([["OPENAI_API_KEY", "sk-x"]]) }, "env OPENAI_API_KEY"],
		[{ env: new Map([["DB_PASSWORD", "x"]]) }, "env DB_PASSWORD"],
		[{ args: ["--api-key=sk-x"] }, "the argument --api-key"],
		[{ args: ["--token", "x"] }, "the argument --token"],
	] as const)(
		"refuses a key given as plain text (%o), by what gives it",
		async (over, named) => {
			await expect(
				profileProcess(profile(over), nowhere, undefined),
			).rejects.toThrow(
				new RegExp(
					`^The profile Codex gives a key as plain text \\(${named}\\), so DevHub will not start it\\. .*devhub --tell secrets set`,
					"u",
				),
			);
		},
	);

	it("refuses the orchestrator's sessions for a key in [orchestrator] env, in its own words", async () => {
		await expect(
			profileProcess(
				profile({
					id: ORCHESTRATOR_LAUNCH_ID,
					displayName: "Orchestrator",
					env: new Map([["GH_TOKEN", "ghp-x"]]),
				}),
				nowhere,
				undefined,
			),
		).rejects.toThrow(
			/^\[orchestrator\] env gives a key as plain text \(env GH_TOKEN\), so DevHub will not start the orchestrator's sessions\./u,
		);
	});

	it("says where each secret is on this Mac, read by the reader's rule first", async () => {
		const path = join(scratch, "openai-key");
		writeFileSync(path, VALUE, { mode: 0o600 });
		const started = await profileProcess(
			profile({ secrets: new Map([["OPENAI_API_KEY", "openai-key"]]) }),
			() => ({ id: "local", where: "", exec: nowhere }),
			store((name) => join(scratch, name)),
		);
		expect(started.secrets).toEqual({
			OPENAI_API_KEY: { kind: "file", path },
		});
		expect(JSON.stringify(started)).not.toContain(VALUE);
	});

	it("refuses one the reader would not take, by the variable, the place and the fix", async () => {
		const path = join(scratch, "openai-key");
		writeFileSync(path, VALUE, { mode: 0o600 });
		chmodSync(path, 0o644);
		await expect(
			profileProcess(
				profile({ secrets: new Map([["OPENAI_API_KEY", "openai-key"]]) }),
				() => ({ id: "local", where: "", exec: nowhere }),
				store((name) => join(scratch, name)),
			),
		).rejects.toThrow(
			`OPENAI_API_KEY could not be read from the file ${path} (${path} can be read or written by others (mode 0644); DevHub reads a secret only from a 0600 file), so DevHub did not start Codex (put it there with: pbpaste | devhub --tell secrets set openai-key)`,
		);
	});

	it("refuses secrets where there is no store", async () => {
		await expect(
			profileProcess(
				profile({ secrets: new Map([["OPENAI_API_KEY", "openai-key"]]) }),
				nowhere,
				undefined,
			),
		).rejects.toThrow("no secret store");
	});
});

/** A machine whose login's home is `home`: each request run here by `/bin/sh`. */
/**
 * A host whose `exec` runs here, in `home`. `cut` sends only that many bytes
 * of stdin, as a connection cut while sending would; `hangUp` sends some,
 * waits for the copy's temporary file, and hangs up on the script's whole
 * process group, its stdin broken with it, as a dropped connection does.
 * `bin`: a folder ahead of `PATH`, its programs in place of the host's.
 */
function hostAt(
	home: string,
	how: {
		readonly cut?: number;
		readonly hangUp?: boolean;
		/** What is sent in place of what DevHub sends. */
		readonly instead?: Buffer;
		readonly bin?: string;
	} = {},
) {
	return {
		where: " on test-host",
		exec: (request: {
			readonly argv: readonly string[];
			readonly stdin?: Buffer | string;
		}) => {
			const [file, ...args] = request.argv;
			return new Promise<{
				code: number | null;
				signal: string | null;
				stdout: Buffer;
				stderr: Buffer;
			}>((resolve) => {
				const child = spawn(file!, args, {
					env: {
						PATH:
							how.bin === undefined
								? process.env.PATH
								: `${how.bin}:${process.env.PATH ?? ""}`,
						HOME: home,
					},
					// Where a backquote in a name, were it run, would leave `ran`.
					cwd: scratch,
					// A group of its own, as a connection's is: a hang-up
					// reaches the whole of it, and nothing of the test's.
					detached: how.hangUp === true || how.bin !== undefined,
				});
				const out: Buffer[] = [];
				const err: Buffer[] = [];
				child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
				child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
				child.on("close", (code, signal) =>
					resolve({
						code,
						signal,
						stdout: Buffer.concat(out),
						stderr: Buffer.concat(err),
					}),
				);
				// The script may stop reading before it has all of stdin (it
				// refused, or exited): the pipe's EPIPE is said in its stderr,
				// as a connection reports it, never thrown past the test.
				child.stdin.on("error", (error) =>
					err.push(Buffer.from(`[test host] stdin: ${error.message}\n`)),
				);
				const stdin = how.instead ?? Buffer.from(request.stdin ?? "");
				if (how.hangUp === true) {
					// The length's line and one byte of the value.
					child.stdin.write(stdin.subarray(0, stdin.indexOf(10) + 2));
					const secrets = join(home, ".devhub", "secrets");
					const waiting = setInterval(() => {
						const names = existsSync(secrets) ? readdirSync(secrets) : [];
						if (!names.some((name) => name.startsWith(".devhub-secret.")))
							return;
						clearInterval(waiting);
						if (!signalGroup(ownGroup(child), "SIGHUP"))
							throw new Error("the script's group was gone before its hang-up");
						child.stdin.destroy();
					}, 10);
					return;
				}
				child.stdin.end(
					how.cut === undefined ? stdin : stdin.subarray(0, how.cut),
				);
			});
		},
	} as unknown as Parameters<typeof placeSecret>[0];
}

describe("a secret's copy on another machine", () => {
	it("is written whole by launches at once, the last one staying, and nothing else left", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		const values = ["a", "b", "c", "d", "e", "f"].map(
			(letter) => `sk-${letter.repeat(4096)}`,
		);
		const placed = await Promise.all(
			values.map((value) => placeSecret(hostAt(home), "openai-key", value)),
		);
		const path = join(home, ".devhub", "secrets", "openai-key");
		expect(new Set(placed.map((each) => JSON.stringify(each)))).toEqual(
			new Set([JSON.stringify({ kind: "file", path })]),
		);
		expect(values).toContain(readFileSync(path, "utf8"));
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(readdirSync(join(home, ".devhub", "secrets"))).toEqual([
			"openai-key",
		]);
	});

	it("is refused, and nothing kept, when less of it arrives than was sent", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		const length = `${String(Buffer.byteLength(VALUE))}\n`;
		await expect(
			placeSecret(
				hostAt(home, { cut: length.length + 5 }),
				"openai-key",
				VALUE,
			),
		).rejects.toThrow(
			`DevHub sent ${String(Buffer.byteLength(VALUE))} bytes of the secret and 5 arrived, so it kept none`,
		);
		expect(readdirSync(join(home, ".devhub", "secrets"))).toEqual([]);
	});

	it("is refused, and nothing kept, when not even its length arrives", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		await expect(
			placeSecret(hostAt(home, { cut: 1 }), "openai-key", VALUE),
		).rejects.toThrow("DevHub sent no length ahead of the secret");
		expect(readdirSync(join(home, ".devhub", "secrets"))).toEqual([]);
	});

	it("is refused, and never said, when what comes ahead of it is not a length", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		const pem =
			"-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----\n";
		const failure = await placeSecret(
			hostAt(home, { instead: Buffer.from(pem) }),
			"openai-key",
			VALUE,
		).then(
			() => undefined,
			(error: unknown) => error as Error,
		);
		expect(failure?.message).toContain(
			"DevHub sent no length it can read ahead of the secret, so it kept none",
		);
		expect(failure?.message).not.toContain("BEGIN");
		expect(failure?.message).not.toContain("MIIE");
		expect(readdirSync(join(home, ".devhub", "secrets"))).toEqual([]);
	});

	it("is refused where a directory has the secret's name", async () => {
		const home = join(scratch, "home");
		mkdirSync(join(home, ".devhub", "secrets", "openai-key"), {
			recursive: true,
		});
		chmodSync(join(home, ".devhub"), 0o700);
		chmodSync(join(home, ".devhub", "secrets"), 0o700);
		await expect(
			placeSecret(hostAt(home), "openai-key", VALUE),
		).rejects.toThrow(
			`${join(home, ".devhub", "secrets", "openai-key")} is a directory`,
		);
		expect(readdirSync(join(home, ".devhub", "secrets"))).toEqual([
			"openai-key",
		]);
	});

	it("leaves nothing behind when the connection hangs up while it is sent", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		await expect(
			placeSecret(hostAt(home, { hangUp: true }), "openai-key", VALUE),
		).rejects.toThrow("DevHub could not put the secret openai-key");
		expect(readdirSync(join(home, ".devhub", "secrets"))).toEqual([]);
	});

	it("leaves nothing behind at any moment of a hang-up: the clean-up knows the copy's name before the file exists", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		const bin = join(scratch, "bin");
		mkdirSync(bin);
		// The hang-up (to the whole group, as a dropped connection's) comes
		// the moment the copy's file exists: made by a helper (`mktemp`, as
		// the script once did, ended before it said the name), or, made,
		// while the value is read into it.
		writeFileSync(
			join(bin, "mktemp"),
			'#!/bin/sh\n: > "$HOME/.devhub/secrets/.devhub-secret.made"\nls -a "$HOME/.devhub/secrets" > "$HOME/seen"\nkill -HUP 0\necho "$HOME/.devhub/secrets/.devhub-secret.made"\n',
			{ mode: 0o755 },
		);
		writeFileSync(
			join(bin, "cat"),
			'#!/bin/sh\nls -a "$HOME/.devhub/secrets" > "$HOME/seen"\nkill -HUP 0\nexit 0\n',
			{ mode: 0o755 },
		);
		const failure = await placeSecret(
			hostAt(home, { bin }),
			"openai-key",
			VALUE,
		).then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(String(failure)).toContain(
			"DevHub could not put the secret openai-key",
		);
		expect(readFileSync(join(home, "seen"), "utf8")).toMatch(
			/\.devhub-secret\./u,
		);
		expect(readdirSync(join(home, ".devhub", "secrets"))).toEqual([]);
	});

	it("is put under a home whose name has a space, a quote, a $ and a backquote in it, and nothing in the name is run", async () => {
		const marker = join(scratch, "ran");
		const home = join(scratch, "odd home it's $HOME `touch ran`");
		mkdirSync(home);
		const placed = await placeSecret(hostAt(home), "openai-key", VALUE);
		const path = join(home, ".devhub", "secrets", "openai-key");
		expect(placed).toEqual({ kind: "file", path });
		expect(readFileSync(path, "utf8")).toBe(VALUE);
		// A directory others can read is said by its whole name.
		chmodSync(join(home, ".devhub", "secrets"), 0o755);
		await expect(
			placeSecret(hostAt(home), "openai-key", VALUE),
		).rejects.toThrow(
			`chmod 700 ${shellQuote(join(home, ".devhub", "secrets"))}`,
		);
		expect(existsSync(marker)).toBe(false);
	});
});
