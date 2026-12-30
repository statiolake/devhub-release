import { anExecResult } from "../runtime/runtime.testKit.js";
import { anAgentProfileId } from "../../model/ids.testKit.js";
import { spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { ownGroup, signalGroup } from "../ownedProcess.testKit.js";
import { ORCHESTRATOR_LAUNCH_ID } from "../../model/agentProfile.js";
import { SecretRefused } from "./resolver.js";
import { SWEEP_MINUTES } from "../../model/profileSecrets.js";
import { AGENT_PROFILES } from "../../model/configTables/agentProfiles.js";
import { LIVE_DIRECTORY } from "../runtime/machineHome.js";
import { SecretValue } from "./secretValue.js";
import { shellQuote } from "../../model/shellQuote.js";
import { SECRETS_PAGE, type SecretRef } from "../../model/secretRef.js";
import {
	placeSecret,
	profileProcess,
	withSecretReader,
	type ProcessProfile,
} from "./secretLaunch.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const VALUE = "sk-test-DEVHUB-launch-secret";
const secret = (text = VALUE) => new SecretValue(text);

let scratch: string;
beforeEach(() => {
	scratch = makeTempDir("secret-launch-");
});
/** What the reader in front of a program gives it as `$<name>`, and what it said. */
function readByReader(path: string, name = "K") {
	const [file, ...args] = withSecretReader(
		["/bin/sh", "-c", `printf %s "$${name}"`],
		{ [name]: path },
	);
	const run = spawnSync(file!, args, { encoding: "utf8" });
	return { code: run.status, value: run.stdout, said: run.stderr };
}

describe("the reader in front of a program", () => {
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
				"a symlink to a 0600 file",
				(path) => {
					writeFileSync(`${path}.real`, VALUE, { mode: 0o600 });
					symlinkSync(`${path}.real`, path);
				},
				false,
			],
			[
				"an empty file",
				(path) => writeFileSync(path, "", { mode: 0o600 }),
				false,
			],
			["nothing", () => undefined, false],
		];

	it.each(cases)(
		"takes %s or refuses it, and deletes it either way",
		(_, make, taken) => {
			const path = join(scratch, "slot.K");
			make(path);
			const read = readByReader(path);
			if (taken) {
				expect(read).toEqual({ code: 0, value: VALUE, said: "" });
			} else {
				expect(read.code).not.toBe(0);
				expect(read.value).toBe("");
				expect(read.said).toContain(
					`DevHub が K を渡すファイル ${path} を読めなかったため`,
				);
				expect(read.said).toContain("コマンドを始めませんでした");
			}
			expect(read.said).not.toContain(VALUE);
			expect(existsSync(path)).toBe(false);
		},
	);

	it("puts the value in no argv: the reader's lines name where, not what", () => {
		const path = join(scratch, "slot.K");
		writeFileSync(path, VALUE, { mode: 0o600 });
		const argv = withSecretReader(["prog", "--flag"], { K: path });
		expect(argv.join("\0")).not.toContain(VALUE);
		expect(argv.slice(-2)).toEqual(["prog", "--flag"]);
		expect(withSecretReader(["prog"], {})).toEqual(["prog"]);
	});

	it("takes away what the program must not find in the environment it inherits", () => {
		const path = join(scratch, "slot.K");
		writeFileSync(path, VALUE, { mode: 0o600 });
		const [file, ...args] = withSecretReader(
			["/bin/sh", "-c", 'printf %s "${OTHER-none} ${THIRD-none} $KEPT"'],
			{ K: path },
			["OTHER", "THIRD"],
		);
		const env = { PATH: process.env.PATH, OTHER: "a", THIRD: "b", KEPT: "c" };
		const run = spawnSync(file!, args, { encoding: "utf8", env });
		expect(run.stdout).toBe("none none c");
	});
});

