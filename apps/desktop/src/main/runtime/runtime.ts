/**
 * The machine a Workspace's folder is on, as a value: one interface with every
 * way DevHub touches it, had from a `WorkspaceLocation` by `runtimeFor`
 * (`registry.ts`). A direct `spawn`, `node:fs/promises` call or `fs.watch` says
 * "here" where nothing can change it.
 *
 * Every method must be answerable across a network, or it does not belong here:
 * `fs.watch` has no remote equivalent and no honest imitation, so there is a
 * `watchGitDirectory` and not a `watch`.
 *
 * Nothing on a `Runtime` says which implementation it is: a caller that needs
 * to know is about to grow the branch this file exists to prevent.
 */

import type { Forwarding } from "./controlForward.js";
import type { CommandSpec } from "../terminal/childRun.js";
import type { ConfiguredProgram } from "../../model/configuredProgram.js";
import type {
	ProgramBytes,
	ProgramEnded,
	ProgramRan,
} from "../../model/endedWords.js";
import type { MachineId } from "../../model/machineId.js";
import type { TailscaleSignIn } from "./tailscaleCheck.js";
import type { Buffer } from "node:buffer";
import type { OperationDeadline } from "../terminal/command.js";
import type { FileAsk, FileFound, FileSaved } from "./wholeFile.js";
import type { CancellationToken } from "../terminal/ports.js";
import type { PtyLaunch, Pty, PtyPlan } from "../terminal/pty.js";
import type { StreamEnds } from "../terminal/streamRun.js";
import type { MachineSilence } from "../../model/machineSilence.js";
import type { FolderWatch, FollowFailed } from "./followedFolder.js";
import {
	errorWireAt,
	NamedFailure,
	plainReason,
	withReason,
} from "../../model/failure.js";
import type { PathMap } from "./pathMap.js";
import type { Reason } from "../../model/refusal.js";
import type { MachineNames } from "../../model/machineName.js";
import type { DirectoryEntry } from "../../model/directoryEntry.js";

/**
 * What an answer bigger than its cap means. `truncate`: the start of each
 * stream is kept, for an answer read as text (git's). `fail`: more stdout than
 * its cap is no answer, for one that is identity (a tmux session list cut
 * halfway is a wrong one), and `failure` is in the caller's own words; stderr,
 * which only says why, never fails a run: its end is kept.
 */
export type ExecOverflow =
	| { readonly kind: "truncate" }
	| { readonly kind: "fail"; readonly failure: () => Error };

export interface ExecLimits {
	readonly stdoutBytes: number;
	readonly stderrBytes: number;
	readonly overflow: ExecOverflow;
}

export interface ExecRequest {
	/**
	 * Never a shell string: for a host it is quoted into one command line
	 * (`shellQuote`), so that a branch name with a space, a quote or a `;` in it
	 * stays one word.
	 */
	readonly argv: readonly string[];
	/** Absolute, on the runtime's machine. */
	readonly cwd?: string;
	/**
	 * Absent: `Runtime.environment`. Given: the whole of it, on every machine.
	 * DevHub puts nothing of the machine's under it, so a caller that takes a
	 * variable away (git's `GIT_DIR`) has it gone. What sshd or a container gives
	 * every command there (`HOME`, a `PATH` of its own) is under it still.
	 */
	readonly env?: Readonly<Record<string, string | undefined>>;
	/**
	 * Anything secret goes here and never in `argv`, which is world-readable in
	 * `ps`.
	 */
	readonly stdin?: Uint8Array;
	readonly deadline: OperationDeadline;
	readonly cancel: CancellationToken;
	readonly limits: ExecLimits;
	/**
	 * Each chunk as it arrives, for a caller that shows a long command's progress
	 * while it runs. The result still carries both streams, whole.
	 */
	readonly onOutput?: (chunk: Buffer) => void;
}

