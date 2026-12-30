/**
 * The user's login-shell environment, resolved once at startup.
 *
 * A DevHub launched from Finder, the Dock or `open` is a child of `launchd`,
 * which hands it a PATH of `/usr/bin:/bin:/usr/sbin:/sbin` and nothing else.
 * Everything a developer actually installed (Homebrew's `/opt/homebrew/bin`, a
 * version manager's shims, `~/.local/bin`) lives only in the environment their
 * login shell builds. A run started from a terminal inherits it, which is why
 * the gap is invisible in development and total in a packaged build.
 *
 * So DevHub asks the login shell, the way VS Code does
 * (`vscode/src/vs/platform/shell/node/shellEnv.ts`): spawn it as a login shell
 * running one command, which prints `process.env` as JSON between a random
 * marker. Electron's own binary is the printer (`ELECTRON_RUN_AS_NODE=1`), so
 * there is no dependency on a `node` being installed, which is the very thing
 * in doubt.
 *
 * Two deliberate differences from upstream:
 * - VS Code skips the import when it was launched from its CLI. DevHub does
 *   not: one rule that does not change with how the app was started is the only
 *   way a developer run reproduces what a packaged run does.
 * - A failure is a *value* (`LoginEnvironment`), not a silent empty result.
 *
 * The answer lands in `process.env` (`adoptLoginEnvironment`) rather than in a
 * value passed around: Electron's own children (the extension hosts, the pty
 * host, the process host) descend from `process.env`, and must agree with what
 * DevHub spawns by itself.
 */

import { isRecord } from "../../model/record.js";
import { definedEnvironment } from "../terminal/command.js";
import { endedWords, endedAs } from "../../model/endedWords.js";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { failureText } from "../../model/failure.js";
import { shellQuote } from "../../model/shellQuote.js";
import type { Reason } from "../../model/refusal.js";
import { endGroup, spawnWithOwner } from "../terminal/endsWithOwner.js";
import { limitLength } from "../../model/amounts.js";

export const LOGIN_ENVIRONMENT_TIMEOUT_MS = 10_000;

/**
 * What became of the import. `failed`: DevHub carries on with the environment
 * it was started with, a working app with a crippled PATH, and that is said
 * (`loginEnvironmentSaid`).
 */
export type LoginEnvironment =
	| {
			readonly kind: "imported";
			readonly shell: string;
			readonly variables: Readonly<Record<string, string>>;
	  }
	| { readonly kind: "disabled" }
	/** Windows has no login shell to ask; the process environment is the truth. */
	| { readonly kind: "unsupported" }
	| {
			readonly kind: "failed";
			readonly shell: string;
			readonly reason: Reason;
	  };

export interface LoginEnvironmentOptions {
	readonly enabled: boolean;
	/** Overridden only by tests. */
	readonly processEnvironment?: Readonly<Record<string, string | undefined>>;
	readonly platform?: NodeJS.Platform;
	readonly execPath?: string;
	readonly timeoutMs?: number;
	/** The shell is ended as DevHub quits, and not waited for. */
	readonly quit?: AbortSignal;
}

/**
 * The variables that describe *DevHub's own process*, never the user's session.
 * A `.zshrc` that sees `VSCODE_DEV` reasonably concludes it is running inside
 * VS Code's integrated terminal and behaves accordingly: invoking the real
 * `code` CLI, changing its prompt, skipping its own setup.
 *
 * They are removed by prefix rather than by name: a list of names is a list of
 * the variables that happened to break something once.
 * - `VSCODE_*`: the editor DevHub was started from, its IPC hooks.
 * - `ELECTRON_*`: the runtime's, including `ELECTRON_RUN_AS_NODE`, which would
 *   make every shell DevHub starts believe it is a Node process.
 * - `CHROME_*`: Chromium's, which Electron sets on the app's behalf.
 * - `DEVHUB_*`: DevHub's own, the control socket among them.
 * - `NODE_ENV`: `development` is a fact about this build, not about the user's
 *   tools, several of which change behaviour on it.
 */
const DEVHUB_RUNTIME_PREFIXES = [
	"VSCODE_",
	"ELECTRON_",
	"CHROME_",
	"DEVHUB_",
] as const;

const DEVHUB_RUNTIME_NAMES = new Set(["NODE_ENV"]);

function isDevHubRuntimeVariable(name: string): boolean {
	return (
		DEVHUB_RUNTIME_NAMES.has(name) ||
		DEVHUB_RUNTIME_PREFIXES.some((prefix) => name.startsWith(prefix))
	);
}

