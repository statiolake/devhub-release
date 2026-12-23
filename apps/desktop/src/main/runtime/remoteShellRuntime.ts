/**
 * A machine that is not this one, reached by running POSIX `sh` on it.
 *
 * Everything DevHub does to another machine it does by composing a small
 * POSIX shell script and getting its output back. That is true of a host
 * behind `ssh` and it is true of anything else DevHub might one day run a
 * shell in — the transport differs, the scripts do not. So the scripts live
 * here, once, and the transport is the one thing a subclass supplies.
 *
 * The seam is deliberately narrow, and it is narrow in a way that is checkable:
 * a subclass says how to *run* one composed script (`run`, and `streamLaunch`
 * for one that stays), what to call the machine in a sentence (`machineName`)
 * and where DevHub's programs for it come from (`delivery`). Everything else a
 * container and an ssh host both have — `$HOME`, the login environment, the
 * filesystem operations, the `HEAD` poll, DevHub's own programs
 * (`deliveredTools.ts`) — is composed from those and is identical on every
 * machine, because a `cd -P && pwd -P` does not know what carried it. What only
 * an ssh host has (terminals, the `devhub` launcher) is `ssh.ts`'s.
 *
 * Three rules travel with the scripts and are the reason they read as they do.
 *
 * **A remote command line is one shell word, not an argv.** `ssh host -- a b c`
 * joins its words with spaces and hands the string to a login shell, and a
 * `docker exec sh -c` is the same shape. So every operation composes the script
 * itself, with `shellQuote` (`model/shellQuote.ts`) and nothing else. A branch name with a
 * space, a quote or a `;` in it survives, exactly as it does locally through
 * `spawn`.
 *
 * **There is no remote `fs`.** `stat`, `readdir`, `realpath` and the rest are
 * one exec each of a small POSIX script — not `sftp`, which would be a second
 * connection kind, a second auth surface and a second way to fail for no
 * capability the scripts lack. The price is that a failure arrives as a
 * *message* rather than as an errno, so there is one place that turns the one
 * back into the other (`errnoFromMessage`), because `worktreeFolder.ts` reads
 * `EACCES` and "already gone" differently and must keep doing so on every
 * machine.
 *
 * **Secrets never appear in argv.** Argv is world-readable in `ps` on the far
 * machine as much as on this Mac, and the composed script *is* the far argv of
 * the shell that runs it. So nothing secret is ever composed into it — that is
 * what `ExecRequest.stdin` is for, and it is why `saveFile` pipes its
 * content instead of echoing it.
 */

import { machineScript } from "./machineScript.js";
import { LIVE_DIRECTORY } from "./machineHome.js";
import { privateDirectoryLines } from "./privateDirectory.js";
import { IDENTITY_PATH_MAP } from "./pathMap.js";
import { posix } from "node:path";
import {
	errorWireAt,
	failureText,
	NamedFailure,
	withDetail,
	withSummary,
} from "../../model/failure.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken, portFailure } from "../terminal/ports.js";
import type { MachineNames } from "../../model/machineName.js";
import type { SettingsResolvedRuntimeWire } from "../../ipc/settings.js";
import { onRuntimeConnected } from "./connectivity.js";
import { Following, goneFailure, type FollowFailed } from "./followedFolder.js";
import { gitDirectoryOf } from "./gitDirectory.js";
import { openByteStream, type StreamLaunch } from "./byteStream.js";
import {
	type ByteStream,
	type DeepestExisting,
	type DirEntry,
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
	type Watcher,
} from "./runtime.js";
import type { HostTool, ToolDelivery } from "./toolDelivery.js";
import {
	type FileAsk,
	type FileFound,
	type FileSaved,
	transferTimeoutMs,
} from "./wholeFile.js";
import { KIND_AT, NOT_ALLOWED, REAL } from "./wholeFileScripts.js";
import {
	PROBE_LIMITS,
	PROBE_TIMEOUT_MS,
	remoteScript,
	saidFileError,
	scriptRefusal,
} from "./remoteScript.js";
import { listBy, readFileBy, saveFileBy } from "./filesByCommand.js";
import { DeliveredTools } from "./deliveredTools.js";
import { isEnvironmentName } from "../../model/agentProfile.js";

/**
 * How much of a login environment DevHub will read.
 *
 * A profile that exports a megabyte is a profile with a bug in it, and reading
 * it would put that megabyte on the command line of every command afterwards.
 */
