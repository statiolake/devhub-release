/**
 * This machine, behind the `Runtime` interface.
 *
 * Every method is the plain call for it: `exec` is `runBounded`, `spawnPty` is
 * `openPty`, the probes are `node:fs/promises`, and `watchGitDirectory` is two
 * followed folders (`followedFolder.ts`).
 *
 * There is exactly one instance (`registry.ts`), because there is exactly one
 * of this machine. It keeps no connection and can lose none, so unlike the
 * remote arm it has no reconnect and no cache to rebuild — its `reading()` is
 * a count and a latency that will read as zero, which is the true answer. A
 * disk of it can go away all the same (a network drive), so a file and a
 * folder are read within the limits every machine has (`fileThreads.ts`).
 */

import type { MachineId } from "../../model/machineId.js";
import { IDENTITY_PATH_MAP } from "./pathMap.js";
import { existsSync } from "node:fs";
import { REPOSITORY_FOCUS_REFRESH_MIN_INTERVAL_MS } from "./cadence.js";
import { mkdir, readdir, readlink, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import { RoundTrips } from "./roundTrips.js";
import { OperationDeadline, runBounded } from "../terminal/command.js";
import { PortFailure } from "../terminal/ports.js";
import { openPty, type Pty, type PtyPlan } from "../terminal/pty.js";
import { followFolder, type FollowFailed } from "./followedFolder.js";
import { gitDirectoryOf } from "./gitDirectory.js";
import { cliBinaryPath } from "../shell/appRoot.js";
import { bundledBash, bundledBashMissing } from "./bundledBash.js";
import { claudeShellEnvironment } from "./agentShell.js";
import { openByteStream, type StreamLaunch } from "./byteStream.js";
import { resolveExecutable } from "../shell/runtimes.js";
import { childEnvironmentMade } from "../shell/loginEnvironment.js";
import { bundledRg, bundledRgMissing } from "./bundledRg.js";
import { bundledTmux, bundledTmuxMissing } from "../terminal/bundledTmux.js";
import type { SettingsResolvedRuntimeWire } from "../../ipc/settings.js";
import {
	RuntimeFileError,
	type ByteStream,
	type DirEntry,
	type ExecRequest,
	type ExecResult,
	type FileKind,
	type LoopbackForward,
	type PtyRequest,
	type Runtime,
	type RuntimeCadence,
	type RuntimeReading,
	type StreamRequest,
	type TerminalLauncher,
	type TerminalLauncherSpec,
	type ToolProgram,
	type NodeProgram,
	type TmuxProgram,
	type Watcher,
} from "./runtime.js";
import { failureText } from "../../model/failure.js";
import { FileThreads, beforeDeadline } from "./fileThreads.js";
import { listBy, readFileBy, saveFileBy } from "./filesByCommand.js";
import { PROBE_TIMEOUT_MS } from "./remoteScript.js";
import {
	FILE_LOOK_TIMEOUT_MS,
	readHere,
	saveHere,
	transferTimeoutMs,
	type FileAsk,
	type FileFound,
	type FileSaved,
} from "./wholeFile.js";
import { meansAbsent } from "./meansAbsent.js";
import { appLacks } from "./appPrograms.js";
import { Refusal } from "../../model/refusal.js";
import type { MachineNames } from "../../model/machineName.js";
import { THIS_MACHINE } from "../../model/machineId.js";

/**
 * What the loops cost on this machine.
 *
 * The numbers are the ones the loops have always used — `agentReconciler.ts`'s
 * 300 ms and `repositoryStatus.ts`'s minute — and `headWatchPollMs` is
 * `undefined` because a local `HEAD` is a real filesystem event and not
 * something anybody has to ask about.
 *
 * `repositoryFocusRefreshMinIntervalMs` is the odd one out: it is not how often
 * a loop runs but how recently one must have run for focusing the window to
 * skip its own round, and it is stated in `cadence.ts` rather than here because
 * the remote arm needs the same rule with a different number.
 */
export const LOCAL_CADENCE: RuntimeCadence = {
	reconcileIntervalMs: 300,
	repositoryPollMs: 60 * 1000,
	repositoryFocusRefreshMinIntervalMs: REPOSITORY_FOCUS_REFRESH_MIN_INTERVAL_MS,
	headWatchPollMs: undefined,
};

/** Why a save here is `unanswered`. */
const DISK_SILENT = "ディスクが時間内に応答しませんでした。";

/** The longest a timer goes: a command that is to end by itself. */
const UNTIL_IT_ENDS_MS = 2 ** 31 - 1;

/**
 * A file's failure here by its errno, one that did not answer in time
 * included: as the system names it of a drive that it gave up on itself.
 */
function fileError(path: string, error: unknown): RuntimeFileError {
	if (error instanceof RuntimeFileError) return error;
	if (error instanceof PortFailure)
		return new RuntimeFileError(
			path,
			error.code === "timed_out" ? "ETIMEDOUT" : failureText(error),
			{ cause: error },
		);
	const code = (error as NodeJS.ErrnoException | undefined)?.code;
	return new RuntimeFileError(path, code ?? failureText(error), {
		cause: error,
	});
}

/**
 * What a script of DevHub's own runs in, where it calls nothing but the
 * system's programs (`sh`, `ps`, `tail`, `awk`): where macOS and Linux keep
 * them, and NixOS, which has them in its current system. It needs neither the
 * login shell's answer nor anything of the environment DevHub was started in.
 */
export const SYSTEM_ENVIRONMENT: Readonly<Record<string, string>> =
	Object.freeze({
		PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/run/current-system/sw/bin",
	});

export class LocalRuntime implements Runtime {
	readonly #environment: () => Promise<Readonly<Record<string, string>>>;
	#scratchDirectory: string | undefined;

	constructor(
		/** What a command given no environment of its own runs in. */
		environment: () => Promise<
			Readonly<Record<string, string>>
		> = childEnvironmentMade,
	) {
		this.#environment = environment;
	}

	readonly id: MachineId = THIS_MACHINE;
	readonly names: MachineNames = {};
	readonly cadence = LOCAL_CADENCE;
	readonly paths = IDENTITY_PATH_MAP;

	readonly #roundTrips = new RoundTrips();
	/** One for this machine: the threads it shares out are the process's. */
	readonly #fileThreads = new FileThreads();
	/**
	 * The save of each path asked last, until it has ended, whoever still
	 * waits for it: the next of that path begins after it. However often a
	 * save is tried again at a disk that does not answer, one is under way,
	 * and an older text never lands over a newer.
	 */
	readonly #saves = new Map<string, Promise<void>>();
	#lastFailure: string | undefined;

	home(): Promise<string> {
		return Promise.resolve(homedir());
	}

	/**
	 * What a command on this machine runs in: `childEnvironment` (but for
	 * whoever was made with another: `SYSTEM_ENVIRONMENT`), the one
	 * environment every program DevHub starts here gets — this machine's login
	 * environment with DevHub's own runtime variables taken back out
	 * (`loginEnvironment.ts`), fixed once when it was imported, so a terminal
	 * never observes an environment that changed under it. Not kept here: a
	 * copy taken before the import would have kept the launcher's PATH.
	 */
	environment(): Promise<Readonly<Record<string, string>>> {
		return this.#environment();
	}

	/**
	 * Look the configured name up the way a shell on this machine would.
	 *
	 * The same resolver the Settings window's Runtimes section shows, so "what
	 * DevHub will run" and "what DevHub says it will run" cannot come to
	 * disagree.
	 */
	resolveProgram(
		configured: string,
		searchPath: string,
	): Promise<SettingsResolvedRuntimeWire> {
		return resolveExecutable(configured, searchPath);
	}

	/**
	 * The tmux inside the app (`terminal/bundledTmux.ts`), never the PATH's —
	 * as on a host, where DevHub delivers the same version and ignores the
	 * host's. Nothing to install and nothing to add to the environment: the
	 * terminfo it reads is this machine's own.
	 */
	tmuxProgram(): Promise<TmuxProgram> {
		const path = bundledTmux();
		return Promise.resolve(
			path === undefined
				? { kind: "unavailable", reason: bundledTmuxMissing() }
				: { kind: "resolved", path, environment: {} },
		);
	}

	/** The `devhub` command the app build left in `out/cli` for this machine. */
	devhubProgram(): Promise<ToolProgram> {
		const path = cliBinaryPath();
		return Promise.resolve(
			existsSync(path)
				? { kind: "resolved", path }
				: {
						kind: "unavailable",
						reason: appLacks(
							"devhub",
							`This build of DevHub has no devhub command (${path} is missing); \`pnpm --filter @devhub/desktop build:devhub-cli\` builds it.`,
						),
					},
		);
	}

	/**
	 * DevHub's own Electron as Node (`ELECTRON_RUN_AS_NODE=1`), as the
	 * login-environment printer and the SDK bridge run it: the Node inside the
	 * app, whose permission model `scripts/node-permission-probe.mjs` checks.
	 * Electron's RunAsNode fuse is left on (packaging flips no fuse).
	 */
	nodeProgram(): Promise<NodeProgram> {
		return Promise.resolve({
			kind: "resolved",
			path: process.execPath,
			environment: { ELECTRON_RUN_AS_NODE: "1" },
		});
	}

	/** The ripgrep inside the app (`bundledRg.ts`), never the PATH's. */
	rgProgram(): Promise<ToolProgram> {
		const path = bundledRg();
		return Promise.resolve(
			path === undefined
				? { kind: "unavailable", reason: bundledRgMissing() }
				: { kind: "resolved", path },
		);
	}

	/**
	 * DevHub's own bash (`out/bash`, `bundledBash.ts`) as `CLAUDE_CODE_SHELL`,
	 * for the Agent's process alone (`agentShell.ts`): Claude Code runs its Bash
	 * tool in the bash DevHub carries, never in whatever bash or zsh the PATH
	 * happens to have (`docs/bundled-binaries.md`). The person's own login
	 * shell, tmux's `default-shell` and every terminal keep theirs.
	 */
	claudeShell(): Promise<Readonly<Record<string, string>>> {
		const bash = bundledBash();
		if (bash === undefined) {
			const { message, shown } = bundledBashMissing();
			return Promise.reject(new Refusal(message, shown));
		}
		return Promise.resolve(claudeShellEnvironment(bash));
	}

	async exec(request: ExecRequest): Promise<ExecResult> {
		const file = request.argv[0];
		if (file === undefined) {
			throw new Error("a runtime exec needs a program to run");
		}
		// Every command DevHub runs is a fork and an exec. They live for
		// milliseconds, so nothing outside the process can see how many there
		// are; counted here, the rate is a fact rather than a guess.
		activityCounters.record(COUNTER.process(basename(file)));
		const ended = this.#roundTrips.begun();
		try {
			const output = await runBounded(
				{
					file,
					args: request.argv.slice(1),
					cwd: request.cwd,
					env: request.env ?? (await this.environment()),
				},
				request.deadline,
				request.cancel,
				request.limits,
				request.stdin,
				request.onOutput,
			);
			ended();
			return output;
		} catch (failure: unknown) {
			ended();
			this.#lastFailure = failureText(failure);
			throw failure;
		}
	}

	spawnPty(request: PtyRequest): Pty {
		return openPty(request);
	}

	/** Here a PTY is the program itself, and nothing is held for it. */
	ptyPlan(request: PtyRequest): PtyPlan {
		return { launch: request, ended: () => undefined };
	}

	/**
	 * A long-lived command here as the process that runs it, for a caller that
	 * composes its own stream on top (a container's `docker exec -i`,
	 * `container.ts`): the argv itself, in this machine's environment, as
	 * `RemoteShellRuntime.commandLaunch` answers for a host.
	 */
	async commandLaunch(argv: readonly string[]): Promise<StreamLaunch> {
		const [file, ...args] = argv;
		if (file === undefined) {
			throw new Error("a runtime stream needs a program to run");
		}
		activityCounters.record(COUNTER.process(basename(file)));
		return { file, args, cwd: undefined, env: await this.environment() };
	}

	spawnStream(request: StreamRequest): ByteStream {
		const file = request.argv[0];
		if (file === undefined) {
			throw new Error("a runtime stream needs a program to run");
		}
		activityCounters.record(COUNTER.process(basename(file)));
		return openByteStream(
			async () => ({
				file,
				args: request.argv.slice(1),
				cwd: request.cwd,
				env: request.env ?? (await this.environment()),
			}),
			request.cancel,
			request,
		);
	}

	/**
	 * This DevHub's own user-data directory, or the system temp directory
	 * before anything has said which profile is running.
	 *
	 * Beside its own state rather than in `/tmp`, because that is where it has
	 * always been written and because two DevHub profiles must not be able to
	 * pick each other's names. The fallback is what the PTY test program gets:
	 * it runs without a profile, and a directory it can write is all this
	 * promises.
	 */
	async scratchDirectory(): Promise<string> {
		return this.#scratchDirectory ?? tmpdir();
	}

	/**
	 * Say where this machine's own files go. Called once, by `setRuntimeProfile`.
	 */
	keepFilesUnder(userDataDirectory: string): void {
		this.#scratchDirectory = userDataDirectory;
	}

	async stat(path: string): Promise<FileKind> {
		try {
			return (await stat(path)).isDirectory() ? "directory" : "file";
		} catch (error: unknown) {
			if (meansAbsent(error)) return "absent";
			throw fileError(path, error);
		}
	}

	async readFile(path: string, ask: FileAsk): Promise<FileFound> {
		try {
			return await this.#fileThreads.run(
				FILE_LOOK_TIMEOUT_MS,
				(underWay) => readHere(path, ask, underWay),
				() => readFileBy((request) => this.exec(request), path, ask),
			);
		} catch (error: unknown) {
			throw fileError(path, error);
		}
	}

	async saveFile(
		path: string,
		bytes: Uint8Array,
		over: string | null,
		mode?: number,
	): Promise<FileSaved> {
		const limitMs = transferTimeoutMs(bytes.byteLength);
		const before = this.#saves.get(path) ?? Promise.resolve();
		let ended!: () => void;
		const mine = new Promise<void>((resolve) => {
			ended = resolve;
		}).then(() => {
			if (this.#saves.get(path) === mine) this.#saves.delete(path);
		});
		this.#saves.set(path, mine);
		const begun = (save: Promise<FileSaved>): Promise<FileSaved> => {
			save.then(ended, ended);
			return save;
		};
		try {
			await beforeDeadline(OperationDeadline.in(limitMs), before);
		} catch {
			// Never begun: its turn passes as it comes.
			void before.then(ended);
			return { kind: "unanswered", reason: DISK_SILENT };
		}
		try {
			return await this.#fileThreads.run(
				limitMs,
				(underWay) => begun(saveHere(path, bytes, over, mode, underWay)),
				// Let go at the limit and not ended: it may be half way through.
				() =>
					beforeDeadline(
						OperationDeadline.in(limitMs),
						begun(
							saveFileBy(
								(request) => this.exec(request),
								path,
								bytes,
								over,
								mode,
								OperationDeadline.in(UNTIL_IT_ENDS_MS),
							),
						),
					),
			);
		} catch (error: unknown) {
			if (error instanceof PortFailure && error.code === "timed_out")
				return { kind: "unanswered", reason: DISK_SILENT };
			throw fileError(path, error);
		}
	}

	async readdir(path: string): Promise<readonly DirEntry[]> {
		try {
			return await this.#fileThreads.run(
				PROBE_TIMEOUT_MS,
				async () =>
					(await readdir(path, { withFileTypes: true })).map((entry) => ({
						name: entry.name,
						directory: entry.isDirectory(),
					})),
				() => listBy((request) => this.exec(request), path),
			);
		} catch (error: unknown) {
			throw fileError(path, error);
		}
	}

	async removeTree(path: string): Promise<void> {
		try {
			await rm(path, { recursive: true, force: true });
		} catch (error: unknown) {
			throw fileError(path, error);
		}
	}

	async makeDirectory(path: string): Promise<void> {
		try {
			await mkdir(path, { recursive: true });
		} catch (error: unknown) {
			throw fileError(path, error);
		}
	}

	async realpath(path: string): Promise<string> {
		try {
			return await realpath(path);
		} catch (error: unknown) {
			throw fileError(path, error);
		}
	}

	async linkAt(path: string): Promise<string | undefined> {
		try {
			return await readlink(path);
		} catch (error: unknown) {
			// EINVAL: something else is there.
			if (
				meansAbsent(error) ||
				(error as NodeJS.ErrnoException).code === "EINVAL"
			)
				return undefined;
			throw fileError(path, error);
		}
	}

	/**
	 * The git directory and its `refs/`, watched.
	 *
	 * The git directory itself, not `HEAD`: git replaces `HEAD` by writing a
	 * temporary file and renaming it over the old one, and a watcher on the
	 * file follows the inode that was renamed away. The directory sees the
	 * rename, and sees `packed-refs` too.
	 */
	async watchGitDirectory(
		worktree: string,
		onChange: () => void,
		trouble: FollowFailed,
	): Promise<Watcher> {
		const gitDirectory = await gitDirectoryOf(this, worktree);
		const failures = new Map<string, unknown>();
		const follow = (under: string, recursive: boolean) =>
			followFolder({
				folder: join(gitDirectory, under),
				recursive,
				where: async () => join(await gitDirectoryOf(this, worktree), under),
				changed: onChange,
				anew: onChange,
				trouble: (failure) => {
					if (failure === undefined) failures.delete(under);
					else failures.set(under, failure);
					trouble([...failures.values()][0]);
				},
			});
		// A linked worktree's git directory has a `refs/` only for its own
		// per-worktree refs, and an older git (2.43, say) makes none until
		// there is such a ref; its branches live in the common directory. It is
		// followed once it is there.
		const watchers = [follow("", false), follow("refs", true)];
		return {
			close: () => {
				for (const watcher of watchers) watcher.close();
			},
		};
	}

	/**
	 * Nothing to install: this machine is the one the control socket is bound
	 * on. The remote arm does the work; the seam is what lets a caller ask both
	 * the same question.
	 */
	async terminalLauncher(
		_spec: TerminalLauncherSpec,
	): Promise<TerminalLauncher> {
		// No bin directory: `devhub` on this machine is the launcher the person
		// installed on their own PATH, and DevHub does not get to put another
		// one in front of it.
		return {
			unreachable: undefined,
			binDirectory: undefined,
		};
	}

	/** Already here: the port on this Mac is the port. See `Runtime.forwardLoopbackPort`. */
	forwardLoopbackPort(_port: number): Promise<LoopbackForward> {
		return Promise.resolve({ to: undefined, close: () => Promise.resolve() });
	}

	/** Nothing is multiplexed to this Mac from this Mac. */
	resumed(): void {
		// Deliberately nothing: see `Runtime.resumed`.
	}

	silence(): undefined {
		return undefined;
	}

	reach(): Promise<void> {
		return Promise.resolve();
	}

	openQuietly(): Promise<boolean> {
		return Promise.resolve(true);
	}

	tailscaleSignIn(): undefined {
		return undefined;
	}

	cancelTailscaleSignIn(): void {
		// None ever stands here: see `Runtime.tailscaleSignIn`.
	}

	retryTailscaleSignIn(): Promise<void> {
		return Promise.resolve();
	}

	reading(): RuntimeReading {
		return {
			id: this.id,
			// This machine is where main is running, so the question does not
			// have a second answer.
			connected: true,
			masterPid: undefined,
			medianRoundTripMs: this.#roundTrips.medianMs(),
			reconcileIntervalMs: this.cadence.reconcileIntervalMs,
			execsLastMinute: this.#roundTrips.lastMinute(),
			// Nothing to multiplex: main is already on this machine.
			muxSessionsHeld: 0,
			muxSessionsWaiting: 0,
			muxFallbacks: 0,
			// Nothing, and that is the answer rather than a gap: a child of this
			// process already inherits the environment DevHub imported from the
			// login shell at startup (`loginEnvironment.ts`), so this machine adds
			// none of its own on the way past.
			loginEnvironmentNames: [],
			lastFailure: this.#lastFailure,
		};
	}
}
