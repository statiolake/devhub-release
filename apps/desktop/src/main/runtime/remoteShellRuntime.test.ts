/** What every machine DevHub shells into is asked: its environment and its scratch directory. */

import { writeNewText } from "./wholeText.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import {
	chmod,
	chown,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	stat,
	symlink,
	utimes,
	writeFile,
} from "node:fs/promises";
import { SshRuntime } from "./ssh.js";
import {
	bin,
	control,
	FAKE_ENVIRONMENT,
	FAKE_TMUX,
	run,
	withFakeSsh,
} from "./sshRuntime.testKit.js";
import { FAKE_SSH_VERSION } from "./fakeSsh.fixture.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { errorWire } from "../../model/failure.js";
import { resolveAgentProfile } from "../shell/agentProfileCommand.js";
import { parseLoginEnvironment } from "./remoteShellRuntime.js";
import { launchScriptText } from "../terminal/launchScripts.js";
import { existsSync } from "node:fs";
import {
	placeSecret,
	profileProcess,
	SWEEP_MINUTES,
	withSecretReader,
} from "../secrets/secretLaunch.js";
import { SecretValue } from "../secrets/secretValue.js";
import { spawnSync } from "node:child_process";

withFakeSsh();

/**
 * The environment a command on the host actually runs in.
 *
 * `ssh host -- cmd` gets a *non-login, non-interactive* shell: `~/.profile`
 * has not run and `PATH` is sshd's default, which has nothing a person added
 * to theirs. Every "it works when I type it, not when DevHub runs it" report
 * about a remote host is that one fact, so the login shell is asked once and
 * every command is given the answer. The far machine here is this one, so the
 * login shell is a five-line script the test writes and can therefore make
 * answer — or refuse — exactly the way a real one on a real host does.
 */