/**
 * The process environment with DevHub's own runtime taken out of it.
 *
 * Asking the shell and launching a child both go through here, and they must:
 * the login shell is a *child of DevHub*, so a profile asked from DevHub's own
 * environment inherits `VSCODE_DEV`, reacts to it, and prints it out again.
 * Asked from a clean one, whatever comes back is genuinely the user's,
 * including a `VSCODE_`-something they set on purpose.
 */
export function withoutDevHubRuntime(
	environment: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
	const clean: Record<string, string | undefined> = {};
	for (const [name, value] of Object.entries(environment)) {
		if (isDevHubRuntimeVariable(name)) continue;
		clean[name] = value;
	}
	return clean;
}

/**
 * Put the login shell's environment into DevHub's own process (the header says
 * why there).
 *
 * DevHub's own runtime layer is never written over: a profile that exports one
 * of those is describing another process, and letting the import win would flip
 * a source build into production halfway through startup.
 */
export function adoptLoginEnvironment(
	target: Record<string, string | undefined>,
	login: LoginEnvironment,
): void {
	if (login.kind !== "imported") return;
	for (const [name, value] of Object.entries(login.variables)) {
		if (isDevHubRuntimeVariable(name)) continue;
		target[name] = value;
	}
}

/**
 * The environment the children DevHub spawns itself are launched with: this
 * process's, the login shell's values in it already, without the variables that
 * describe DevHub's own process. A variable only the launch context has (the
 * user-data dir, `XDG_CONFIG_HOME`) survives.
 */