export interface ExecResult extends ProgramBytes {
	readonly stdout: Buffer;
	/** May hold a secret: for classifying a refusal, never for a log line. */
	readonly stderr: Buffer;
}

export function ranAsText(ran: ExecResult): ProgramRan {
	return {
		code: ran.code,
		signal: ran.signal,
		stdout: ran.stdout.toString("utf8"),
		stderr: ran.stderr.toString("utf8"),
	};
}

/**
 * A long-lived program whose output is read as it arrives, over pipes: a pty's
 * line discipline turns `\n` into `\r\n`, caps a canonical line and echoes what
 * is typed at it, any of which breaks a stream of JSON. It has no deadline,
 * since it is expected to outlive every one DevHub has.
 */
export type StreamRequest = StreamEnds &
	Pick<ExecRequest, "argv" | "cwd" | "env" | "cancel">;

export interface StreamEnd extends ProgramEnded {
	/** The last `STREAM_STDERR_BYTES` of it. */
	readonly stderr: Buffer;
}

/**
 * `stdout` is every byte, in order. It never throws for how the program ended:
 * that is `ended`'s to say, so that a failure is read in one place. A caller
 * must read `stdout` (the pipe is not drained for it) and must await `ended`.
 *
 * `ended` resolves with the exit, whatever it was. It rejects when there was no
 * program to answer (a `PortFailure("unavailable")`, on every machine alike) or
 * when the transport itself refused, in the words `exec` uses for that machine.
 *
 * Without a `source` or a `link`, the program's stdin is a pipe held open and
 * never written to: killing a local `ssh` or `docker exec` client sends no
 * signal across, and EOF on its stdin is how a program on a far machine learns
 * that DevHub let go of it.
 */
export interface ByteStream {
	readonly stdout: AsyncIterable<Buffer>;
	readonly ended: Promise<StreamEnd>;
	/** `ended` then resolves with the signal. Idempotent. */
	kill(): void;
}

/** `index` is its place in the chain, 0 the path itself. */
export type DeepestExisting = { readonly index: number } & (
	| {
			/** With its symlinks resolved. */
			readonly path: string;
			readonly isDirectory: boolean;
	  }
	/** A link to nothing that is there: what it says. */
	| { readonly link: string }
);

export const FILE_KINDS = ["directory", "file", "absent"] as const;
export type FileKind = (typeof FILE_KINDS)[number];

/**
 * Not-there is an answer (`"absent"`); could not look, or could not write, is
 * this. `main/shell/folderThere.ts` says why the two are never one.
 */
export class RuntimeFileError extends NamedFailure {
	constructor(
		readonly path: string,
		readonly code: string | undefined,
		options?: ErrorOptions,
	) {
		super(
			withReason(errorWireAt("file_unreadable"), {
				message: `${path}: ${code ?? "unknown"}`,
				shown: `${path}: ${plainReason(code)}`,
			}),
			options,
		);
		this.name = "RuntimeFileError";
	}
}

export interface RuntimeCadence {
	readonly reconcileIntervalMs: number;
	readonly repositoryPollMs: number;
	readonly repositoryFocusRefreshMinIntervalMs: number;
	/** `undefined` means real filesystem events, not a poll. */
	readonly headWatchPollMs: number | undefined;
}

/**
 * For `devhub --metrics`: what a remote machine costs is invisible otherwise,
 * its processes not in `getAppMetrics` and its round trips in no counter.
 */
