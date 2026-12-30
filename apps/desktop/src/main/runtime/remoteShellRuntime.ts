/**
 * A machine that is not this one, reached by running POSIX `sh` on it. The
 * scripts live here, once; the transport is the one thing a subclass supplies.
 *
 * **A remote command line is one shell word, not an argv.** `ssh host -- a b c`
 * joins its words with spaces and hands the string to a login shell, and a
 * `docker exec sh -c` is the same shape. So every operation composes the script
 * itself, with `shellQuote` (`model/shellQuote.ts`) and nothing else.
 *
 * **There is no remote `fs`.** `stat`, `readdir` and the rest are one exec each
 * of a small script, not `sftp`, which would be a second connection kind, a
 * second auth surface and a second way to fail for no capability the scripts
 * lack. The price is that a failure arrives as a *message* rather than as an
 * errno (`errnoFromMessage`).
 *
 * **Nothing secret is composed into a script**, which *is* the far argv of the
 * shell that runs it: it goes by stdin.
 */

import { briefly } from "./briefly.js";
import { isOneOf } from "../../model/oneOf.js";
import { failureSaying } from "../../model/failure.js";
import type { ConfiguredProgram } from "../../model/configuredProgram.js";
import { machineScript, unknownAnswer } from "./machineScript.js";
import { LIVE_DIRECTORY } from "./machineHome.js";
import { privateDirectoryLines } from "./privateDirectory.js";
import { IDENTITY_PATH_MAP } from "./pathMap.js";
import { posix } from "node:path";
import {
	errorWireAt,
	failureText,
	NamedFailure,
	withDetail,
} from "../../model/failure.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken, untilCancelled } from "../terminal/ports.js";
import type { MachineNames } from "../../model/machineName.js";
import { onRuntimeConnected } from "./connectivity.js";
import {
	Following,
	goneFailure,
	type FolderWatch,
	type FollowFailed,
} from "./followedFolder.js";
import { gitDirectoryOf } from "./gitDirectory.js";
import { openByteStream, type StreamLaunch } from "./byteStream.js";
import {
	type ByteStream,
	type DeepestExisting,
	type ExecRequest,
	type ExecResult,
	type FileKind,
	type NodeProgram,
	type RuntimeCadence,
	RuntimeFileError,
	type StreamRequest,
	type TmuxProgram,
	type ToolchainId,
	type ToolchainReading,
	type ToolProgram,
	FILE_KINDS,
} from "./runtime.js";
import type { HostTool, ToolDelivery } from "./toolDelivery.js";
import {
	type FileAsk,
	type FileFound,
	type FileSaved,
	transferTimeoutMs,
} from "./wholeFile.js";
import { ABSENT, KIND_AT, NOTHING_THERE, REAL } from "./wholeFileScripts.js";
import {
	PROBE_LIMITS,
	wholeAnswer,
	PROBE_TIMEOUT_MS,
	remoteScript,
	saidFileError,
	scriptRefusal,
} from "./remoteScript.js";
import { listBy, readFileBy, saveFileBy } from "./filesByCommand.js";
import { DeliveredTools } from "./deliveredTools.js";
import { isEnvironmentName } from "../../model/agentProfile.js";
import type { DirectoryEntry } from "../../model/directoryEntry.js";
import {
	isAbsolutePath,
	isByPath,
	pathFolders,
} from "../../model/pathNames.js";
import { succeeded } from "../../model/endedWords.js";

/**
 * What is read is put on the command line of every command afterwards, so a
 * profile that exports a megabyte is refused.
 */
const LOGIN_ENVIRONMENT_BYTES = 256 * 1024;

/**
 * There is no inotify across a network. Two seconds is under the time it takes
 * a person to look away from a checkout they have just switched, and one exec
 * in that time is nothing next to the reconcile loop.
 */
export const HEAD_WATCH_POLL_MS = 2000;

/**
 * What a login shell sets that describes *the login that was read* and not the
 * command about to run (`docs/remote-ssh.md`): carried across, it would
 * override what the transport, tmux and the pty each set correctly for
 * themselves.
 */
const CONNECTION_VARIABLES: ReadonlySet<string> = new Set([
	"_",
	"OLDPWD",
	"PWD",
	"SHLVL",
	"SSH_AUTH_SOCK",
	"SSH_CLIENT",
	"SSH_CONNECTION",
	"SSH_TTY",
	"TERM",
	"TMUX",
	"TMUX_PANE",
]);

/**
 * From `env -0` or, where there is none (busybox), `env`. There a line that is
 * not `NAME=…` is taken for the continuation of the value before it, which is
 * the only guess in this file.
 */