describe("a profile as its program's environment", () => {
	const profile = (over: Partial<ProcessProfile> = {}): ProcessProfile => ({
		id: anAgentProfileId("codex"),
		displayName: "Codex",
		env: new Map([["OPENAI_BASE_URL", "https://example.test"]]),
		args: [],
		secretEnv: new Map(),
		...over,
	});
	const resolver = (answer: (ref: SecretRef) => SecretValue) => ({
		resolve: (ref: SecretRef, why: string) => {
			try {
				return Promise.resolve(answer(ref));
			} catch (failure: unknown) {
				return Promise.reject(
					new SecretRefused(`${why}: ${(failure as Error).message}`),
				);
			}
		},
	});
	const nowhere = () => {
		throw new Error("a profile without secrets asks nothing of the machine");
	};

	it("is its env, and asks nothing of the machine, without secrets", async () => {
		expect(await profileProcess(profile(), nowhere, "slot", undefined)).toEqual(
			{
				env: { OPENAI_BASE_URL: "https://example.test" },
				secrets: {},
			},
		);
	});

	it("takes an empty value under a key's name: it takes an inherited key away", async () => {
		expect(
			await profileProcess(
				profile({ env: new Map([["OPENAI_API_KEY", ""]]) }),
				nowhere,
				"slot",
				undefined,
			),
		).toEqual({ env: { OPENAI_API_KEY: "" }, secrets: {} });
	});

	it.each([
		[{ env: new Map([["OPENAI_API_KEY", "sk-x"]]) }, "env OPENAI_API_KEY"],
		[{ env: new Map([["DB_PASSWORD", "x"]]) }, "env DB_PASSWORD"],
		[{ args: ["--api-key=sk-x"] }, "引数 --api-key"],
		[{ args: ["--token", "x"] }, "引数 --token"],
	] as const)(
		"refuses a key given as plain text (%o), by what gives it, saying to use secret_env",
		async (over, named) => {
			const failure = await profileProcess(
				profile(over),
				nowhere,
				"slot",
				undefined,
			).then(
				() => undefined,
				(error: unknown) => error as Error,
			);
			expect(failure?.message).toContain(named);
			expect(failure?.message).toContain("secret_env");
			expect(failure?.message).toContain(
				`キーは${SECRETS_PAGE}で devhub://local/<名前> として登録し`,
			);
		},
	);

	it("refuses the orchestrator's sessions for a key in [orchestrator] env, in its own words", async () => {
		const failure = await profileProcess(
			profile({
				id: ORCHESTRATOR_LAUNCH_ID,
				displayName: "Orchestrator",
				env: new Map([["GH_TOKEN", "ghp-x"]]),
			}),
			nowhere,
			"slot",
			undefined,
		).then(
			() => undefined,
			(error: unknown) => error as Error,
		);
		expect(failure?.message).toContain("[orchestrator]");
		expect(failure?.message).toContain("env GH_TOKEN");
	});

	it("resolves each reference and places it under the slot, saying only where", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		const asked: string[] = [];
		const started = await profileProcess(
			profile({
				secretEnv: new Map([["OPENAI_API_KEY", "devhub://work/openai-key"]]),
			}),
			() => hostAt(home),
			"agent-1",
			resolver((ref) => {
				asked.push(ref.uri);
				return secret();
			}),
		);
		const path = join(home, ".devhub", "secrets", "agent-1.OPENAI_API_KEY");
		expect(asked).toEqual(["devhub://work/openai-key"]);
		expect(started.secrets).toEqual({ OPENAI_API_KEY: path });
		expect(readFileSync(path, "utf8")).toBe(VALUE);
		expect(JSON.stringify(started)).not.toContain(VALUE);
	});

	it("refuses one the resolver cannot resolve, naming the profile, the variable and why", async () => {
		// The machine is asked where it is (the refusal names it), and given
		// nothing.
		const home = join(scratch, "home");
		mkdirSync(home);
		await expect(
			profileProcess(
				profile({
					secretEnv: new Map([
						["OPENAI_API_KEY", "op://Private/OpenAI/credential"],
					]),
				}),
				() => hostAt(home),
				"slot",
				resolver(() => {
					throw new Error("1Password はまだ読めません");
				}),
			),
		).rejects.toThrow(
			/Codex を始めませんでした。Codex の secret_env\.OPENAI_API_KEY: 1Password はまだ読めません/u,
		);
		expect(existsSync(join(home, ".devhub"))).toBe(false);
	});

	it("leaves none of a start's secrets on the machine when one of them cannot be placed", async () => {
		const home = join(scratch, "home");
		// A folder where the second one's file would be.
		mkdirSync(join(home, ".devhub", "secrets", "slot.B_KEY"), {
			recursive: true,
			mode: 0o700,
		});
		chmodSync(join(home, ".devhub", "secrets"), 0o700);
		await expect(
			profileProcess(
				profile({
					secretEnv: new Map([
						["A_KEY", "devhub://work/a-key"],
						["B_KEY", "devhub://work/b-key"],
					]),
				}),
				() => hostAt(home),
				"slot",
				resolver(() => secret()),
			),
		).rejects.toThrow("slot.B_KEY");
		expect(readdirSync(join(home, ".devhub", "secrets"))).toEqual([
			"slot.B_KEY",
		]);
	});

	it("refuses secrets before DevHub can resolve them", async () => {
		await expect(
			profileProcess(
				profile({
					secretEnv: new Map([["OPENAI_API_KEY", "devhub://local/openai-key"]]),
				}),
				nowhere,
				"slot",
				undefined,
			),
		).rejects.toThrow("シークレットを読む仕組みがまだ用意されていない");
	});
});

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
	return fakeOf<Parameters<typeof placeSecret>[0]>("Runtime", {
		names: { host: "test-host" },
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
					resolve(
						anExecResult({
							code,
							signal: signal,
							stdout: Buffer.concat(out),
							stderr: Buffer.concat(err),
						}),
					),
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
	});
}

