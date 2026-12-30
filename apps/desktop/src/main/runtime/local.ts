/**
 * This machine. It keeps no connection and can lose none, so its `reading()` is
 * a count and a latency that will read as zero, which is the true answer. A
 * disk of it can go away all the same (a network drive), so a file and a folder
 * are read within the limits every machine has (`fileThreads.ts`).
 */

import { meansAbsent } from "../../model/meansAbsent.js";
import type { ConfiguredProgram } from "../../model/configuredProgram.js";
import { LONGEST_TIMER_MS } from "../../model/clock.js";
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
import { PortFailure, isTimedOut } from "../terminal/ports.js";
import {
	type PtyLaunch,
	openPty,
	type Pty,
	type PtyPlan,
} from "../terminal/pty.js";
import {
	followFolder,
	type FolderWatch,
	type FollowFailed,
} from "./followedFolder.js";
import { gitDirectoryOf } from "./gitDirectory.js";
import { cliBinaryPath } from "../shell/appRoot.js";
import { bundledBash, bundledBashMissing } from "./bundledBash.js";
import { claudeShellEnvironment } from "./agentShell.js";
import { openByteStream, type StreamLaunch } from "./byteStream.js";
import { resolveExecutable } from "../shell/runtimes.js";
import { childEnvironmentMade } from "../shell/loginEnvironment.js";
import { bundledRg, bundledRgMissing } from "./bundledRg.js";
import { bundledTmux, bundledTmuxMissing } from "../terminal/bundledTmux.js";
import {
	RuntimeFileError,
	type ByteStream,
	type ExecRequest,
	type ExecResult,
	type FileKind,
	type LoopbackForward,
	type Runtime,
	type RuntimeCadence,
	type RuntimeReading,
	type StreamRequest,
	type TerminalLauncher,
	type TerminalLauncherSpec,
	type ToolProgram,
	type NodeProgram,
	type TmuxProgram,
} from "./runtime.js";
import { failureText, DISK_UNANSWERED } from "../../model/failure.js";
import { FileThreads, beforeDeadline } from "./fileThreads.js";
import { listBy, readFileBy, saveFileBy } from "./filesByCommand.js";
import { PROBE_TIMEOUT_MS, NOTHING_TO_RUN } from "./remoteScript.js";
import {
	FILE_LOOK_TIMEOUT_MS,
	readHere,
	saveHere,
	transferTimeoutMs,
	type FileAsk,
	type FileFound,
	type FileSaved,
} from "./wholeFile.js";
import { appLacks, buildStep } from "./appPrograms.js";
import { Refusal } from "../../model/refusal.js";
import { REREAD_EVERY_MS } from "../../model/unfollowedWords.js";
import type { MachineNames } from "../../model/machineName.js";
import { privateDirectory } from "./privateDirectory.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import type { DirectoryEntry } from "../../model/directoryEntry.js";

const NO_PROGRAM = "a runtime stream needs a program to run";

/**
 * Every command DevHub runs is a fork and an exec, and lives for milliseconds,
 * so nothing outside the process can see how many there are; counted here, the
 * rate is a fact rather than a guess.
 */
function starting(argv: readonly string[], lacks: string) {
	const [file, ...args] = argv;
	if (file === undefined) throw new Error(lacks);
	activityCounters.record(COUNTER.process(basename(file)));
	return { file, args };
}

export const LOCAL_CADENCE: RuntimeCadence = {
	reconcileIntervalMs: 300,
	repositoryPollMs: REREAD_EVERY_MS,
	repositoryFocusRefreshMinIntervalMs: REPOSITORY_FOCUS_REFRESH_MIN_INTERVAL_MS,
	headWatchPollMs: undefined,
};

const UNANSWERED: FileSaved = {
	kind: "unanswered",
	reason: `${DISK_UNANSWERED}。`,
};

/** A command that is to end by itself. */
const UNTIL_IT_ENDS_MS = LONGEST_TIMER_MS;

/**
 * One that did not answer in time is ETIMEDOUT too, as the system names it of a
 * drive that it gave up on itself.
 */
function fileError(path: string, error: unknown): RuntimeFileError {
	if (error instanceof RuntimeFileError) return error;
	if (error instanceof PortFailure)
		return new RuntimeFileError(
			path,
			isTimedOut(error) ? "ETIMEDOUT" : failureText(error),
			{ cause: error },
		);
	const code = (error as NodeJS.ErrnoException | undefined)?.code;
	return new RuntimeFileError(path, code ?? failureText(error), {
		cause: error,
	});
}