const LOGIN_ENVIRONMENT_BYTES = 256 * 1024;

/**
 * How often a remote `HEAD` is asked about.
 *
 * There is no inotify across a network, so this is a poll, and a poll's
 * interval is a trade a constant has to make once: two seconds is under the
 * time it takes a person to look away from a checkout they have just switched,
 * and one exec every two seconds over a multiplexed connection is nothing next
 * to the reconcile loop above it.
 */
export const HEAD_WATCH_POLL_MS = 2000;

/**
 * The variables a login shell sets that a connection must not carry.
 *
 * Every one of them describes *the login that was read*, not the command about
 * to run: which socket it came in on, which tty it had, how deep its shell was
 * nested, which directory it happened to start in. Carrying them across would
 * tell a program on the far machine it is attached to a terminal that closed
 * minutes ago, and would override the ones the transport, tmux and the pty each
 * set correctly for themselves. What is wanted from a login shell is the part a
 * person put there — `PATH` above all — and this is the list of everything that
 * is not that.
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
 * A machine's own environment, as its login shell reports it.
 *
 * `env -0` is asked for first because a NUL-separated listing is the only one
 * that cannot be misread: a value with a newline in it is a value, not two
 * variables. When `-0` is not there — busybox's `env` on an appliance, say —
 * the newline-separated listing is parsed with the one rule that recovers the
 * common case: a line that is not `NAME=…` is the continuation of the value
 * before it. That is a guess, and it is the only guess in this file, so it is
 * confined to the fallback and said out loud here.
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

/** What `RemoteShellRuntime.sh` is given beside the script. */
export interface ScriptExtra {
	args?: readonly string[];
	stdin?: Uint8Array;
	stdoutBytes?: number;
	/** For a script that carries a payload (`INSTALL_TIMEOUT_MS`). */
	timeoutMs?: number;
}

/** What one machine's login environment is, and how it was read. */
export interface RemoteMachine {
	readonly home: string;
	readonly platform: string;
	/** `uname -m`, as the tarball names it: `x64` or `arm64`. */
	readonly architecture: string;
	readonly login: Readonly<Record<string, string>>;
}

/**
 * `uname -m` as the download URL spells it.
 *
 * The two names each architecture answers to are folded into the one the
 * release uses; anything else keeps its own word, so a machine DevHub has no
 * tarball for says which machine it is rather than being rounded to one that
 * looks close.
 */
export function architectureName(uname: string): string {
	if (uname === "x86_64" || uname === "amd64") return "x64";
	if (uname === "aarch64" || uname === "arm64") return "arm64";
	return uname;
}

/** `work`, or the caller giving up on it first. */
export function untilCancelled<T>(
	work: Promise<T>,
	cancel: CancellationToken,
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		cancel.onCancelled(() => {
			reject(portFailure("cancelled"));
		});
		work.then(resolve, reject);
	});
}

export function unsupportedPlatformFailure(
	machine: string,
	uname: string,
): NamedFailure {
	return new NamedFailure(
		withSummary(
			errorWireAt("workspace_unavailable"),
			`DevHub が対応しているのは Linux と macOS のホストですが、${machine} の報告は ` +
				`${uname.length === 0 ? "空" : uname} でした。`,
		),
	);
}

/**
 * A machine none of whose shells would say what its `PATH` is: DevHub refuses
 * it, by name, rather than running commands in an environment it could not
 * read — drawn as the machine being unavailable, with that sentence.
 */
export class LoginEnvironmentUnreadable extends NamedFailure {
	constructor(reason: string) {
		super(withDetail(errorWireAt("machine_unavailable"), reason));
		this.name = "LoginEnvironmentUnreadable";
	}
}

/**
 * The half of a `Runtime` that is the same on every machine DevHub shells into.
 *
 * What a subclass owes is its abstract members, and nothing else.
 */
export abstract class RemoteShellRuntime {
	/**
	 * A host's `MachineId`, or a container's `ToolchainId`: a container on a
	 * machine is the other shell this class composes for (`container.ts`).
	 */
	abstract readonly id: ToolchainId;
	abstract readonly names: MachineNames;
	abstract readonly cadence: RuntimeCadence;
	/** A machine is its own toolchain: the identity (`Runtime.paths`). */
	readonly paths = IDENTITY_PATH_MAP;
	abstract reading(): ToolchainReading;
	abstract resumed(): void;

