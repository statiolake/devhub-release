import {
	chmodSync,
	existsSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { identify, isRunning } from "../ownedProcess.testKit.js";
import {
	adoptLoginEnvironment,
	launchEnvironment,
	loginEnvironmentSaid,
	resolveLoginEnvironment,
} from "./loginEnvironment.js";
import { resolveRuntimes } from "./runtimes.js";
import {
	executableMissing,
	runtimeUnavailable,
} from "../../model/runtimeMissing.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { bothRead } from "../../model/refusal.js";

/**
 * The environment a Finder-launched macOS app inherits from launchd, and the
 * whole of the production defect: nothing a developer installed is on it.
 */
const LAUNCHD_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/**
 * A stand-in login shell.
 *
 * The real one is the user's, which is neither reproducible nor safe to run in
 * a test. What matters is only that DevHub honours the contract it asks for:
 * run this shell as a login shell with one command, and read the JSON it
 * prints. A script that does exactly that is a truthful shell for this purpose.
 */
function fakeShell(body: string): string {
	const directory = makeTempDir("devhub-loginenv-");
	const path = join(directory, "fakeshell");
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
	return path;
}

/** Prints the environment the way the real printer command would. */
const PRINTS_ENVIRONMENT = `
last=""
for arg in "$@"; do last="$arg"; done
mark=$(printf '%s' "$last" | sed -e 's/.*"\\(.*\\)" + JSON.*/\\1/')
printf '%s{"PATH":"/opt/tools/bin:/usr/bin","EXTRA":"yes"}%s\\n' "$mark" "$mark"
`;

describe("resolveLoginEnvironment", () => {
	it("imports the login shell's environment when the option is on", async () => {
		const shell = fakeShell(PRINTS_ENVIRONMENT);
		const login = await resolveLoginEnvironment({
			enabled: true,
			platform: "darwin",
			processEnvironment: { PATH: LAUNCHD_PATH, SHELL: shell },
		});
		expect(login).toEqual({
			kind: "imported",
			shell,
			variables: { PATH: "/opt/tools/bin:/usr/bin", EXTRA: "yes" },
		});
	});

	it("asks the shell from an environment with none of DevHub's own in it", async () => {
		// The login shell is a *child of DevHub*. Asked from DevHub's own
		// environment it inherits `VSCODE_DEV`, reacts to it — the reported
		// `.zshrc` runs the real VS Code CLI on exactly this — and prints it
		// straight back, which would undo the strip on the way through.
		const shell = fakeShell(`
last=""
for arg in "$@"; do last="$arg"; done
mark=$(printf '%s' "$last" | sed -e 's/.*"\\(.*\\)" + JSON.*/\\1/')
printf '%s{"SAW_VSCODE_DEV":"'"\${VSCODE_DEV:-no}"'","SAW_NODE_ENV":"'"\${NODE_ENV:-no}"'","PATH":"/opt/tools/bin"}%s\\n' "$mark" "$mark"
`);
		const login = await resolveLoginEnvironment({
			enabled: true,
			platform: "darwin",
			processEnvironment: {
				PATH: LAUNCHD_PATH,
				SHELL: shell,
				VSCODE_DEV: "1",
				NODE_ENV: "development",
			},
		});
		expect(login.kind).toBe("imported");
		if (login.kind !== "imported") return;
		expect(login.variables["SAW_VSCODE_DEV"]).toBe("no");
		expect(login.variables["SAW_NODE_ENV"]).toBe("no");
	});

	it("asks through DevHub's own program wherever it is, an apostrophe in its folder too", async () => {
		const execPath = join(makeTempDir("devhub's-"), "node");
		symlinkSync(process.execPath, execPath);
		const login = await resolveLoginEnvironment({
			enabled: true,
			platform: "darwin",
			processEnvironment: {
				PATH: LAUNCHD_PATH,
				SHELL: fakeShell('for arg in "$@"; do last="$arg"; done\neval "$last"'),
				EXTRA: "yes",
			},
			execPath,
		});
		expect(login).toMatchObject({
			kind: "imported",
			variables: { EXTRA: "yes" },
		});
	});

	it("does not go out to a shell at all when the option is off", async () => {
		const login = await resolveLoginEnvironment({
			enabled: false,
			platform: "darwin",
			// A shell that would fail loudly if it were ever run.
			processEnvironment: { SHELL: "/nonexistent/shell" },
		});
		expect(login).toEqual({ kind: "disabled" });
	});

	it("reports a shell that exits with a failure, rather than pretending", async () => {
		const shell = fakeShell("exit 3");
		const login = await resolveLoginEnvironment({
			enabled: true,
			platform: "darwin",
			processEnvironment: { PATH: LAUNCHD_PATH, SHELL: shell },
		});
		expect(login.kind).toBe("failed");
		expect(loginEnvironmentSaid(login).message).toContain(
			"ended with exit code 3",
		);
		expect(loginEnvironmentSaid(login).message).toContain(shell);
	});

	it("reports a shell that prints nothing recognisable", async () => {
		const shell = fakeShell("echo hello");
		const login = await resolveLoginEnvironment({
			enabled: true,
			platform: "darwin",
			processEnvironment: { PATH: LAUNCHD_PATH, SHELL: shell },
		});
		expect(login.kind).toBe("failed");
		expect(loginEnvironmentSaid(login).message).toContain(
			"printed no environment",
		);
	});

	it("gives up on a shell that never answers, and says so", async () => {
		const shell = fakeShell("sleep 30");
		const login = await resolveLoginEnvironment({
			enabled: true,
			platform: "darwin",
			timeoutMs: 200,
			processEnvironment: { PATH: LAUNCHD_PATH, SHELL: shell },
		});
		expect(login.kind).toBe("failed");
		expect(loginEnvironmentSaid(login).message).toContain("did not answer");
	});

	// An interactive shell ignores SIGTERM, and what its profile is running is
	// not the shell: both are ended.
	it.each([
		["DevHub is quit", "was quit before it answered"],
		["its time is over", "did not answer"],
	])(
		"ends the shell and what its profile runs when %s",
		async (what, reason) => {
			const pids = join(makeTempDir("devhub-loginenv-pids-"), "pids");
			const shell = fakeShell(
				`trap '' TERM\nsleep 30 &\necho "$$ $!" > '${pids}'\nwait`,
			);
			const quit = new AbortController();
			const asked = resolveLoginEnvironment({
				enabled: true,
				platform: "darwin",
				timeoutMs: what === "DevHub is quit" ? 60_000 : 1_000,
				processEnvironment: { PATH: LAUNCHD_PATH, SHELL: shell },
				quit: quit.signal,
			});
			await vi.waitFor(() => {
				expect(existsSync(pids) && readFileSync(pids, "utf8")).toMatch(
					/^\d+ \d+\n$/u,
				);
			});
			const started = readFileSync(pids, "utf8")
				.trim()
				.split(" ")
				.map((pid) => identify(Number(pid)));
			expect(started.filter(isRunning)).toHaveLength(2);
			if (what === "DevHub is quit") quit.abort();
			const login = await asked;
			expect(login.kind).toBe("failed");
			expect(loginEnvironmentSaid(login).message).toContain(reason);
			await vi.waitFor(() => {
				expect(started.filter(isRunning)).toEqual([]);
			});
		},
	);

	it("reports a SHELL that names nothing runnable", async () => {
		const login = await resolveLoginEnvironment({
			enabled: true,
			platform: "darwin",
			processEnvironment: { PATH: LAUNCHD_PATH, SHELL: "/nonexistent/shell" },
		});
		expect(login.kind).toBe("failed");
		expect(loginEnvironmentSaid(login).message).toContain(
			"could not be started",
		);
	});
});

/**
 * The environment a `dev.sh` run really has, plus what Electron and Chromium
 * add to it. Every one of these is a true statement about DevHub's own process
 * and a false one about the shell the user is about to type into — a `.zshrc`
 * that believes `VSCODE_DEV` goes looking for the real VS Code CLI.
 */
const POISONED_PARENT = {
	PATH: LAUNCHD_PATH,
	HOME: "/home/testuser",
	SHELL: "/bin/zsh",
	LANG: "en_US.UTF-8",
	VSCODE_DEV: "1",
	VSCODE_CLI: "1",
	VSCODE_NLS_CONFIG: "{}",
	VSCODE_IPC_HOOK: "/run/vscode.sock",
	NODE_ENV: "development",
	ELECTRON_RUN_AS_NODE: "1",
	ELECTRON_ENABLE_LOGGING: "1",
	ELECTRON_ENABLE_STACK_DUMPING: "1",
	CHROME_DESKTOP: "code-oss.desktop",
	DEVHUB_CONTROL_SOCKET: "/run/devhub/control.sock",
} as const;

describe("adoptLoginEnvironment", () => {
	it("puts the login shell's values on the environment every child descends from", async () => {
		const shell = fakeShell(PRINTS_ENVIRONMENT);
		const login = await resolveLoginEnvironment({
			enabled: true,
			platform: "darwin",
			processEnvironment: { PATH: LAUNCHD_PATH, SHELL: shell },
		});
		// The stand-in for `process.env`: the extension host, the pty host and
		// the `git` an extension runs are children of it and of nothing DevHub
		// hands out, so this is the only place an import reaches them.
		const environment: Record<string, string | undefined> = {
			PATH: LAUNCHD_PATH,
			XDG_CONFIG_HOME: "/config",
		};
		adoptLoginEnvironment(environment, login);
		expect(environment["PATH"]).toBe("/opt/tools/bin:/usr/bin");
		expect(environment["EXTRA"]).toBe("yes");
		// A variable only the launch context has survives: the shell never
		// mentioned it, so there is nothing to override it with.
		expect(environment["XDG_CONFIG_HOME"]).toBe("/config");
	});

	it("leaves the process alone when there was nothing to import", () => {
		const environment: Record<string, string | undefined> = {
			PATH: LAUNCHD_PATH,
		};
		adoptLoginEnvironment(environment, { kind: "disabled" });
		adoptLoginEnvironment(environment, {
			kind: "failed",
			shell: "/bin/zsh",
			reason: {
				message: "it ended with exit code 3.",
				shown: "終了コード 3 で終了した。",
			},
		});
		expect(environment).toEqual({ PATH: LAUNCHD_PATH });
	});

	it("never writes over what describes DevHub's own process", () => {
		// A profile that exports one of these is describing some other VS Code.
		// Letting it win here would move the user-data directory or flip a
		// source build into production halfway through startup.
		const environment: Record<string, string | undefined> = {
			...POISONED_PARENT,
		};
		adoptLoginEnvironment(environment, {
			kind: "imported",
			shell: "/bin/zsh",
			variables: {
				PATH: "/opt/tools/bin",
				NODE_ENV: "production",
				VSCODE_PORTABLE: "/opt/vscode",
				VSCODE_IPC_HOOK: "/somewhere/else.sock",
			},
		});
		expect(environment["PATH"]).toBe("/opt/tools/bin");
		expect(environment["NODE_ENV"]).toBe("development");
		expect(environment["VSCODE_IPC_HOOK"]).toBe("/run/vscode.sock");
		expect(environment["VSCODE_PORTABLE"]).toBeUndefined();
	});
});

describe("launchEnvironment", () => {
	it("hands a child none of DevHub's own runtime variables", () => {
		const environment = launchEnvironment(POISONED_PARENT);
		// The families, not a list of the names that broke something once.
		for (const name of Object.keys(environment)) {
			expect(name).not.toMatch(/^(?:VSCODE_|ELECTRON_|CHROME_|DEVHUB_)/u);
		}
		expect(environment["NODE_ENV"]).toBeUndefined();
		// What is left is the user's session, untouched.
		expect(environment).toEqual({
			PATH: LAUNCHD_PATH,
			HOME: "/home/testuser",
			SHELL: "/bin/zsh",
			LANG: "en_US.UTF-8",
		});
	});

	it("reads the import from the process, so a terminal and the editor agree", async () => {
		// One import, one answer. The terminal's environment is derived from
		// the same `process.env` the extension host inherits, and the strip is
		// the only difference between them.
		const shell = fakeShell(PRINTS_ENVIRONMENT);
		const login = await resolveLoginEnvironment({
			enabled: true,
			platform: "darwin",
			processEnvironment: { PATH: LAUNCHD_PATH, SHELL: shell },
		});
		const environment: Record<string, string | undefined> = {
			...POISONED_PARENT,
		};
		adoptLoginEnvironment(environment, login);
		const child = launchEnvironment(environment);
		expect(child["PATH"]).toBe("/opt/tools/bin:/usr/bin");
		expect(child["EXTRA"]).toBe("yes");
		expect(child["HOME"]).toBe("/home/testuser");
		expect(child["VSCODE_DEV"]).toBeUndefined();
		expect(child["NODE_ENV"]).toBeUndefined();
	});

	it("strips the same variables whether or not the import ran", () => {
		// The packaged app sets fewer of these than `dev.sh` does, and a
		// packaged run has the import on. Neither is a separate case.
		expect(Object.keys(launchEnvironment(POISONED_PARENT)).sort()).toEqual([
			"HOME",
			"LANG",
			"PATH",
			"SHELL",
		]);
	});
});

/**
 * The program the cases below configure: a name launchd's PATH does not
 * reach, which no system directory has.
 */
const ABSENT_TOOL = "devhub-absent-tool";

describe("runtime resolution in the imported environment", () => {
	const runtimes = {
		git: ABSENT_TOOL,
		op: "op",
		tmux_socket_name: "devhub",
		tmux_args: [],
	};

	it("names the executable and the directories it looked in", async () => {
		const resolved = await resolveRuntimes(runtimes, "", LAUNCHD_PATH);
		expect(resolved.git.kind).toBe("unavailable");
		if (resolved.git.kind !== "unavailable") return;
		expect(runtimeUnavailable(resolved.git).message).toBe(
			`DevHub could not find '${ABSENT_TOOL}' on PATH (looked in: /usr/bin, /bin, /usr/sbin, /sbin).`,
		);
	});

	it("gives the sentence and the places apart, for a surface that folds the places", async () => {
		const resolved = await resolveRuntimes(runtimes, "", LAUNCHD_PATH);
		if (resolved.git.kind !== "unavailable") throw new Error("found");
		const missing = runtimeUnavailable(resolved.git);
		expect(missing.shown).toBe(`PATH に ${ABSENT_TOOL} が見つかりません。`);
		expect(missing.searched).toEqual([
			"/usr/bin",
			"/bin",
			"/usr/sbin",
			"/sbin",
		]);
		// A configured path searched nowhere: nothing to fold.
		const pathed = await resolveRuntimes(
			{ ...runtimes, git: "/opt/nothing/bin/git" },
			"",
			LAUNCHD_PATH,
		);
		if (pathed.git.kind !== "unavailable") throw new Error("found");
		expect(runtimeUnavailable(pathed.git).searched).toBeUndefined();
	});

	it("names the path a configured path pointed at", async () => {
		const resolved = await resolveRuntimes(
			{ ...runtimes, git: "/opt/nothing/bin/git" },
			"",
			LAUNCHD_PATH,
		);
		expect(resolved.git.kind).toBe("unavailable");
		if (resolved.git.kind !== "unavailable") return;
		expect(runtimeUnavailable(resolved.git).message).toBe(
			"DevHub could not find /opt/nothing/bin/git.",
		);
	});

	it("says so when there is no PATH to search at all", async () => {
		const resolved = await resolveRuntimes(runtimes, "", "");
		expect(resolved.git.kind).toBe("unavailable");
		if (resolved.git.kind !== "unavailable") return;
		expect(runtimeUnavailable(resolved.git).message).toBe(
			`DevHub could not find '${ABSENT_TOOL}' on PATH (PATH is empty).`,
		);
	});

	it("finds an executable the login shell's PATH reaches and launchd's does not", async () => {
		const directory = makeTempDir("devhub-loginenv-bin-");
		const tool = join(directory, ABSENT_TOOL);
		writeFileSync(tool, "#!/bin/sh\nexit 0\n");
		chmodSync(tool, 0o755);

		expect((await resolveRuntimes(runtimes, "", LAUNCHD_PATH)).git.kind).toBe(
			"unavailable",
		);
		const imported = await resolveRuntimes(
			runtimes,
			"",
			`${directory}:${LAUNCHD_PATH}`,
		);
		expect(imported.git).toEqual({ kind: "absolute_path", value: tool });
	});
});

describe("why an executable could not be found", () => {
	const runtimes = {
		git: ABSENT_TOOL,
		op: "op",
		tmux_socket_name: "devhub",
		tmux_args: [],
	};

	/**
	 * The failure the user actually reported: an Agent that is "unavailable"
	 * on a day the shell profile was slow. The tool is installed; the PATH
	 * that was searched is the one launchd hands a Finder launch, because the
	 * login shell did not answer in time. Saying only that the tool was not
	 * found sends the person hunting for a tool that is already there.
	 */
	it("names the failed import as the reason the PATH was short", async () => {
		const resolved = await resolveRuntimes(runtimes, "", LAUNCHD_PATH);
		expect(resolved.git.kind).toBe("unavailable");
		if (resolved.git.kind !== "unavailable") return;
		const login = {
			kind: "failed",
			shell: "/bin/zsh",
			reason: {
				message: "it did not answer within 10 seconds.",
				shown: "10 秒以内に応答しなかった。",
			},
		} as const;
		const { message, shown } = executableMissing(
			resolved.git,
			loginEnvironmentSaid(login),
		);
		// Both facts, in one sentence: what was not found, and why not.
		expect(message).toContain(`could not find '${ABSENT_TOOL}' on PATH`);
		expect(message).toContain("/bin/zsh");
		expect(message).toContain("did not answer within 10 s");
		// And to the person, in Japanese.
		expect(shown).toContain(`PATH に ${ABSENT_TOOL} が見つかりません。`);
		expect(shown).toContain("10 秒以内に応答しなかった。");
	});

	// A lookup on another machine names that machine, and this Mac's login
	// import is not a reason for anything there.
	it("names the machine a search ran on, and leaves this Mac's import out of it", () => {
		expect(
			runtimeUnavailable({
				kind: "unavailable",
				configured: "/workspaces/ws/fake-agent.sh",
				lookup: { kind: "explicit", path: "/workspaces/ws/fake-agent.sh" },
				machine: { container: "ws", host: "build-box.example.com" },
			}).message,
		).toBe(
			"DevHub could not find /workspaces/ws/fake-agent.sh in the container ws on build-box.example.com.",
		);
		const onHost = {
			kind: "unavailable",
			configured: "claude",
			lookup: { kind: "path", directories: ["/usr/bin", "/bin"] },
			machine: { host: "build-box.example.com" },
		} as const;
		expect(runtimeUnavailable(onHost).message).toBe(
			"DevHub could not find 'claude' on PATH on build-box.example.com (looked in: /usr/bin, /bin).",
		);
		expect(
			executableMissing(
				onHost,
				bothRead("DevHub could not read the login environment from /bin/zsh."),
			),
		).toEqual(runtimeUnavailable(onHost));
	});

	it("names a configured path once, and what it expanded to when that differs", () => {
		expect(
			runtimeUnavailable({
				kind: "unavailable",
				configured: "~/bin/agent",
				lookup: { kind: "explicit", path: "/home/testuser/bin/agent" },
			}).message,
		).toBe("DevHub could not find '~/bin/agent' (/home/testuser/bin/agent).");
	});

	it("says only what it knows when the import is not the reason", async () => {
		const resolved = await resolveRuntimes(runtimes, "", LAUNCHD_PATH);
		if (resolved.git.kind !== "unavailable") return;
		expect(executableMissing(resolved.git, undefined)).toEqual(
			runtimeUnavailable(resolved.git),
		);
	});
});