describe("the login environment on the host", () => {
	let shells: string;

	/** A `$SHELL` that answers `-lc` with a fixed listing, or refuses to. */
	async function loginShell(name: string, body: string): Promise<string> {
		const path = join(shells, name);
		await writeFile(path, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
		await chmod(path, 0o700);
		return path;
	}

	function runtimeWithShell(
		shell: string,
		extra: Readonly<Record<string, string>> = {},
	): SshRuntime {
		return new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: control,
			sshPath: join(bin, "ssh"),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: { ...FAKE_ENVIRONMENT, SHELL: shell, ...extra },
			tmux: FAKE_TMUX,
		});
	}

	beforeEach(async () => {
		shells = await mkdtemp("/tmp/devhub-login-shell-");
	});
	afterEach(async () => {
		await rm(shells, { recursive: true, force: true });
	});

	const ANSWERS = [
		`case "$2" in`,
		`  'env -0') printf 'PATH=/opt/devhub/bin:/usr/bin\\0LANG=en_US.UTF-8\\0SSH_TTY=/dev/pts/9\\0TERM=vt100\\0'; exit 0;;`,
		`esac`,
		`exit 1`,
	].join("\n");

	it("puts the login shell's own PATH on every command DevHub runs there", async () => {
		const runtime = runtimeWithShell(await loginShell("answers", ANSWERS));
		const result = await run(runtime, [
			"/bin/sh",
			"-c",
			'printf "%s|%s" "$PATH" "$LANG"',
		]);
		expect(result.stdout.toString("utf8")).toBe(
			"/opt/devhub/bin:/usr/bin|en_US.UTF-8",
		);
	});

	// They describe the login that was read, not the command about to run, and
	// each of them is set correctly by whatever opens the next channel.
	it("leaves behind the variables that belonged to the login, not the host", async () => {
		const runtime = runtimeWithShell(await loginShell("answers", ANSWERS));
		const result = await run(runtime, [
			"/bin/sh",
			"-c",
			'printf %s "${SSH_TTY:-none}"',
		]);
		expect(result.stdout.toString("utf8")).toBe("none");
	});

	it("runs a program in the whole environment its caller names, nothing of the login's under it", async () => {
		const runtime = runtimeWithShell(
			await loginShell(
				"answers",
				ANSWERS.replace("LANG=en_US.UTF-8", "EDITOR=of-the-login"),
			),
		);
		const result = await runtime.exec({
			argv: ["/bin/sh", "-c", 'printf "%s|%s" "$PATH" "${EDITOR:-none}"'],
			env: { PATH: "/only/this" },
			deadline: OperationDeadline.in(10_000),
			cancel: new CancellationToken(),
			limits: {
				stdoutBytes: 4096,
				stderrBytes: 4096,
				overflow: { kind: "truncate" },
			},
		});
		expect(result.stdout.toString("utf8")).toBe("/only/this|none");
	});

	// A reading is pasted into issues, and a login environment is where a
	// person's tokens are — but "which variables is DevHub putting on every
	// command" is the question a wrong PATH raises, and names answer it.
	it("says which variables it carries and never what is in them", async () => {
		const runtime = runtimeWithShell(await loginShell("answers", ANSWERS));
		await run(runtime, ["/bin/sh", "-c", ":"]);
		const reading = runtime.reading();
		expect(reading.loginEnvironmentNames).toEqual(["LANG", "PATH"]);
		expect(JSON.stringify(reading)).not.toContain("/opt/devhub/bin");
	});

	// A `$SHELL` whose `env` has no `-0` is a real host — busybox on an
	// appliance — and the answer has to come from somewhere else rather than
	// from nowhere.
	it("falls back to /bin/sh when the person's own shell cannot answer", async () => {
		const refuses = await loginShell(
			"refuses",
			`printf '%s\\n' "$*" >> "$DEVHUB_LOGIN_LOG"\nexit 1`,
		);
		const log = join(shells, "asked");
		const runtime = runtimeWithShell(refuses, { DEVHUB_LOGIN_LOG: log });
		const result = await run(runtime, ["/bin/sh", "-c", 'printf %s "$PATH"']);
		// It was asked first, and what came back is /bin/sh's answer.
		expect(await readFile(log, "utf8")).toContain("-lc env -0");
		expect(result.stdout.toString("utf8").length).toBeGreaterThan(0);
	});

	// Not a swallow and not a guess: a machine whose login environment DevHub
	// could not read is a machine it cannot say where the programs are on.
	it("refuses the machine by name when no shell will say what its PATH is", async () => {
		const runtime = runtimeWithShell(await loginShell("answers", ANSWERS), {
			DEVHUB_FAKE_NO_ENV: "yes",
		});
		await expect(run(runtime, ["/bin/sh", "-c", ":"])).rejects.toThrow(
			/build-box\.example\.com.*login environment|login environment.*build-box\.example\.com/su,
		);
		const refused = await run(runtime, ["/bin/sh", "-c", ":"]).then(
			() => undefined,
			(failure: unknown) => failure,
		);
		expect(errorWire(refused)).toMatchObject({
			code: "machine_unavailable",
			detail: expect.stringContaining("build-box.example.com") as string,
		});
	});

	it("resolves a configured program under that PATH, to an absolute path", async () => {
		const widget = join(shells, "widget");
		await writeFile(widget, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
		await chmod(widget, 0o700);
		const runtime = runtimeWithShell(
			await loginShell(
				"found",
				`case "$2" in 'env -0') printf 'PATH=%s\\0' ${JSON.stringify(shells)}; exit 0;; esac\nexit 1`,
			),
		);
		expect(await runtime.resolveProgram("widget", "")).toEqual({
			kind: "absolute_path",
			value: widget,
		});
	});

	// An Agent profile goes through the same lookup: the host's login PATH
	// decides, and the launch PATH handed in from this Mac names nothing there.
	it("resolves an Agent profile's command under the host's PATH, not this Mac's", async () => {
		const agent = join(shells, "host-agent");
		await writeFile(agent, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
		await chmod(agent, 0o700);
		const runtime = runtimeWithShell(
			await loginShell(
				"agent",
				`case "$2" in 'env -0') printf 'PATH=%s\\0' ${JSON.stringify(shells)}; exit 0;; esac\nexit 1`,
			),
		);
		expect(
			await resolveAgentProfile(
				runtime,
				{ command: "host-agent", args: ["--profile"] },
				["--extra"],
				"/nonexistent/mac-only/bin",
			),
		).toEqual({
			kind: "resolved",
			profile: { command: agent, args: ["--profile", "--extra"] },
		});
	});

	// The directories are the *host's*, in the host's own order, which is the
	// fact a person is missing when the answer on their Mac looked fine.
	it("names the host's own search path when the program is not there", async () => {
		const runtime = runtimeWithShell(await loginShell("answers", ANSWERS));
		expect(await runtime.resolveProgram("widget", "")).toEqual({
			kind: "unavailable",
			configured: "widget",
			machine: { host: "build-box.example.com" },
			lookup: { kind: "path", directories: ["/opt/devhub/bin", "/usr/bin"] },
		});
	});
});

describe("reading an env listing", () => {
	it("keeps a value with a newline in it whole when env said so with NULs", () => {
		expect(parseLoginEnvironment("A=one\ntwo\0B=three\0", "\0")).toEqual({
			A: "one\ntwo",
			B: "three",
		});
	});

	// The one guess in the file, confined to the one listing that forces it:
	// a newline-separated `env` cannot say whether a line is a new variable or
	// the rest of the last one's value, and the rest of a value is the only
	// thing it can be.
	it("puts a stray line back on the value it fell off", () => {
		expect(parseLoginEnvironment("A=one\ntwo\nB=three\n", "\n")).toEqual({
			A: "one\ntwo",
			B: "three",
		});
	});

	it("drops the variables that described the login rather than the machine", () => {
		expect(
			parseLoginEnvironment("PATH=/bin\0SSH_CONNECTION=a b\0SHLVL=2\0", "\0"),
		).toEqual({ PATH: "/bin" });
	});
});

/**
 * `~/.devhub/tmp` on a host: where a launch script — an Agent's whole argv —
 * is written. The fake ssh runs here, so the host is a scratch `$HOME`.
 */
describe("the scratch directory on a host", () => {
	let remoteHome: string;
	const runtimes: SshRuntime[] = [];

	beforeEach(async () => {
		remoteHome = await mkdtemp("/tmp/devhub-remote-home-");
	});
	afterEach(async () => {
		for (const runtime of runtimes.splice(0)) await runtime.dispose();
		await rm(remoteHome, { recursive: true, force: true });
	});

	function runtimeHere(
		environment: Readonly<Record<string, string>> = {},
	): SshRuntime {
		const runtime = new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: control,
			sshPath: join(bin, "ssh"),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: {
				...FAKE_ENVIRONMENT,
				HOME: remoteHome,
				...environment,
			},
			tmux: FAKE_TMUX,
		});
		runtimes.push(runtime);
		return runtime;
	}

	it("is made 0700, and a launch script written there runs once and is gone", async () => {
		const runtime = runtimeHere();
		const directory = await runtime.scratchDirectory();
		expect(directory).toBe(join(remoteHome, ".devhub", "tmp"));
		expect((await stat(directory)).mode & 0o777).toBe(0o700);
		const script = join(directory, "devhub-launch-test-1-aaaaaaaaaaaa");
		const out = join(remoteHome, "out");
		expect(
			await writeNewText(
				runtime,
				script,
				launchScriptText({
					file: "/bin/sh",
					args: ["-c", `printf '%s' "$1" > '${out}'`, "x", "指示 'q'"],
					env: {},
				}),
				0o600,
			),
		).toBe(true);
		expect((await stat(script)).mode & 0o777).toBe(0o600);
		expect(await writeNewText(runtime, script, "taken", 0o600)).toBe(false);
		const answer = await run(runtime, ["/bin/sh", script]);
		expect(answer.code).toBe(0);
		expect(await readFile(out, "utf8")).toBe("指示 'q'");
		expect(existsSync(script)).toBe(false);
	});

	it("refuses one that is there and looser than 0700, and leaves it so", async () => {
		const directory = join(remoteHome, ".devhub", "tmp");
		await mkdir(directory, { recursive: true });
		await chmod(directory, 0o755);
		await expect(runtimeHere().scratchDirectory()).rejects.toThrow(
			/ほかの人が読み書きできないフォルダ \(mode 0700\).*drwxr-xr-x.*chmod 700 .* で権限を直してください/u,
		);
		expect((await stat(directory)).mode & 0o777).toBe(0o755);
	});

	it("takes one whose parent gave it setgid, which lets no one else in", async () => {
		const directory = join(remoteHome, ".devhub", "tmp");
		await mkdir(directory, { recursive: true });
		// One's own group, as a setgid parent's would be: on a Mac a folder
		// takes its parent's group (wheel, in /tmp), and a chmod by someone
		// not in it drops the setgid bit without a word.
		await chown(directory, process.getuid!(), process.getgid!());
		await chmod(directory, 0o2700);
		expect((await stat(directory)).mode & 0o7777).toBe(0o2700);
		await expect(runtimeHere().scratchDirectory()).resolves.toBe(directory);
		await chmod(directory, 0o2750);
		await expect(runtimeHere().scratchDirectory()).rejects.toThrow(
			/chmod 700 .* で権限を直してください/u,
		);
	});

	describe("a secret put there for a launch", () => {
		const VALUE = "sk-test-DEVHUB-placed-secret";
		const FILE = "slot-1.OPENAI_API_KEY";

		it("is written from stdin into ~/.devhub/secrets, 0600 in a 0700 directory, and read and deleted by the reader", async () => {
			const log = join(remoteHome, "ssh-argv.log");
			const runtime = runtimeHere({ DEVHUB_FAKE_SSH_LOG: log });
			const placed = await placeSecret(runtime, FILE, new SecretValue(VALUE));
			const path = join(remoteHome, ".devhub", "secrets", FILE);
			expect(placed).toBe(path);
			expect(await readFile(path, "utf8")).toBe(VALUE);
			expect((await stat(path)).mode & 0o777).toBe(0o600);
			expect((await stat(join(path, ".."))).mode & 0o777).toBe(0o700);
			expect(await readFile(log, "utf8")).not.toContain(VALUE);
			// Written again over the last copy: the next start's.
			await placeSecret(runtime, FILE, new SecretValue(`${VALUE}-2`));
			expect(await readFile(path, "utf8")).toBe(`${VALUE}-2`);
			const [file, ...args] = withSecretReader(
				["/bin/sh", "-c", 'printf %s "$OPENAI_API_KEY"'],
				{ OPENAI_API_KEY: placed },
			);
			const read = spawnSync(file!, args, { encoding: "utf8" });
			expect(read.stdout).toBe(`${VALUE}-2`);
			expect(existsSync(path)).toBe(false);
		});

		it("sweeps a delivery file no start read once it is old", async () => {
			const directory = join(remoteHome, ".devhub", "secrets");
			await mkdir(directory, { recursive: true, mode: 0o700 });
			await chmod(directory, 0o700);
			const stale = join(directory, "openai-key");
			await writeFile(stale, VALUE, { mode: 0o600 });
			const old = new Date(Date.now() - (SWEEP_MINUTES + 5) * 60_000);
			await utimes(stale, old, old);
			await placeSecret(runtimeHere(), FILE, new SecretValue(VALUE));
			expect(existsSync(stale)).toBe(false);
			expect(existsSync(join(directory, FILE))).toBe(true);
		});

		it("is not written through a symlink in its place, and the launch is refused by where and why", async () => {
			const elsewhere = join(remoteHome, "elsewhere");
			await mkdir(join(remoteHome, ".devhub", "secrets"), {
				recursive: true,
				mode: 0o700,
			});
			await symlink(elsewhere, join(remoteHome, ".devhub", "secrets", FILE));
			await expect(
				placeSecret(runtimeHere(), FILE, new SecretValue(VALUE)),
			).rejects.toThrow(
				/^DevHub はシークレットを渡すファイル slot-1\.OPENAI_API_KEY を build-box\.example\.com の ~\/\.devhub\/secrets に置けませんでした: .*はシンボリックリンクです/u,
			);
			expect(existsSync(elsewhere)).toBe(false);
		});

		it("is not written into a directory others can read, which is left as it is", async () => {
			const directory = join(remoteHome, ".devhub", "secrets");
			await mkdir(directory, { recursive: true });
			await chmod(directory, 0o755);
			await expect(
				placeSecret(runtimeHere(), FILE, new SecretValue(VALUE)),
			).rejects.toThrow(/chmod 700 .* で権限を直してください/u);
			expect((await stat(directory)).mode & 0o777).toBe(0o755);
			expect(existsSync(join(directory, FILE))).toBe(false);
		});

		it("is what a profile's program on that machine is told, resolved from its reference", async () => {
			const asked: string[] = [];
			const started = await profileProcess(
				{
					id: "codex",
					displayName: "Codex",
					env: new Map([["OPENAI_BASE_URL", "https://example.test"]]),
					args: [],
					secretEnv: new Map([["OPENAI_API_KEY", "devhub://local/openai-key"]]),
				},
				() => runtimeHere(),
				"slot-1",
				{
					resolve: (ref) => {
						asked.push(ref.uri);
						return Promise.resolve(new SecretValue(VALUE));
					},
				},
			);
			expect(asked).toEqual(["devhub://local/openai-key"]);
			expect(started).toEqual({
				env: { OPENAI_BASE_URL: "https://example.test" },
				secrets: {
					OPENAI_API_KEY: join(remoteHome, ".devhub", "secrets", FILE),
				},
			});
		});
	});

	it("refuses a symlink in its place", async () => {
		const elsewhere = join(remoteHome, "elsewhere");
		await mkdir(elsewhere, { mode: 0o700 });
		await chmod(elsewhere, 0o700);
		await mkdir(join(remoteHome, ".devhub"));
		await symlink(elsewhere, join(remoteHome, ".devhub", "tmp"));
		await expect(runtimeHere().scratchDirectory()).rejects.toThrow(
			/フォルダの場所にあるのはリンクかファイルです: l.*ほかへ移せば/u,
		);
	});
});