describe("a secret placed for a launch", () => {
	const FILE = "slot-1.OPENAI_API_KEY";

	it("is written whole by placements at once, the last one staying, and nothing else left", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		const values = ["a", "b", "c", "d", "e", "f"].map(
			(letter) => `sk-${letter.repeat(4096)}`,
		);
		const placed = await Promise.all(
			values.map((value) => placeSecret(hostAt(home), FILE, secret(value))),
		);
		const path = join(home, ".devhub", "secrets", FILE);
		expect(new Set(placed)).toEqual(new Set([path]));
		expect(values).toContain(readFileSync(path, "utf8"));
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(readdirSync(join(home, ".devhub", "secrets"))).toEqual([FILE]);
	});

	it("is read and deleted by the reader of the launch it was placed for", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		const path = await placeSecret(hostAt(home), FILE, secret());
		const read = readByReader(path, "OPENAI_API_KEY");
		expect(read).toEqual({ code: 0, value: VALUE, said: "" });
		expect(readdirSync(join(home, ".devhub", "secrets"))).toEqual([]);
	});

	it("is where `secret_env` says it is", () => {
		expect(AGENT_PROFILES.entry.keys.secret_env.means).toContain(
			`~/${LIVE_DIRECTORY.secrets}（`,
		);
	});

	it(`sweeps a delivery left for more than ${String(SWEEP_MINUTES)} minutes, and keeps a fresh one`, async () => {
		const home = join(scratch, "home");
		const secrets = join(home, ".devhub", "secrets");
		mkdirSync(secrets, { recursive: true, mode: 0o700 });
		chmodSync(join(home, ".devhub"), 0o700);
		const stale = join(secrets, "old-slot.OPENAI_API_KEY");
		const fresh = join(secrets, "new-slot.OPENAI_API_KEY");
		writeFileSync(stale, VALUE, { mode: 0o600 });
		writeFileSync(fresh, VALUE, { mode: 0o600 });
		const long = new Date(Date.now() - (SWEEP_MINUTES + 5) * 60_000);
		utimesSync(stale, long, long);
		await placeSecret(hostAt(home), FILE, secret());
		expect(readdirSync(secrets).sort()).toEqual(
			[FILE, "new-slot.OPENAI_API_KEY"].sort(),
		);
	});

	it("refuses a name that is not a delivery file's", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		for (const bad of ["../x.K", "openai-key", "a/b.K", ".hidden.K"])
			await expect(placeSecret(hostAt(home), bad, secret())).rejects.toThrow(
				"is not a delivery file's name",
			);
	});

	it("is refused, and nothing kept, when less of it arrives than was sent", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		const length = `${String(Buffer.byteLength(VALUE))}\n`;
		await expect(
			placeSecret(hostAt(home, { cut: length.length + 5 }), FILE, secret()),
		).rejects.toThrow(
			`DevHub が送ったシークレットは ${String(Buffer.byteLength(VALUE))} バイトで、届いたのは 5 バイトだったため、何も保存しませんでした`,
		);
		expect(readdirSync(join(home, ".devhub", "secrets"))).toEqual([]);
	});

	it("is refused, and nothing kept, when not even its length arrives", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		await expect(
			placeSecret(hostAt(home, { cut: 1 }), FILE, secret()),
		).rejects.toThrow("DevHub がシークレットの前に長さを送らなかった");
		expect(readdirSync(join(home, ".devhub", "secrets"))).toEqual([]);
	});

	it("is refused, and never said, when what comes ahead of it is not a length", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		const pem =
			"-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----\n";
		const failure = await placeSecret(
			hostAt(home, { instead: Buffer.from(pem) }),
			FILE,
			secret(),
		).then(
			() => undefined,
			(error: unknown) => error as Error,
		);
		expect(failure?.message).toContain(
			"DevHub がシークレットの前に送った長さを読めなかったため、何も保存しませんでした",
		);
		expect(failure?.message).not.toContain("BEGIN");
		expect(failure?.message).not.toContain("MIIE");
		expect(readdirSync(join(home, ".devhub", "secrets"))).toEqual([]);
	});

	it("is refused where a directory has the file's name", async () => {
		const home = join(scratch, "home");
		mkdirSync(join(home, ".devhub", "secrets", FILE), { recursive: true });
		chmodSync(join(home, ".devhub"), 0o700);
		chmodSync(join(home, ".devhub", "secrets"), 0o700);
		await expect(placeSecret(hostAt(home), FILE, secret())).rejects.toThrow(
			`${join(home, ".devhub", "secrets", FILE)} はフォルダです`,
		);
	});

	it("is refused where a symlink has the file's name", async () => {
		const home = join(scratch, "home");
		const secrets = join(home, ".devhub", "secrets");
		mkdirSync(secrets, { recursive: true, mode: 0o700 });
		const elsewhere = join(scratch, "elsewhere");
		writeFileSync(elsewhere, "");
		symlinkSync(elsewhere, join(secrets, FILE));
		await expect(placeSecret(hostAt(home), FILE, secret())).rejects.toThrow(
			"シンボリックリンクです",
		);
		expect(readdirSync(secrets)).toEqual([FILE]);
	});

	it("is written into nothing that already has its copy's name", async () => {
		const home = join(scratch, "home");
		const secrets = join(home, ".devhub", "secrets");
		mkdirSync(secrets, { recursive: true, mode: 0o700 });
		const elsewhere = join(scratch, "elsewhere");
		writeFileSync(elsewhere, "as it was");
		const host = hostAt(home);
		const taken = fakeOf<Parameters<typeof placeSecret>[0]>("Runtime", {
			names: host.names,
			exec: (request: Parameters<typeof host.exec>[0]) => {
				const token = request.argv.at(-1)!;
				symlinkSync(elsewhere, join(secrets, `.devhub-secret.${token}`));
				return host.exec(request);
			},
		});
		await expect(placeSecret(taken, FILE, secret())).rejects.toThrow(FILE);
		expect(readFileSync(elsewhere, "utf8")).toBe("as it was");
	});

	it("leaves nothing behind when the connection hangs up while it is sent", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		await expect(
			placeSecret(hostAt(home, { hangUp: true }), FILE, secret()),
		).rejects.toThrow(`DevHub はシークレットを渡すファイル ${FILE} を`);
		expect(readdirSync(join(home, ".devhub", "secrets"))).toEqual([]);
	});

	it("leaves nothing behind at any moment of a hang-up: the clean-up knows the copy's name before the file exists", async () => {
		const home = join(scratch, "home");
		mkdirSync(home);
		const bin = join(scratch, "bin");
		mkdirSync(bin);
		writeFileSync(
			join(bin, "cat"),
			'#!/bin/sh\nls -a "$HOME/.devhub/secrets" > "$HOME/seen"\nkill -HUP 0\nexit 0\n',
			{ mode: 0o755 },
		);
		const failure = await placeSecret(
			hostAt(home, { bin }),
			FILE,
			secret(),
		).then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(String(failure)).toContain(
			`DevHub はシークレットを渡すファイル ${FILE} を`,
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
		const placed = await placeSecret(hostAt(home), FILE, secret());
		const path = join(home, ".devhub", "secrets", FILE);
		expect(placed).toBe(path);
		expect(readFileSync(path, "utf8")).toBe(VALUE);
		// A directory others can read is said by its whole name.
		chmodSync(join(home, ".devhub", "secrets"), 0o755);
		await expect(placeSecret(hostAt(home), FILE, secret())).rejects.toThrow(
			`chmod 700 ${shellQuote(join(home, ".devhub", "secrets"))}`,
		);
		expect(existsSync(marker)).toBe(false);
	});
});