export function parseLoginEnvironment(
	text: string,
	separator: string,
): Record<string, string> {
	const found: Record<string, string> = {};
	let last: string | undefined;
	for (const entry of text.split(separator)) {
		if (entry.length === 0) continue;
		const at = entry.indexOf("=");
		const name = at === -1 ? "" : entry.slice(0, at);
		if (at === -1 || !isEnvironmentName(name)) {
			if (last !== undefined) found[last] = `${found[last] ?? ""}\n${entry}`;
			continue;
		}
		found[name] = entry.slice(at + 1);
		last = name;
	}
	for (const name of CONNECTION_VARIABLES) delete found[name];
	return found;
}

export interface ScriptExtra {
	args?: readonly string[];
	stdin?: Uint8Array;
	stdoutBytes?: number;
	/** For a script that carries a payload. */
	timeoutMs?: number;
}

export interface RemoteMachine {
	readonly home: string;
	readonly platform: string;
	/** `uname -m`, as the tarball names it: `x64` or `arm64`. */
	readonly architecture: string;
	readonly login: Readonly<Record<string, string>>;
}

/**
 * Anything but the two carried keeps its own word, so a machine DevHub has no
 * tarball for says which machine it is.
 */
export function architectureName(uname: string): string {
	if (uname === "x86_64" || uname === "amd64") return "x64";
	if (uname === "aarch64" || uname === "arm64") return "arm64";
	return uname;
}

export function unsupportedPlatformFailure(
	machine: string,
	uname: string,
): NamedFailure {
	return failureSaying(
		"workspace_unavailable",
		`DevHub が対応しているのは Linux と macOS のホストですが、${machine} の報告は ` +
			`${uname.length === 0 ? "空" : uname} でした。`,
	);
}

/**
 * A machine none of whose shells would say what its `PATH` is is refused rather
 * than given commands in an environment nobody could read.
 */
export class LoginEnvironmentUnreadable extends NamedFailure {
	constructor(reason: string) {
		super(withDetail(errorWireAt("machine_unavailable"), reason));
		this.name = "LoginEnvironmentUnreadable";
	}
}

export abstract class RemoteShellRuntime {
	abstract readonly id: ToolchainId;
	abstract readonly names: MachineNames;
	abstract readonly cadence: RuntimeCadence;
	readonly paths = IDENTITY_PATH_MAP;
	abstract reading(): ToolchainReading;
	abstract resumed(): void;

	/**
	 * The whole of the transport: a fully-formed `ExecRequest`, the caller's
	 * environment or else the login's in it.
	 */
	protected abstract run(request: ExecRequest): Promise<ExecResult>;

	/**
	 * The process on this computer that runs one composed script over there, with
	 * its stdin and stdout as pipes.
	 */
	protected abstract streamLaunch(script: string): Promise<StreamLaunch>;

	/** In a sentence: a host name, a container label. */
	protected abstract get machineName(): string;

	/** Where the person knows it by another name. */
	get machineShown(): string {
		return this.machineName;
	}

	protected abstract delivery(tool: HostTool): ToolDelivery;

	/**
	 * Kept beside the promise because `spawnPty` is synchronous and cannot wait
	 * for one. By then it is set: nothing opens a pseudo-terminal on a machine it
	 * has not already asked for `$HOME`. A `spawnPty` that finds it unset stops,
	 * rather than opening one without the person's `PATH`.
	 */
	protected login: Readonly<Record<string, string>> | undefined;
	/** For `devhub --metrics`. */
	protected lastFailure: string | undefined;

	#remote: Promise<RemoteMachine> | undefined;
	/** What `#remote` answered, once it has. */
	#described: RemoteMachine | undefined;
	/** DevHub's own programs here; `describeRemote` is a subclass's to add to. */
	protected readonly tools = new DeliveredTools({
		name: () => ({ name: this.machineName, shown: this.machineShown }),
		delivery: (tool) => this.delivery(tool),
		describe: () => this.describeRemote(),
		sh: (script, extra) => this.sh(script, extra),
	});

	/**
	 * The first use is the honest moment to refuse a machine DevHub cannot compose
	 * POSIX shell for: every command in this file is that, and tmux does not run
	 * on Windows.
	 */
	async home(): Promise<string> {
		return (await this.describeRemote()).home;
	}

	async environment(): Promise<Readonly<Record<string, string>>> {
		return (await this.describeRemote()).login;
	}