export interface RuntimeReading {
	readonly id: MachineId;
	readonly connected: boolean;
	/** The ssh ControlMaster's pid, when there is one. */
	readonly masterPid: number | undefined;
	readonly medianRoundTripMs: number;
	readonly reconcileIntervalMs: number;
	readonly execsLastMinute: number;
	/**
	 * The ssh ControlMaster's sessions in flight, and the commands queued for one.
	 * A session refused looks like a host that is down (`muxSessions.ts`): six
	 * held and forty waiting say that DevHub asks this host too much. Zero on this
	 * machine.
	 */
	readonly muxSessionsHeld: number;
	readonly muxSessionsWaiting: number;
	/** How many commands the master refused and a one-off connection ran. */
	readonly muxFallbacks: number;
	/**
	 * The names of the variables this machine puts on every command, never their
	 * values: a reading is pasted into issues, and a login environment holds a
	 * person's tokens. Empty on this machine, whose commands inherit DevHub's own.
	 */
	readonly loginEnvironmentNames: readonly string[];
	readonly lastFailure: string | undefined;
	readonly tailscaleSignIn?: TailscaleSignIn;
}

/**
 * What a host needs to have DevHub's `devhub` command and the `/devhub` skill,
 * beside the command itself.
 */
export interface TerminalLauncherSpec
	extends Pick<Forwarding, "holder" | "onStatusChange"> {
	/**
	 * On the machine DevHub runs on: which DevHub this is, and so what its files
	 * on a host are named by.
	 */
	readonly controlSocketPath: string;
	/**
	 * The socket here that this machine's requests come to and no other's
	 * (`cli/hostRoads.ts`), listening.
	 */
	readonly roadSocket: () => Promise<string>;
	/**
	 * The skills' SKILL.md texts by skill name, given the path of the `devhub`
	 * command they tell an Agent to run (`agent/devhubSkill.ts`). Absent: none is
	 * written.
	 */
	readonly skillTexts?:
		| ((cli: string) => Readonly<Record<string, string>>)
		| undefined;
}

/**
 * `environment` names the terminfo database a host's tmux brings
 * (`docs/remote-ssh.md`, "Terminfo travels with it"). This machine's is empty:
 * the bundled tmux reads the system's (`/usr/share/terminfo`, built in).
 */
export type TmuxProgram = OwnProgram<RunnableProgram>;

export type ToolProgram = OwnProgram<Pick<RunnableProgram, "path">>;

/**
 * `path` is absolute on its machine; `environment` is what the program needs
 * beside the machine's.
 */
export interface RunnableProgram {
	readonly path: string;
	readonly environment: Readonly<Record<string, string>>;
}

type OwnProgram<Answer> =
	| ({ readonly kind: "resolved" } & Answer)
	| { readonly kind: "unavailable"; readonly reason: Reason };

export type NodeProgram = OwnProgram<RunnableProgram>;

export interface TerminalLauncher {
	/**
	 * Why the command cannot reach DevHub's control socket; `undefined` when it
	 * can. Not a throw: a machine whose panes cannot reach DevHub is still one a
	 * person works on.
	 */
	readonly unreachable: Reason | undefined;
	/**
	 * To be put on the PATH of every pane there; `undefined` on the machine DevHub
	 * runs on (`paneTools.ts` says why).
	 */
	readonly binDirectory: string | undefined;
	/**
	 * Undefined where none was asked for, and on the machine DevHub runs on, whose
	 * skill is written at startup.
	 */
	readonly skill?: MachineSkill | undefined;
}

export interface MachineSkill {
	/** The directory handed to Claude's `--add-dir`. */
	readonly root: string;
	/** The SKILL.md itself, for Codex's instructions. */
	readonly skillFile: string;
	/** The launcher the skill tells the Agent to run. */
	readonly cli: string;
}

export interface LoopbackForward {
	/**
	 * For a sentence (`build-box`); undefined when nothing had to be forwarded, on
	 * this Mac.
	 */
	readonly to: string | undefined;
	/** Rejects, in ssh's words, when the forward could not be taken away. */
	close(): Promise<void>;
}

export interface MachineCommand extends Pick<CommandSpec, "file" | "args"> {
	readonly env: Readonly<Record<string, string>>;
}

export interface Runtime {
	readonly id: MachineId;
	readonly names: MachineNames;
	/** `$HOME` on that machine; resolved once, at first use. */
	home(): Promise<string>;