export function launchEnvironment(
	processEnvironment: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string | undefined>> {
	return Object.freeze(withoutDevHubRuntime(processEnvironment));
}

/**
 * Module state because the question "what environment does a child of DevHub
 * get?" has one answer for the whole process, and a value handed around is a
 * value somebody captures too early.
 */
let established:
	| {
			readonly login: LoginEnvironment;
			readonly environment: Readonly<Record<string, string>>;
	  }
	| undefined;
let made = handover();
let earlyReadSaid = false;

function handover() {
	let give!: (environment: Readonly<Record<string, string>>) => void;
	const promise = new Promise<Readonly<Record<string, string>>>((resolve) => {
		give = resolve;
	});
	return { promise, give };
}

/**
 * Adopt the login environment into this process and fix the environment every
 * child DevHub starts on this machine gets: once, at the start's step of it.
 */
export function establishChildEnvironment(
	login: LoginEnvironment,
	target: Record<string, string | undefined> = process.env,
): Readonly<Record<string, string>> {
	adoptLoginEnvironment(target, login);
	const environment = Object.freeze(
		definedEnvironment(launchEnvironment(target)),
	);
	established = { login, environment };
	made.give(environment);
	return environment;
}

/**
 * The environment a program DevHub starts on this machine runs in. The one
 * source of it: a spawn does not read `process.env` itself
 * (`childEnvironment.test.ts` holds every other read to a reason).
 *
 * Read before the import landed, or in a process that never imports (a helper
 * started with main's environment), it is the environment as it is now, never
 * kept. In main that is also said, once, with where it was asked from, because
 * a read that early is a startup ordering to fix.
 */
export function childEnvironment(): Readonly<Record<string, string>> {
	if (established !== undefined) return established.environment;
	if (!earlyReadSaid && !childEnvironmentThere()) {
		earlyReadSaid = true;
		console.warn(
			`[devhub] a program's environment was asked for before the login shell's environment was imported, so it got the environment DevHub was started with: ${new Error().stack ?? ""}`,
		);
	}
	return Object.freeze(definedEnvironment(launchEnvironment(process.env)));
}

/**
 * Whether `childEnvironment` is there to be read: in Electron's main process
 * once the login shell has answered, anywhere else always. For what is looked
 * at again and again, and can leave a look out until then.
 */
export function childEnvironmentThere(): boolean {
	return (
		established !== undefined ||
		(process as { readonly type?: string }).type !== "browser"
	);
}

/**
 * `childEnvironment` once it is there, for a program that may be asked for
 * while the login shell is still asked: it starts then.
 */
export function childEnvironmentMade(): Promise<
	Readonly<Record<string, string>>
> {
	return childEnvironmentThere()
		? Promise.resolve(childEnvironment())
		: made.promise;
}

/** `undefined` before it has been asked. */
export function establishedLoginEnvironment(): LoginEnvironment | undefined {
	return established?.login;
}

/**
 * That something is "not on DevHub's PATH" (each sentence with no full stop),
 * with why the PATH may be short when the import failed or is off: the two are
 * one fact, so they are said together.
 */
export function withPathShortfall(missing: Reason): Reason {
	const login = established?.login;
	if (
		login === undefined ||
		login.kind === "imported" ||
		login.kind === "unsupported"
	)
		return missing;
	const why = loginEnvironmentSaid(login);
	return {
		message: `${missing.message}. ${why.message}`,
		shown: `${missing.shown}。${why.shown}`,
	};
}

export function resetChildEnvironmentForTests(): void {
	established = undefined;
	made = handover();
	earlyReadSaid = false;
}

/** What goes without the login shell's environment; the person's, with what it uses then. */
const ALL_IT_RUNS = {
	message: "Everything DevHub runs, including the editor and its extensions",
	shown:
		"DevHub が実行するもの（エディタと拡張機能を含む）は、DevHub を起動したときの環境を使う",
};

/**
 * What became of the import, in a sentence.
 *
 * It has to read in two places, under the Settings option and inside the
 * message a lookup fails with (`withPathShortfall`), which is why it names the
 * consequence rather than the setting.
 */
export function loginEnvironmentSaid(login: LoginEnvironment): Reason {
	switch (login.kind) {
		case "imported":
			return {
				message: `Imported from ${login.shell}.`,
				shown: `${login.shell} から取り込み済み。`,
			};
		case "disabled":
			return {
				message: `Not imported. ${ALL_IT_RUNS.message}, uses the environment DevHub was started with.`,
				shown: `取り込んでいない。${ALL_IT_RUNS.shown}。`,
			};
		case "unsupported":
			return {
				message: "Not imported: this platform has no login shell to read.",
				shown:
					"取り込んでいない: このプラットフォームには読み取るログインシェルがない。",
			};
		case "failed":
			return {
				message: `DevHub could not read the environment from ${login.shell}: ${login.reason.message} ${ALL_IT_RUNS.message}, falls back to the environment DevHub was started with, which may not have your tools on PATH.`,
				shown: `${login.shell} から環境を読み取れなかった: ${login.reason.shown} ${ALL_IT_RUNS.shown}ため、PATH にツールがないことがある。`,
			};
	}
}

/**
 * `SHELL` is what the user's account is configured with; there is no second
 * guess, because a wrong one would import somebody else's environment and be
 * worse than importing none.
 */
function loginShell(
	environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
	const shell = environment["SHELL"];
	return shell !== undefined && shell.length > 0 ? shell : undefined;
}

/**
 * The command line that prints the environment, per shell family. The non-POSIX
 * cases are from VS Code's `doResolveUnixShellEnv`.
 */
function printerCommand(
	shell: string,
	execPath: string,
	mark: string,
): { readonly command: string; readonly args: readonly string[] } {
	const name = basename(shell);
	if (/^(?:pwsh|powershell)(?:-preview)?$/.test(name)) {
		return {
			command: `& '${execPath.replaceAll("'", "''")}' -p '''${mark}'' + JSON.stringify(process.env) + ''${mark}'''`,
			args: ["-Login", "-Command"],
		};
	}
	if (name === "nu") {
		return {
			command: `^${JSON.stringify(execPath)} -p '"${mark}" + JSON.stringify(process.env) + "${mark}"'`,
			args: ["-i", "-l", "-c"],
		};
	}
	if (name === "xonsh") {
		return {
			command: `import os, json; print("${mark}", json.dumps(dict(os.environ)), "${mark}")`,
			args: ["-i", "-l", "-c"],
		};
	}
	return {
		command: `${shellQuote(execPath)} -p '"${mark}" + JSON.stringify(process.env) + "${mark}"'`,
		// csh and tcsh have no `-l -c`; `-ic` is the whole of what they accept.
		args: name === "tcsh" || name === "csh" ? ["-ic"] : ["-i", "-l", "-c"],
	};
}

export async function resolveLoginEnvironment(
	options: LoginEnvironmentOptions,
): Promise<LoginEnvironment> {
	const processEnvironment = options.processEnvironment ?? process.env;
	const platform = options.platform ?? process.platform;
	if (!options.enabled) return { kind: "disabled" };
	if (platform === "win32") return { kind: "unsupported" };
	const shell = loginShell(processEnvironment);
	if (shell === undefined) {
		return {
			kind: "failed",
			shell: "your login shell",
			reason: {
				message: "SHELL is not set in the environment DevHub was started with.",
				shown: "DevHub を起動したときの環境に SHELL がない。",
			},
		};
	}
	return await readShellEnvironment(
		shell,
		options.execPath ?? process.execPath,
		options.timeoutMs ?? LOGIN_ENVIRONMENT_TIMEOUT_MS,
		processEnvironment,
		options.quit,
	);
}

function notStarted(shell: string, error: unknown): Reason {
	return {
		message: `${shell} could not be started (${failureText(error)}).`,
		shown: `起動できなかった（${failureText(error)}）。`,
	};
}

/**
 * What the printer is started with. It describes how the environment was read,
 * so `variablesOf` drops it.
 */
const PRINTER_VARIABLES = {
	ELECTRON_RUN_AS_NODE: "1",
	ELECTRON_NO_ATTACH_CONSOLE: "1",
	DEVHUB_RESOLVING_ENVIRONMENT: "1",
} as const;

function readShellEnvironment(
	shell: string,
	execPath: string,
	timeoutMs: number,
	processEnvironment: Readonly<Record<string, string | undefined>>,
	quit: AbortSignal | undefined,
): Promise<LoginEnvironment> {
	const mark = randomUUID().replaceAll("-", "").slice(0, 12);
	const { command, args } = printerCommand(shell, execPath, mark);
	const environment = {
		...withoutDevHubRuntime(processEnvironment),
		...PRINTER_VARIABLES,
	};
	return new Promise<LoginEnvironment>((resolve) => {
		const failed = (reason: Reason): void => {
			resolve({ kind: "failed", shell, reason });
		};
		let child;
		try {
			child = spawnWithOwner(
				{
					file: shell,
					args: [...args, command],
					env: environment,
					what: "group",
				},
				"ignore",
			);
		} catch (error) {
			failed(notStarted(shell, error));
			return;
		}
		let settled = false;
		const finish = (value: LoginEnvironment): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			quit?.removeEventListener("abort", quitAsked);
			resolve(value);
		};
		/**
		 * Not waited for any more: ended with its whole group, what its profile was
		 * running, and by SIGKILL, since an interactive shell ignores SIGTERM.
		 */
		const giveUp = (reason: Reason): void => {
			endGroup(child);
			finish({ kind: "failed", shell, reason });
		};
		const timer = setTimeout(() => {
			giveUp({
				message: `it did not answer within ${limitLength(timeoutMs, "en")}. Check your shell profile for a prompt or a slow command.`,
				shown: `${limitLength(timeoutMs)}以内に応答しなかった。シェルの設定ファイルに、入力を待つコマンドや時間のかかるコマンドがないか確かめる。`,
			});
		}, timeoutMs);
		const quitAsked = (): void => {
			giveUp({
				message: "DevHub was quit before it answered.",
				shown: "応答する前に DevHub が終了した。",
			});
		};
		quit?.addEventListener("abort", quitAsked, { once: true });
		const chunks: Buffer[] = [];
		child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
		// Drained rather than read: a profile that prints warnings is normal, and its
		// text is the user's, not a diagnostic DevHub may keep.
		child.stderr.resume();
		child.on("error", (error) => {
			finish({
				kind: "failed",
				shell,
				reason: notStarted(shell, error),
			});
		});
		child.on("close", (code, signal) => {
			if (code || signal) {
				finish({
					kind: "failed",
					shell,
					reason: {
						message: `it ended with ${endedAs({ code, signal })}.`,
						shown: `${endedWords({ code, signal })} で終了した。`,
					},
				});
				return;
			}
			const raw = Buffer.concat(chunks).toString("utf8");
			const match = new RegExp(`${mark}({.*})${mark}`, "s").exec(raw);
			if (match === null) {
				finish({
					kind: "failed",
					shell,
					reason: {
						message:
							"it printed no environment. Check your shell profile for a command that exits or replaces the shell.",
						shown:
							"環境が出力されなかった。シェルの設定ファイルに、シェルを終わらせるか置き換えるコマンドがないか確かめる。",
					},
				});
				return;
			}
			let parsed: unknown;
			try {
				parsed = JSON.parse(match[1] ?? "");
			} catch (error) {
				finish({
					kind: "failed",
					shell,
					reason: {
						message: `its environment could not be read (${failureText(error)}).`,
						shown: `出力された環境を読み取れなかった（${failureText(error)}）。`,
					},
				});
				return;
			}
			finish({ kind: "imported", shell, variables: variablesOf(parsed) });
		});
	});
}

function variablesOf(parsed: unknown): Readonly<Record<string, string>> {
	const variables: Record<string, string> = {};
	if (!isRecord(parsed)) return variables;
	for (const [name, value] of Object.entries(parsed)) {
		if (typeof value !== "string") continue;
		if (Object.hasOwn(PRINTER_VARIABLES, name)) continue;
		variables[name] = value;
	}
	return variables;
}