async function named<T>(path: string, work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (error: unknown) {
		throw fileError(path, error);
	}
}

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
	 * Not kept here: a copy taken before the import would have kept the launcher's
	 * PATH.
	 */
	environment(): Promise<Readonly<Record<string, string>>> {
		return this.#environment();
	}

	/**
	 * The same resolver the Settings window's Runtimes section shows, so "what
	 * DevHub will run" and "what DevHub says it will run" cannot come to
	 * disagree.
	 */
	resolveProgram(
		configured: string,
		searchPath: string,
	): Promise<ConfiguredProgram> {
		return resolveExecutable(configured, searchPath);
	}

	tmuxProgram(): Promise<TmuxProgram> {
		const path = bundledTmux();
		return Promise.resolve(
			path === undefined
				? { kind: "unavailable", reason: bundledTmuxMissing() }
				: { kind: "resolved", path, environment: {} },
		);
	}

	devhubProgram(): Promise<ToolProgram> {
		const path = cliBinaryPath();
		return Promise.resolve(
			existsSync(path)
				? { kind: "resolved", path }
				: {
						kind: "unavailable",
						reason: appLacks(
							"devhub",
							`This build of DevHub has no devhub command (${path} is missing); ${buildStep("build:devhub-cli")} builds it.`,
						),
					},
		);
	}

	/** Electron's RunAsNode fuse is left on (packaging flips no fuse). */
	nodeProgram(): Promise<NodeProgram> {
		return Promise.resolve({
			kind: "resolved",
			path: process.execPath,
			environment: { ELECTRON_RUN_AS_NODE: "1" },
		});
	}

	rgProgram(): Promise<ToolProgram> {
		const path = bundledRg();
		return Promise.resolve(
			path === undefined
				? { kind: "unavailable", reason: bundledRgMissing() }
				: { kind: "resolved", path },
		);
	}

	claudeShell(): Promise<Readonly<Record<string, string>>> {
		const bash = bundledBash();
		if (bash === undefined) {
			const { message, shown } = bundledBashMissing();
			return Promise.reject(new Refusal(message, shown));
		}
		return Promise.resolve(claudeShellEnvironment(bash));
	}

	async exec(request: ExecRequest): Promise<ExecResult> {
		const { file, args } = starting(request.argv, NOTHING_TO_RUN);
		const ended = this.#roundTrips.begun();
		try {
			const output = await runBounded(
				{
					file,
					args,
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

	spawnPty(request: PtyLaunch): Pty {
		return openPty(request);
	}

	/** Here a PTY is the program itself, and nothing is held for it. */
	ptyPlan(request: PtyLaunch): PtyPlan {
		return { launch: request, ended: () => undefined };
	}

	async commandLaunch(argv: readonly string[]): Promise<StreamLaunch> {
		const { file, args } = starting(argv, NO_PROGRAM);
		return { file, args, cwd: undefined, env: await this.environment() };
	}

	spawnStream(request: StreamRequest): ByteStream {
		const { file, args } = starting(request.argv, NO_PROGRAM);
		return openByteStream(
			async () => ({
				file,
				args,
				cwd: request.cwd,
				env: request.env ?? (await this.environment()),
			}),
			request.cancel,
			request,
		);
	}

	/**
	 * Beside this DevHub's own state rather than in `/tmp`: two DevHub profiles
	 * must not be able to pick each other's names. The PTY test program runs
	 * without a profile, and gets the system's.
	 */
	async scratchDirectory(): Promise<string> {
		return this.#scratchDirectory ?? tmpdir();
	}

	/** Called once, by `setRuntimeProfile`. */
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
		return named(path, () =>
			this.#fileThreads.run(
				FILE_LOOK_TIMEOUT_MS,
				(underWay) => readHere(path, ask, underWay),
				() => readFileBy((request) => this.exec(request), path, ask),
			),
		);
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
			return UNANSWERED;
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
			if (isTimedOut(error)) return UNANSWERED;
			throw fileError(path, error);
		}
	}

	async readdir(path: string): Promise<readonly DirectoryEntry[]> {
		return named(path, () =>
			this.#fileThreads.run(
				PROBE_TIMEOUT_MS,
				async () =>
					(await readdir(path, { withFileTypes: true })).map((entry) => ({
						name: entry.name,
						directory: entry.isDirectory(),
					})),
				() => listBy((request) => this.exec(request), path),
			),
		);
	}

	async removeTree(path: string): Promise<void> {
		return named(path, () => rm(path, { recursive: true, force: true }));
	}

	async makeDirectory(path: string): Promise<void> {
		await named(path, () => mkdir(path, { recursive: true }));
	}

	async makePrivateDirectory(path: string): Promise<void> {
		await named(path, async () => {
			privateDirectory(path);
		});
	}

	async realpath(path: string): Promise<string> {
		return named(path, () => realpath(path));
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
	 * The git directory itself is watched, not `HEAD`: git replaces `HEAD` by
	 * writing a temporary file and renaming it over the old one, and a watcher on
	 * the file follows the inode that was renamed away. The directory sees the
	 * rename, and sees `packed-refs` too.
	 */
	async watchGitDirectory(
		worktree: string,
		onChange: () => void,
		trouble: FollowFailed,
	): Promise<FolderWatch> {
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

	/** This machine is the one the control socket is bound on. */
	async terminalLauncher(
		_spec: TerminalLauncherSpec,
	): Promise<TerminalLauncher> {
		return {
			unreachable: undefined,
			binDirectory: undefined,
		};
	}

	/** The port on this Mac is the port. */
	forwardLoopbackPort(_port: number): Promise<LoopbackForward> {
		return Promise.resolve({ to: undefined, close: () => Promise.resolve() });
	}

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
			connected: true,
			masterPid: undefined,
			medianRoundTripMs: this.#roundTrips.medianMs(),
			reconcileIntervalMs: this.cadence.reconcileIntervalMs,
			execsLastMinute: this.#roundTrips.lastMinute(),
			muxSessionsHeld: 0,
			muxSessionsWaiting: 0,
			muxFallbacks: 0,
			loginEnvironmentNames: [],
			lastFailure: this.#lastFailure,
		};
	}
}