	/**
	 * One composed script on the far machine, however it gets there.
	 *
	 * The whole of the transport. It is handed a fully-formed `ExecRequest` —
	 * the caller's argv and cwd, and the environment, the caller's or else the
	 * login's — and owes an `ExecResult`; how it becomes a command line over
	 * there is the subclass's business and nothing above this line's.
	 */
	protected abstract run(request: ExecRequest): Promise<ExecResult>;

	/**
	 * How one composed script becomes a long-lived process on this Mac that
	 * runs it over there, with its stdin and stdout as pipes.
	 *
	 * The stream's half of `run`: the transport, and nothing else. What the
	 * script is, the environment it runs in and what a 127 means are composed
	 * once, in `spawnStream`, for every machine.
	 */
	protected abstract streamLaunch(script: string): Promise<StreamLaunch>;

	/** What to call this machine in a sentence: a host name, a container label. */
	protected abstract get machineName(): string;

	/** What the person is told it is called, where that is another name. */
	get machineShown(): string {
		return this.machineName;
	}

	/**
	 * Where this machine's tmux — or bash — comes from: an invariant, not a
	 * case.
	 *
	 * The registry is the only thing that builds a runtime and it always passes
	 * both, so a runtime without one is a construction bug and nothing the far
	 * machine did. A subclass that has none throws rather than falling back to
	 * the path it *would* have been given: a guessed install directory is a
	 * second statement of a product fact, and the failure it produces would
	 * arrive as "that machine has no tmux" — a sentence about the wrong machine
	 * entirely.
	 */
	protected abstract delivery(tool: HostTool): ToolDelivery;

	/**
	 * The login environment, once it has been read.
	 *
	 * Kept beside the promise because `spawnPty` is synchronous and cannot wait
	 * for one. Nothing opens a pseudo-terminal on a machine it has not already
	 * asked for `$HOME` and resolved a program on — the adapter that opens it is
	 * built out of those answers — so by then this is set, and a `spawnPty` that
	 * finds it unset is a caller that reached the far machine in an order this
	 * file does not know about, which is a thing to stop on rather than paper
	 * over with an environment that is missing the person's `PATH`.
	 */
	protected login: Readonly<Record<string, string>> | undefined;
	/** The last thing that went wrong on this machine, for `devhub --metrics`. */
	protected lastFailure: string | undefined;

	#remote: Promise<RemoteMachine> | undefined;
	/** What `#remote` answered, once it has: the machine is known. */
	#described: RemoteMachine | undefined;
	/** DevHub's own programs here; `describeRemote` is a subclass's to add to. */
	protected readonly tools = new DeliveredTools({
		name: () => ({ name: this.machineName, shown: this.machineShown }),
		delivery: (tool) => this.delivery(tool),
		describe: () => this.describeRemote(),
		sh: (script, extra) => this.sh(script, extra),
	});

	/**
	 * `$HOME` on that machine, and the check that it is a machine DevHub speaks.
	 *
	 * Both come from one exec because both are asked once and cached for the life
	 * of the runtime, and because the first use is the honest moment to refuse a
	 * machine DevHub cannot compose POSIX shell for. Every command in this file is
	 * POSIX shell and tmux does not run on Windows, so the refusal is a fact
	 * about the design rather than an untested path.
	 */
	async home(): Promise<string> {
		return (await this.describeRemote()).home;
	}

	/**
	 * What a command on this machine runs in: the machine's own login
	 * environment.
	 *
	 * Read once from its own login shell (`#readLoginEnvironment`), and what
	 * every `exec` that names none runs in — this is that same answer,
	 * said out loud, so that a caller who needs to *compose* something on top of
	 * it (a pane's PATH, a tmux server's environment) builds it from the far
	 * machine's own and never from this Mac's. See `Runtime.environment`.
	 */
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
		// A machine that was down when the first command went out must be asked
		// again by the second: a rejected promise left in the field would answer
		// every later command with the failure of the first one, and a machine
		// that came back would never be tried again.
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

	/** Ask the far machine again: a reconnection, or a profile somebody fixed. */
	protected forgetRemote(): void {
		this.#remote = undefined;
		this.#described = undefined;
		this.login = undefined;
	}