	/**
	 * What a command DevHub runs on this machine runs in (`docs/remote-ssh.md`,
	 * "Commands run in the environment you log in to"). Resolved once and then
	 * constant: a terminal must not observe an environment that changed under it.
	 */
	environment(): Promise<Readonly<Record<string, string>>>;

	exec(request: ExecRequest): Promise<ExecResult>;
	spawnPty(request: PtyLaunch): Pty;
	/** Absent, or `undefined`: this machine's PTYs are opened only by `spawnPty`. */
	ptyPlan?(request: PtyLaunch): PtyPlan | undefined;
	/**
	 * Synchronous, as `spawnPty` is: what the far machine needs first (its login
	 * environment, its container) is waited for inside the stream, and a failure
	 * there arrives through `ended`.
	 */
	spawnStream(request: StreamRequest): ByteStream;

	/**
	 * An absolute path on this machine, or an `unavailable` naming every directory
	 * that was searched, since a search nobody can see is one nobody can correct.
	 * `searchPath` is this Mac's launch PATH and read here alone: a far machine
	 * looks in its own login environment.
	 */
	resolveProgram(
		configured: string,
		searchPath: string,
	): Promise<ConfiguredProgram>;

	/**
	 * Installed first where this machine needs it, once per DevHub start; a
	 * failure is asked again. The same holds for the three programs under it.
	 */
	tmuxProgram(): Promise<TmuxProgram>;

	devhubProgram(): Promise<ToolProgram>;

	rgProgram(): Promise<ToolProgram>;

	nodeProgram(): Promise<NodeProgram>;

	/**
	 * What a Claude Agent here adds to its environment (`agentShell.ts`). Rejects
	 * when DevHub's bash cannot be had.
	 */
	claudeShell(): Promise<Readonly<Record<string, string>>>;

	/**
	 * For DevHub's own short-lived files, made if it is not there. A path handed
	 * to this machine's tmux (`oneShotFiles.ts`) has to be one there, and
	 * `userDataPath` is on this Mac.
	 */
	scratchDirectory(): Promise<string>;

	stat(path: string): Promise<FileKind>;
	/**
	 * In one act on its machine (`wholeFile.ts`). `ask` says what is not to be
	 * sent. It fails once nothing has begun to come in `FILE_LOOK_TIMEOUT_MS`.
	 */
	readFile(path: string, ask: FileAsk): Promise<FileFound>;
	/**
	 * Over the version it was read at, in one act on its machine (`wholeFile.ts`):
	 * `null` over nothing, `ANY_VERSION` over whatever is there. A new file gets
	 * `mode`, or what the machine's umask leaves. A connection lost before all of
	 * `bytes` arrived leaves the file as it was; one lost after that does not stop
	 * the save. Either is `unanswered`, as is one a disk here has not answered in
	 * `transferTimeoutMs`, and the same save asked again is not `changed`.
	 */
	saveFile(
		path: string,
		bytes: Uint8Array,
		over: string | null,
		mode?: number,
	): Promise<FileSaved>;
	/** It fails after `PROBE_TIMEOUT_MS`. */
	readdir(path: string): Promise<readonly DirectoryEntry[]>;
	/** Nothing when there is none. */
	removeTree(path: string): Promise<void>;
	makeDirectory(path: string): Promise<void>;
	/** A folder of DevHub's own that no secret is in, this login's alone: made, or taken or refused as `privateDirectory.ts` says. */
	makePrivateDirectory(path: string): Promise<void>;
	realpath(path: string): Promise<string>;
	/** What it says, as it is written; `undefined` when none is there. */
	linkAt(path: string): Promise<string | undefined>;
	/**
	 * The first of `chain`, a path and then each of its ancestors, that exists;
	 * `undefined` when none does.
	 *
	 * `canonicalise`'s questions (`cli/canonical.ts`) in one answer, for a machine
	 * where each is a round trip: `devhub <file>` from a host pane waited for
	 * three of them before anything was opened. Optional: on this Mac they are
	 * three system calls.
	 */
	deepestExisting?(
		chain: readonly string[],
	): Promise<DeepestExisting | undefined>;