	protected describeRemote(): Promise<RemoteMachine> {
		if (this.#remote) return this.#remote;
		const pending = (async () => {
			const result = await this.sh(
				`printf '%s\\n%s\\n%s\\n%s\\n' "$HOME" "$(uname -s)" "$(uname -m)" "$SHELL"`,
			);
			const [home = "", platform = "", machine = "", shell = ""] = result.stdout
				.toString("utf8")
				.split("\n");
			if (platform !== "Linux" && platform !== "Darwin") {
				throw unsupportedPlatformFailure(this.machineName, platform);
			}
			const login = await this.#readLoginEnvironment(shell);
			this.login = login;
			return {
				home,
				platform,
				architecture: architectureName(machine),
				login,
			};
		})();
		// A rejected promise left in the field would answer every later command with
		// the failure of the first one, and a machine that came back would never be
		// tried again.
		pending.then(
			(described) => {
				if (this.#remote === pending) this.#described = described;
			},
			() => {
				if (this.#remote === pending) this.#remote = undefined;
			},
		);
		this.#remote = pending;
		return pending;
	}

	/** For a reconnection, or a profile somebody fixed. */
	protected forgetRemote(): void {
		this.#remote = undefined;
		this.#described = undefined;
		this.login = undefined;
	}

	/**
	 * In the three ways `docs/remote-ssh.md` names, in its order; the first that
	 * answers with a `PATH` is the answer.
	 */
	async #readLoginEnvironment(
		shell: string,
	): Promise<Readonly<Record<string, string>>> {
		const attempts: { readonly script: string; readonly separator: string }[] =
			[];
		if (isAbsolutePath(shell)) {
			attempts.push({
				script: `exec "$1" -lc 'env -0'`,
				separator: "\0",
			});
		}
		attempts.push({ script: `exec /bin/sh -lc 'env -0'`, separator: "\0" });
		attempts.push({ script: `exec /bin/sh -lc 'env'`, separator: "\n" });
		for (const attempt of attempts) {
			const result = await this.sh(attempt.script, {
				args: [shell],
				stdoutBytes: LOGIN_ENVIRONMENT_BYTES,
			});
			if (!succeeded(result)) continue;
			const found = parseLoginEnvironment(
				result.stdout.toString("utf8"),
				attempt.separator,
			);
			if (found["PATH"] !== undefined) return found;
		}
		throw new LoginEnvironmentUnreadable(
			`DevHub could not read the login environment on ${this.machineName}: ` +
				`neither ${shell === "" ? "the login shell" : shell} nor /bin/sh ` +
				`answered 'env' with a PATH, so it cannot tell where the programs it ` +
				`runs there are.`,
		);
	}

	async exec(request: ExecRequest): Promise<ExecResult> {
		// The first command on a machine waits for the machine — its connection
		// opened, a Tailscale sign-in perhaps among it — and that wait is not this
		// command's: its caller may still let go of it, and its deadline starts once
		// the machine has answered. Not what `#described` holds: a subclass adds to
		// the answer.
		const known = this.#described !== undefined;
		const { login } = known
			? await this.describeRemote()
			: await untilCancelled(this.describeRemote(), request.cancel);
		if (!known) request.deadline.answered();
		return this.run({ ...request, env: request.env ?? login });
	}

	/**
	 * For a caller that spawns and owns the process itself: a relay into a dev
	 * container on a host.
	 */
	async commandLaunch(argv: readonly string[]): Promise<StreamLaunch> {
		const { login } = await this.describeRemote();
		return this.streamLaunch(remoteScript({ argv, env: login }));
	}

	spawnStream(request: StreamRequest): ByteStream {
		return openByteStream(
			async () => {
				const { login } = await this.describeRemote();
				const launch = await this.streamLaunch(
					remoteScript({
						argv: request.argv,
						cwd: request.cwd,
						env: request.env ?? login,
					}),
				);
				return {
					...launch,
					refusal: (end) =>
						launch.refusal?.(end) ?? scriptRefusal(end, this.names),
				};
			},
			request.cancel,
			request,
		);
	}

	async resolveProgram(
		configured: string,
		_searchPath?: string,
	): Promise<ConfiguredProgram> {
		const { login } = await this.describeRemote();
		const path = login["PATH"] ?? "";
		const result = await this.run({
			argv: machineScript('command -v -- "$1"', [configured]),
			env: login,
			...briefly(PROBE_TIMEOUT_MS),
		});
		const found = result.stdout.toString("utf8").trim();
		if (succeeded(result) && isAbsolutePath(found)) {
			return { kind: "absolute_path", value: found };
		}
		return {
			kind: "unavailable",
			configured,
			machine: this.names,
			lookup: isByPath(configured)
				? { kind: "explicit", path: configured }
				: {
						kind: "path",
						directories: pathFolders(path),
					},
		};
	}

	tmuxProgram(): Promise<TmuxProgram> {
		return this.tools.tmux();
	}

	claudeShell(): Promise<Readonly<Record<string, string>>> {
		return this.tools.claudeShell();
	}

	devhubProgram(): Promise<ToolProgram> {
		return this.tools.program("devhub");
	}

	rgProgram(): Promise<ToolProgram> {
		return this.tools.program("rg");
	}

	nodeProgram(): Promise<NodeProgram> {
		return this.tools.node();
	}

	/**
	 * Held to what a folder for secrets is (`privateDirectory.ts`): a launch
	 * script is the whole argv of an Agent, and a bootstrap config another account
	 * could replace is a tmux server another account could configure.
	 */
	async scratchDirectory(): Promise<string> {
		const { home } = await this.describeRemote();
		const path = posix.join(home, LIVE_DIRECTORY.scratch);
		await this.#onFile(
			path,
			privateDirectoryLines('"$1"', "secrets").join("\n"),
		);
		return path;
	}

	/**
	 * `test` rather than `stat`, because the two `stat`s take different flags
	 * (`-c` and `-f`).
	 */
	async stat(path: string): Promise<FileKind> {
		const result = await this.#onFile(path, KIND_AT);
		const kind = result.stdout.toString("utf8").trim();
		if (isOneOf(FILE_KINDS, kind)) return kind;
		throw unknownAnswer(kind, path);
	}

	/**
	 * Under the login environment: where a machine's `sha256sum` is found is its
	 * login shell's to say.
	 */
	readFile(path: string, ask: FileAsk): Promise<FileFound> {
		return readFileBy((request) => this.exec(request), path, ask);
	}

	saveFile(
		path: string,
		bytes: Uint8Array,
		over: string | null,
		mode?: number,
	): Promise<FileSaved> {
		return saveFileBy(
			(request) => this.exec(request),
			path,
			bytes,
			over,
			mode,
			OperationDeadline.in(transferTimeoutMs(bytes.byteLength)),
		);
	}

	readdir(path: string): Promise<readonly DirectoryEntry[]> {
		return listBy((request) => this.run(request), path);
	}

	async removeTree(path: string): Promise<void> {
		await this.#onFile(path, 'exec rm -rf -- "$1"');
	}

	async makeDirectory(path: string): Promise<void> {
		await this.#onFile(path, 'exec mkdir -p -- "$1"');
	}

	async makePrivateDirectory(path: string): Promise<void> {
		await this.#onFile(path, privateDirectoryLines('"$1"', "other").join("\n"));
	}

	/**
	 * Not `realpath`, which macOS has only since 12.3, nor `readlink -f`, which
	 * BSD's `readlink` has not at all: `cd && pwd -P` and a plain `readlink`
	 * (`REAL`) are on every machine, and one path on all of them beats two chosen
	 * by a probe.
	 */
	async realpath(path: string): Promise<string> {
		const result = await this.#onFile(
			path,
			[
				ABSENT,
				REAL,
				`if [ ! -e "$1" ]; then absent "$1"; echo "realpath: $1: No such file or directory" >&2; exit 1; fi`,
				`real "$1"`,
			].join("\n"),
		);
		return result.stdout.toString("utf8").trim();
	}