	/**
	 * What a program on this machine runs inside.
	 *
	 * The environment a non-login shell gives a command is not the one a person
	 * gets when they log in: `~/.profile` has not run and `PATH` is whatever the
	 * default is — typically `/bin:/usr/bin` and the system directories, and
	 * nothing a person has added. Every "works in my terminal, not in DevHub"
	 * report about a far machine is that one fact. So the login environment is
	 * read once, from the login shell itself, and every command DevHub runs there
	 * is given it.
	 *
	 * Three ways of asking, in order, because the answer matters more than the
	 * spelling: the person's own `$SHELL` with `-lc 'env -0'`, then `/bin/sh`
	 * with the same, then `/bin/sh -lc 'env'` for an `env` with no `-0`. The
	 * first that answers with a `PATH` is the answer; a machine where none of
	 * them does is a machine DevHub refuses, by name, rather than running
	 * commands in an environment it could not read.
	 */
	async #readLoginEnvironment(
		shell: string,
	): Promise<Readonly<Record<string, string>>> {
		const attempts: { readonly script: string; readonly separator: string }[] =
			[];
		if (shell.startsWith("/")) {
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
			if (result.code !== 0) continue;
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

	/**
	 * One command on the other machine: in the environment its caller gave,
	 * whole, or in that machine's own when it gave none (`ExecRequest.env`).
	 */
	async exec(request: ExecRequest): Promise<ExecResult> {
		// The first command on a machine waits for the machine — its
		// connection opened, a Tailscale sign-in perhaps among it — and that
		// wait is not this command's: its caller may still let go of it, and
		// its deadline starts once the machine has answered.
		// `describeRemote`, always: a subclass adds to what it answers.
		const known = this.#described !== undefined;
		const { login } = known
			? await this.describeRemote()
			: await untilCancelled(this.describeRemote(), request.cancel);
		if (!known) request.deadline.answered();
		return this.run({ ...request, env: request.env ?? login });
	}

	/**
	 * A long-lived command on this machine as a process on this Mac whose
	 * stdin and stdout are the command's: the launch, not the process. Under
	 * the login environment, like `spawnStream`, for a caller that spawns and
	 * owns the process itself — a relay into a dev container on a host.
	 */
	async commandLaunch(argv: readonly string[]): Promise<StreamLaunch> {
		const { login } = await this.describeRemote();
		return this.streamLaunch(remoteScript({ argv, env: login }));
	}

	/**
	 * A long-lived program on the other machine, in its own environment.
	 *
	 * The same composed script `exec` sends — so a missing program or
	 * directory is the same `unavailable`, in the same words — handed to the
	 * transport's long-lived form instead of its one-shot one. The login
	 * environment is waited for inside the stream, which is why this can be
	 * synchronous where `spawnPty` has to find it already read.
	 */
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

	/**
	 * What a configured name means on the far machine, asked of the far machine.
	 *
	 * `command -v` under the *login* environment, which is the whole point: the
	 * `PATH` a non-interactive command gets does not have the person's
	 * `~/.local/bin` or their Homebrew in it, so a lookup under it would answer
	 * "not there" for a program that is plainly there when they type its name.
	 * One round trip per configured program per machine per DevHub start, and the
	 * answer is an absolute path — the same shape the local runtime gives, so
	 * the Settings window prints one thing and the launcher runs the same thing.
	 *
	 * A name that cannot be found is `unavailable` with the directories that
	 * were searched, in that machine's own `PATH` order, because a search nobody
	 * can see is a search nobody can correct — and the directories are the far
	 * machine's, which is the fact a person is missing when the local answer
	 * looked fine.
	 */
	async resolveProgram(
		configured: string,
		// This machine's PATH, which is not this question's answer: the search
		// happens over there, under the environment read from over there.
		_searchPath?: string,
	): Promise<SettingsResolvedRuntimeWire> {
		const { login } = await this.describeRemote();
		const path = login["PATH"] ?? "";
		const result = await this.run({
			argv: machineScript('command -v -- "$1"', [configured]),
			env: login,
			deadline: OperationDeadline.in(PROBE_TIMEOUT_MS),
			cancel: new CancellationToken(),
			limits: PROBE_LIMITS,
		});
		const found = result.stdout.toString("utf8").trim();
		if (result.code === 0 && found.startsWith("/")) {
			return { kind: "absolute_path", value: found };
		}
		return {
			kind: "unavailable",
			configured,
			machine: this.names,
			lookup: configured.includes("/")
				? { kind: "explicit", path: configured }
				: {
						kind: "path",
						directories: path.split(":").filter((entry) => entry.length > 0),
					},
		};
	}

	/** DevHub's tmux here (`DeliveredTools.tmux`). */
	tmuxProgram(): Promise<TmuxProgram> {
		return this.tools.tmux();
	}

	/** What a Claude Agent here adds to its environment (`DeliveredTools.claudeShell`). */
	claudeShell(): Promise<Readonly<Record<string, string>>> {
		return this.tools.claudeShell();
	}

	/** The `devhub` command, installed as an ssh host's launcher installs it. */
	devhubProgram(): Promise<ToolProgram> {
		return this.tools.program("devhub");
	}

	rgProgram(): Promise<ToolProgram> {
		return this.tools.program("rg");
	}

	/** Node, in the build this machine's C library runs (`DeliveredTools.node`). */
	nodeProgram(): Promise<NodeProgram> {
		return this.tools.node();
	}

	/**
	 * `~/.devhub/tmp` on the far machine, made 0700 the first time it is asked
	 * for.
	 *
	 * Under the home directory rather than `/tmp`, for the reason everything
	 * else DevHub writes over there is: `/tmp` on a shared machine is a directory
	 * other people can write, and a bootstrap config another account could
	 * replace is a tmux server another account could configure.
	 *
	 * `mkdir -m` sets the mode only of a directory it makes, so one already
	 * there is checked (`privateDirectoryLines`): a directory itself (not a
	 * symlink to one), this login's, and 0700 (2700 under a setgid parent).
	 * Anything looser is refused, with what it is and how to make it right:
	 * a launch script is the whole argv of an Agent.
	 */
	async scratchDirectory(): Promise<string> {
		const { home } = await this.describeRemote();
		const path = posix.join(home, LIVE_DIRECTORY.scratch);
		const result = await this.sh(privateDirectoryLines('"$1"').join("\n"), {
			args: [path],
		});
		if (result.code !== 0) throw this.fileError(path, result);
		return path;
	}

	/**
	 * What is at a path: directory, file, or nothing there.
	 *
	 * `test` rather than `stat`, because the two `stat`s take different flags
	 * (`-c` and `-f`) and the answer needed is three words wide, not a format
	 * string. The `ls` for an absent one is the part that is not obvious: `test`
	 * cannot tell "there is nothing there" from "I was not allowed to look", and
	 * those are the two answers `worktreeFolder.ts` must never confuse — a close
	 * that reads `EACCES` as "already gone" deletes git's record of a worktree
	 * whose folder is still sitting there with work in it. So the absent branch
	 * asks once more, and only then.
	 */
	async stat(path: string): Promise<FileKind> {
		const result = await this.sh(KIND_AT, { args: [path] });
		if (result.code !== 0) throw this.fileError(path, result);
		const kind = result.stdout.toString("utf8").trim();
		if (kind === "directory" || kind === "file" || kind === "absent")
			return kind;
		throw new Error(`the machine answered "${kind}" about ${path}`);
	}

	/**
	 * A whole file in one round trip (`Runtime.readFile`, `READ_FILE`).
	 *
	 * Under the login environment, as `exec` runs a command: where a
	 * machine's `sha256sum` is found is its login shell's to say.
	 */
	readFile(path: string, ask: FileAsk): Promise<FileFound> {
		return readFileBy((request) => this.exec(request), path, ask);
	}

	/** A whole file saved in one round trip (`Runtime.saveFile`, `SAVE_FILE`). */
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

	/**
	 * One directory, one round trip.
	 *
	 * `ls -A1p`: `-p` puts a `/` after a directory, which is the answer that
	 * would otherwise cost a `stat` per entry. It marks only real directories, so
	 * a symlink to one reads as a file — which is what `Dirent#isDirectory` says
	 * locally, so the two agree. A name with a newline in it would tear a line in
	 * two; that is the known limit of a line-oriented listing, and no format
	 * `ls` has avoids it.
	 */
	readdir(path: string): Promise<readonly DirEntry[]> {
		return listBy((request) => this.run(request), path);
	}

	/** `rm -rf`, on a path the caller has already validated — as locally. */
	async removeTree(path: string): Promise<void> {
		const result = await this.sh('exec rm -rf -- "$1"', { args: [path] });
		if (result.code !== 0) throw this.fileError(path, result);
	}

	async makeDirectory(path: string): Promise<void> {
		const result = await this.sh('exec mkdir -p -- "$1"', { args: [path] });
		if (result.code !== 0) throw this.fileError(path, result);
	}

	/**
	 * A path with its symlinks resolved, a file's own included.
	 *
	 * `cd && pwd -P` rather than `realpath` or `readlink -f`, because the shell
	 * has done this since before either tool existed and neither is on every
	 * machine — `realpath` is not in macOS before 12.3 and `readlink -f` is not
	 * in BSD's `readlink` at all. One code path on every machine beats two that
	 * are chosen by a probe. Plain `readlink` is on all of them, for a file
	 * that is itself a link (`REAL`).
	 */
	async realpath(path: string): Promise<string> {
		const result = await this.sh(
			[
				REAL,
				`if [ ! -e "$1" ]; then echo "realpath: $1: No such file or directory" >&2; exit 1; fi`,
				`real "$1"`,
			].join("\n"),
			{ args: [path] },
		);
		if (result.code !== 0) throw this.fileError(path, result);
		return result.stdout.toString("utf8").trim();
	}

	async linkAt(path: string): Promise<string | undefined> {
		const result = await this.sh(`if [ -L "$1" ]; then readlink -- "$1"; fi`, {
			args: [path],
		});
		if (result.code !== 0) throw this.fileError(path, result);
		return result.stdout.toString("utf8").replace(/\n+$/u, "") || undefined;
	}

	/**
	 * `stat`, then `realpath` and `stat`, or `linkAt`, for a path and each
	 * missing ancestor, in one script and so one round trip (`Runtime.deepestExisting`).
	 * Each step is the same shell as the method it stands for: `test` and the
	 * `ls` that tells "not there" from "not allowed to look" (`stat`), then
	 * `REAL` (`realpath`).
	 */
	async deepestExisting(
		chain: readonly string[],
	): Promise<DeepestExisting | undefined> {
		if (chain.length === 0) return undefined;
		const result = await this.sh(
			[
				REAL,
				`i=0`,
				`for p do`,
				`  if [ -e "$p" ]; then r=$(real "$p") || exit 1`,
				`  else`,
				`    why=$(ls -ld -- "$p" 2>&1 >/dev/null) || :`,
				`    case "$why" in ${NOT_ALLOWED}) printf '%s' "$why" >&2; exit 1;; esac`,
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
		if (result.code !== 0) throw this.fileError(chain[0]!, result);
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
	 * The honest replacement for `fs.watch`: a poll, said out loud.
	 *
	 * What is polled is the *content* of `HEAD`, `packed-refs` and every loose
	 * ref, reduced to a `cksum` on the far side so that the answer is one short
	 * line however many refs there are. Content rather than mtime because
	 * `ls`-grade timestamps are minute-resolution on some machines, and a `HEAD`
	 * that changed twice inside a minute is exactly the case a checkout produces.
	 *
	 * A poll that cannot run ends the watch, which begins again as a local one
	 * does (`followedFolder.ts`), and at once when the machine is back. While
	 * the machine does not answer that is what is said, and not this.
	 */
	async watchGitDirectory(
		worktree: string,
		onChange: () => void,
		trouble: FollowFailed,
	): Promise<Watcher> {
		const begin = async (): Promise<Watcher> => {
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
		const result = await this.sh(
			[
				`cd -- "$1" 2>/dev/null || { echo gone; exit 0; }`,
				`{ printf 'HEAD '; cat HEAD 2>/dev/null; printf '\\npacked-refs ';`,
				`  cat packed-refs 2>/dev/null; printf '\\n';`,
				`  find refs -type f -exec /bin/sh -c 'for f do printf "%s " "$f"; cat -- "$f"; done' sh {} + 2>/dev/null;`,
				`} | cksum`,
			].join("\n"),
			{ args: [gitDirectory] },
		);
		if (result.code !== 0) throw this.fileError(gitDirectory, result);
		const digest = result.stdout.toString("utf8").trim();
		if (digest === "gone") throw goneFailure(gitDirectory, "does not exist");
		return digest;
	}

	/**
	 * One small POSIX script on the other machine, bounded like everything else.
	 *
	 * Deliberately `run` and not `exec`: these are DevHub's own scripts, made of
	 * POSIX tools named the same everywhere, so they need nothing a person's
	 * profile adds — and reading that profile is itself one of them, which would
	 * otherwise be a command waiting on its own answer.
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
					: { ...PROBE_LIMITS, stdoutBytes: extra.stdoutBytes },
			stdin: extra.stdin,
		});
	}

	protected fileError(path: string, result: ExecResult): RuntimeFileError {
		return saidFileError(path, result);
	}
}