	/**
	 * Rejects for a folder that is no checkout; from then on it keeps itself
	 * going, and `trouble` is told while it cannot (`followedFolder.ts`).
	 */
	watchGitDirectory(
		worktree: string,
		onChange: () => void,
		trouble: FollowFailed,
	): Promise<FolderWatch>;

	/**
	 * Installs it at each call: who asks once per machine is `DevhubCommands`
	 * (`main/shell`).
	 */
	terminalLauncher(spec: TerminalLauncherSpec): Promise<TerminalLauncher>;

	/**
	 * Makes `localhost:<port>` on this Mac reach the same port on this machine,
	 * for a sign-in's redirect (`docs/agent-gui.md`, "The browser's way back").
	 * Refused, in ssh's words, when the port cannot be bound here.
	 */
	forwardLoopbackPort(port: number): Promise<LoopbackForward>;

	readonly cadence: RuntimeCadence;
	/**
	 * Always `IDENTITY_PATH_MAP`: it makes a machine's runtime a
	 * `ToolchainRuntime`, the Workspace's toolchain when no container is attached.
	 */
	readonly paths: PathMap;
	/**
	 * This computer woke, so a connection it slept on may be dead
	 * (`docs/remote-ssh.md`, "When this computer wakes"). It must not throw and
	 * must not be waited on: what is asked of the machine next waits on its
	 * answer.
	 */
	resumed(): void;
	/** Every change is told (`onMachineSilenceChanged`). Never, of this computer. */
	silence(): MachineSilence | undefined;
	/**
	 * The person asks for the machine: what reaching it asks is asked of them,
	 * which no other way to it does once it has been connected. Rejects when it
	 * could not be reached.
	 */
	reach(): Promise<void>;
	/**
	 * For DevHub's own errand (the startup sweep), asking nobody. False where
	 * opening it would take the person, or it does not answer. This computer is
	 * always open.
	 */
	openQuietly(): Promise<boolean>;
	/**
	 * Link and all, for its notice and the notice's buttons. Never, of this
	 * computer.
	 */
	tailscaleSignIn(): TailscaleSignIn | undefined;
	cancelTailscaleSignIn(): void;
	/**
	 * Rejects with a failure the network gave: the sign-in no longer stands to say
	 * it.
	 */
	retryTailscaleSignIn(): Promise<void>;
	reading(): RuntimeReading;
}

/**
 * A container's names its Docker id (`docs/container-workspaces.md`, "One id,
 * one filesystem").
 */
export type ToolchainId = MachineId | `container:${string}@${MachineId}`;

export function containerToolchainId(
	machine: MachineId,
	containerId: string,
): ToolchainId {
	return `container:${containerId}@${machine}`;
}

export type ToolchainReading = Omit<RuntimeReading, "id"> & {
	readonly id: ToolchainId;
};

/**
 * The part of `Runtime` a toolchain needs (`docs/container-workspaces.md`, "The
 * toolchain runtime").
 */
export interface ToolchainRuntime
	extends Pick<
		Runtime,
		| "names"
		| "home"
		| "environment"
		| "exec"
		| "spawnStream"
		| "resolveProgram"
		| "nodeProgram"
		| "stat"
		| "readFile"
		| "saveFile"
		| "readdir"
		| "realpath"
		| "linkAt"
		| "deepestExisting"
		| "cadence"
		| "resumed"
		| "paths"
	> {
	readonly id: ToolchainId;
	reading(): ToolchainReading;
}

export async function programOn(
	place: Pick<Runtime, "environment" | "resolveProgram">,
	configured: string,
): Promise<ConfiguredProgram> {
	return place.resolveProgram(
		configured,
		(await place.environment())["PATH"] ?? "",
	);
}