	async linkAt(path: string): Promise<string | undefined> {
		const result = await this.#onFile(
			path,
			`if [ -L "$1" ]; then readlink -- "$1"; fi`,
		);
		return result.stdout.toString("utf8").replace(/\n+$/u, "") || undefined;
	}

	/**
	 * In one script, and so one round trip: each step is the shell of the method
	 * it stands for.
	 */
	async deepestExisting(
		chain: readonly string[],
	): Promise<DeepestExisting | undefined> {
		if (chain.length === 0) return undefined;
		const result = await this.sh(
			[
				`LC_ALL=C; export LC_ALL`,
				REAL,
				`i=0`,
				`for p do`,
				`  if [ -e "$p" ]; then r=$(real "$p") || exit 1`,
				`  else`,
				`    why=$(ls -ld -- "$p" 2>&1 >/dev/null) || :`,
				`    case "$why" in ${NOTHING_THERE}) ;; *) printf '%s' "$why" >&2; exit 1;; esac`,
				`    if [ -L "$p" ]; then`,
				`      t=$(readlink -- "$p") || exit 1`,
				`      printf '%s\\nl\\n%s' "$i" "$t"; exit 0`,
				`    fi`,
				`    i=$((i + 1)); continue`,
				`  fi`,
				`  if [ -d "$r" ]; then k=d; else k=f; fi`,
				`  printf '%s\\n%s\\n%s' "$i" "$k" "$r"`,
				`  exit 0`,
				`done`,
				`exit 3`,
			].join("\n"),
			{ args: chain },
		);
		if (result.code === 3) return undefined;
		if (!succeeded(result)) throw this.fileError(chain[0]!, result);
		const text = result.stdout.toString("utf8");
		const first = text.indexOf("\n");
		const second = text.indexOf("\n", first + 1);
		const index = Number(text.slice(0, first));
		const kind = text.slice(first + 1, second);
		const said = text.slice(second + 1);
		return kind === "l"
			? { index, link: said }
			: { index, isDirectory: kind === "d", path: said };
	}

	/**
	 * A poll. What is polled is the *content* of `HEAD`, `packed-refs` and every
	 * loose ref, reduced to a `cksum` on the far side so that the answer is one
	 * short line however many refs there are. Content rather than mtime because
	 * timestamps are minute-resolution on some machines, and a `HEAD` that changed
	 * twice inside a minute is exactly the case a checkout produces.
	 *
	 * While the machine does not answer, that is what is said, and not that the
	 * watch ended.
	 */
	async watchGitDirectory(
		worktree: string,
		onChange: () => void,
		trouble: FollowFailed,
	): Promise<FolderWatch> {
		const begin = async (): Promise<FolderWatch> => {
			const gitDirectory = await gitDirectoryOf(this, worktree);
			let previous = await this.#refsDigest(gitDirectory);
			let closed = false;
			let inFlight = false;
			const timer = setInterval(() => {
				if (inFlight) return;
				inFlight = true;
				void this.#refsDigest(gitDirectory)
					.then((digest) => {
						if (closed || digest === previous) return;
						previous = digest;
						onChange();
					})
					.catch((failure: unknown) => {
						this.lastFailure = failureText(failure);
						if (!closed) following.lost(failure);
					})
					.finally(() => {
						inFlight = false;
					});
			}, HEAD_WATCH_POLL_MS);
			return {
				close: () => {
					closed = true;
					clearInterval(timer);
				},
			};
		};
		const following = new Following({
			what: `${worktree} on ${this.machineName}`,
			begin,
			anew: onChange,
			trouble,
			saidElsewhere: () => !this.reading().connected,
		});
		following.began(await begin());
		const stopHearing = onRuntimeConnected((machine) => {
			if (machine === this.id) following.again();
		});
		return {
			close: () => {
				stopHearing();
				following.close();
			},
		};
	}

	async #refsDigest(gitDirectory: string): Promise<string> {
		const result = await this.#onFile(
			gitDirectory,
			[
				`cd -- "$1" 2>/dev/null || { echo gone; exit 0; }`,
				`{ printf 'HEAD '; cat HEAD 2>/dev/null; printf '\\npacked-refs ';`,
				`  cat packed-refs 2>/dev/null; printf '\\n';`,
				`  find refs -type f -exec /bin/sh -c 'for f do printf "%s " "$f"; cat -- "$f"; done' sh {} + 2>/dev/null;`,
				`} | cksum`,
			].join("\n"),
		);
		const digest = result.stdout.toString("utf8").trim();
		if (digest === "gone") throw goneFailure(gitDirectory);
		return digest;
	}

	/**
	 * Deliberately `run` and not `exec`: DevHub's own scripts are made of POSIX
	 * tools named the same everywhere, so they need nothing a person's profile
	 * adds, and reading that profile is itself one of them, which would otherwise
	 * be a command waiting on its own answer.
	 *
	 * A value goes in `args` (`machineScript`).
	 */
	protected sh(script: string, extra: ScriptExtra = {}): Promise<ExecResult> {
		return this.run({
			argv: machineScript(script, [...(extra.args ?? [])]),
			deadline: OperationDeadline.in(extra.timeoutMs ?? PROBE_TIMEOUT_MS),
			cancel: new CancellationToken(),
			limits:
				extra.stdoutBytes === undefined
					? PROBE_LIMITS
					: wholeAnswer(extra.stdoutBytes),
			stdin: extra.stdin,
		});
	}

	async #onFile(path: string, script: string): Promise<ExecResult> {
		const result = await this.sh(script, { args: [path] });
		if (!succeeded(result)) throw this.fileError(path, result);
		return result;
	}

	protected fileError(path: string, result: ExecResult): RuntimeFileError {
		return saidFileError(path, result);
	}
}
