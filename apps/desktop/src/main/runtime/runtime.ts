/**
 * The machine a Workspace's folder is on, as a value.
 *
 * Everything DevHub runs for a Workspace — `git`, tmux, the Agent pane's PTY,
 * the folder probes, the `HEAD` watcher — runs *somewhere*: this machine, or a
 * host. A direct `spawn`, `node:fs/promises` call or `fs.watch` says "here"
 * where nothing can change it.
 *
 * So the machine is a `Runtime`: one interface with every way DevHub
 * touches a Workspace's machine, obtained from a `WorkspaceLocation` by one
 * function (`runtimeFor`, in `registry.ts`). The rule that makes it worth
 * having is stated there and enforced by it — **`kind === "ssh"` appears in
 * exactly one place in `main/`** — and the rule that makes it honest is here:
 * every method on this interface must be answerable across a network, or it
 * does not belong on it. That is why there is a `watchGitDirectory` and not a
 * `watch`: `fs.watch` has no remote equivalent and no honest imitation, and a
 * seam that pretended otherwise would push the pretence into every caller.
 *
 * Nothing on a `Runtime` says which implementation it is. A caller that needs
 * to know is a caller that is about to grow the branch this file exists to
 * prevent; what it may read is `names`, which a sentence is made from, and
 * `cadence`, which is a number for a loop.
 */

import type { CommandSpec } from "../terminal/childRun.js";
import type { ConfiguredProgram } from "../../model/configuredProgram.js";
import type { ProgramEnded } from "../../model/endedWords.js";
import type { MachineId } from "../../model/machineId.js";
import type { TailscaleSignIn } from "./tailscaleCheck.js";
import type { Buffer } from "node:buffer";
import type { OperationDeadline } from "../terminal/command.js";
import type { FileAsk, FileFound, FileSaved } from "./wholeFile.js";
import type { CancellationToken } from "../terminal/ports.js";
import type { Pty, PtyLaunch, PtyPlan } from "../terminal/pty.js";
import type { StreamEnds } from "../terminal/streamRun.js";
import type { MachineSilence } from "../../model/machineSilence.js";
import type { FollowFailed } from "./followedFolder.js";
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
 * stream is kept. `fail`: more stdout than its cap is no answer, and stderr,
 * which only says why, never fails a run: its end is kept.
 *
 * The two callers disagree, and they are both right, so the disagreement is a
 * parameter rather than a rule the seam picks for them. tmux's answers are
 * *identity* — a session list truncated halfway is not a shorter list of
 * sessions, it is a wrong one — so an over-long answer is a failure, in tmux's
 * own vocabulary, composed by the caller that owns that vocabulary. git's
 * answers are read as text and have always been truncated at four megabytes,
 * so truncating is what "no behaviour change" means for them.
 */
export type ExecOverflow =
	| { readonly kind: "truncate" }
	| { readonly kind: "fail"; readonly failure: () => Error };

/** How much of an answer DevHub will read, and what happens past it. */
export interface ExecLimits {
	readonly stdoutBytes: number;
	readonly stderrBytes: number;
	readonly overflow: ExecOverflow;
}

export interface ExecRequest {
	/**
	 * The program and its arguments — never a shell string.
	 *
	 * A shell string is the one shape that cannot survive the trip: locally
	 * `spawn` would have to be told to start a shell, and remotely the argv is
	 * quoted into one command line by `shellQuote` (`model/shellQuote.ts`) precisely so
	 * that a branch name with a space, a quote or a `;` in it stays one word.
	 * Handing this a string would mean the caller had already quoted, or had
	 * already failed to.
	 */
	readonly argv: readonly string[];
	/** Absolute, on the runtime's machine. */
	readonly cwd?: string;
	/**
	 * Absent: the machine's own environment (`Runtime.environment`), the one a
	 * terminal there gets — so a caller that names none cannot start a
	 * program with an empty one, whose PATH finds none of the person's tools.
	 * Given: the whole of it, on every machine. DevHub puts nothing of the
	 * machine's under it, so a caller that takes a variable away (git's
	 * `GIT_DIR`) has it gone, and one that only adds some starts from
	 * `Runtime.environment` itself. What sshd or a container gives every
	 * command there (`HOME`, a `PATH` of its own) is the machine's, and is
	 * under it still.
	 */
	readonly env?: Readonly<Record<string, string | undefined>>;
	/**
	 * Anything secret, because argv is world-readable in `ps` — on this machine
	 * as much as on somebody's server.
	 */
	readonly stdin?: Uint8Array;
	readonly deadline: OperationDeadline;
	readonly cancel: CancellationToken;
	readonly limits: ExecLimits;
	/**
	 * Told every chunk of the command's stdout and stderr as it arrives, for
	 * a caller that shows a long command's progress while it runs — a
	 * `devcontainer up`'s build log. The result still carries both, whole.
	 */
	readonly onOutput?: (chunk: Buffer) => void;
}

/**
 * How a program ended and what it wrote. It succeeded when `code` is 0;
 * `code` is null for one a signal ended. Who reads the bytes as text says so
 * in a type of its own.
 */
export interface ExecResult extends ProgramEnded {
	readonly stdout: Buffer;
	/** Bounded, and private where it may hold a secret: for classifying a refusal, never for a log line. */
	readonly stderr: Buffer;
}

/**
 * What to open a pseudo-terminal on.
 *
 * The same shape `node-pty` is handed locally (`PtyLaunch`), because the
 * remote arm wraps exactly this argv in an `ssh -tt` and hands *that* to the
 * same `node-pty`. Everything above the `Pty` interface — the attachment
 * logic, its acks, its resizes — neither knows nor needs to know which of the
 * two happened.
 */
export type PtyRequest = PtyLaunch;

/**
 * A long-lived program whose output is read as it arrives, over pipes.
 *
 * `exec` answers once, at the end, and a pty is a terminal. Neither fits a
 * program that writes a line now and another in ten minutes and whose bytes
 * must arrive exactly as written: a pty's line discipline turns `\n` into
 * `\r\n`, caps a canonical line and echoes what is typed at it, and any one of
 * those breaks a stream of JSON. So this is the third shape — the same argv,
 * cwd and environment an `exec` takes, and no deadline, because the program is
 * expected to outlive every deadline DevHub has.
 *
 * Where its bytes go past its reader is `StreamEnds`.
 */
export type StreamRequest = StreamEnds &
	Pick<ExecRequest, "argv" | "cwd" | "env" | "cancel">;

/** How a stream's program ended, and the end of what it said on stderr. */
export interface StreamEnd extends ProgramEnded {
	/** The last `STREAM_STDERR_BYTES` of it: the end is where a reason is. */
	readonly stderr: Buffer;
}

/**
 * One running `spawnStream`.
 *
 * `stdout` is every byte the program wrote, in order, and it ends when the
 * program's stdout closes. It never throws for how the program ended — that is
 * `ended`'s to say, once, so that a caller has one place to read a failure
 * from rather than two that could disagree. A caller must read `stdout` (the
 * pipe is not drained for it) and must await `ended`.
 *
 * `ended` resolves with the exit, whatever it was: a non-zero code or a
 * signal is an answer, as it is for `exec`. It rejects when there was no
 * program to answer — a `PortFailure("unavailable")` for one that is not
 * there, on every machine alike — or when the transport itself refused (an
 * ssh that could not reach its host, a container that is no longer running),
 * in the same words `exec` uses for that machine.
 *
 * Without a `source` or a `link`, the program's stdin is a pipe DevHub holds open
 * and never writes to, for the program's sake rather than DevHub's: EOF on it
 * is how a program on a far machine learns that DevHub let go of it. Killing
 * a local `ssh` or `docker exec` client sends no signal across; closing its
 * stdin does — and with a `source`, closing the source is what closes it.
 */
export interface ByteStream {
	readonly stdout: AsyncIterable<Buffer>;
	readonly ended: Promise<StreamEnd>;
	/** Stop it. `ended` then resolves with the signal. Idempotent. */
	kill(): void;
}

/** What `Runtime.deepestExisting` found: which of the chain (0 is the path itself), and that one. */
export type DeepestExisting = { readonly index: number } & (
	| {
			/** It, with its symlinks resolved. */
			readonly path: string;
			readonly isDirectory: boolean;
	  }
	/** A link to nothing that is there: what it says. */
	| { readonly link: string }
);

/** What is at a path: the three answers a probe is allowed to give. */
export type FileKind = "directory" | "file" | "absent";

/**
 * A path DevHub could not find out about, or could not write.
 *
 * Not-there is an answer (`"absent"`); could-not-look is this. The distinction
 * is the whole of `worktreeFolder.ts`'s top comment — a close that reads
 * `EACCES` as "already gone" deletes git's record of a worktree whose folder
 * is still sitting there with work in it — so the errno travels with it and
 * the caller quotes it.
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

/**
 * A `HEAD` watch, however it is implemented.
 *
 * Locally it is two followed folders; remotely a poll. The caller gets the
 * same words either way: it fires, it says that it cannot follow and that it
 * does again (`followedFolder.ts`), and it closes.
 */
export interface Watcher {
	close(): void;
}

/**
 * What a loop over this machine is allowed to cost.
 *
 * A constant in the loop would be a constant for every machine, and the number
 * that is right for a fork on this Mac is an ssh flood on a host across an
 * ocean. So the loops read it from here.
 */
export interface RuntimeCadence {
	readonly reconcileIntervalMs: number;
	readonly repositoryPollMs: number;
	/**
	 * How recently a full repository round must have finished for focusing the
	 * window to skip asking again. See `cadence.ts`.
	 */
	readonly repositoryFocusRefreshMinIntervalMs: number;
	/** `undefined` means real filesystem events, not a poll. */
	readonly headWatchPollMs: number | undefined;
}

/**
 * What one machine is costing, for `devhub --metrics`.
 *
 * A remote DevHub's cost is invisible otherwise: the processes are not in
 * `getAppMetrics`, the round trips are not in any counter, and "why is this
 * slow" would need a packet capture to answer. It is here for the local
 * runtime too, and reads as it should — one machine, connected, no latency.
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
	 * Sessions in flight through this machine's ssh ControlMaster, and the
	 * commands queued for one.
	 *
	 * Here because the failure they prevent is unreadable without them: sshd
	 * allows ten sessions per connection and refuses the eleventh with
	 * `mux_client_request_session: send fds failed`, which OpenSSH reports as
	 * exit 255 with nothing on stdout — the same shape as a host that is down.
	 * A reading that shows six held and forty waiting says "DevHub is asking
	 * this host too much"; without it the only visible fact was a workspace
	 * whose machine had apparently gone. Zero on this machine, which has no
	 * connection to multiplex.
	 */
	readonly muxSessionsHeld: number;
	readonly muxSessionsWaiting: number;
	/** How many commands the master refused and a one-off connection ran. */
	readonly muxFallbacks: number;
	/**
	 * Which variables this machine puts on every command DevHub runs on it.
	 *
	 * Names, never values: a reading is pasted into issues and a login
	 * environment is where a person's tokens are. Empty on this machine, and
	 * that is not a gap — DevHub's own children already inherit the environment
	 * it was started with (`loginEnvironment.ts`), so there is nothing a local
	 * runtime *adds*. A remote one has to add the whole of it, and this is how
	 * "why does this host not see my PATH" is answerable without a packet
	 * capture.
	 */
	readonly loginEnvironmentNames: readonly string[];
	readonly lastFailure: string | undefined;
	/**
	 * A Tailscale sign-in this machine's connection is waiting on, or one
	 * that did not finish (`tailscaleCheck.ts`). Absent when there is none,
	 * which is every machine not reached through Tailscale SSH's check mode.
	 */
	readonly tailscaleSignIn?: TailscaleSignIn;
}

/**
 * What a machine DevHub does not run on needs in order to have DevHub's
 * `devhub` command and the `/devhub` skill (`SshRuntime.terminalLauncher`):
 * the socket the command talks to, and the skill's text. The command itself
 * is the runtime's `devhub` delivery.
 */
export interface TerminalLauncherSpec {
	/**
	 * DevHub's control socket, on the machine DevHub is running on: which
	 * DevHub this is, so what DevHub's files on a host are named by.
	 */
	readonly controlSocketPath: string;
	/**
	 * The socket here that this machine's requests come to and no other's
	 * (`cli/hostRoads.ts`), listening: what the command there is forwarded to.
	 */
	readonly roadSocket: () => Promise<string>;
	/** Called when the command's reachability changes after installation. */
	readonly onStatusChange?: (unreachable: Reason | undefined) => void;
	/**
	 * The `/devhub` skills' SKILL.md files by skill name (`devhub` and the
	 * on-demand ones beside it), given the path of the `devhub` command they
	 * should tell an Agent to run (`agent/devhubSkill.ts`). Written beside
	 * the command on a machine DevHub is not running on, so that an Agent
	 * there has the skills too. Absent: no skill is written.
	 */
	readonly skillTexts?:
		| ((cli: string) => Readonly<Record<string, string>>)
		| undefined;
}

/**
 * The tmux one machine runs, and the environment it needs to run in.
 *
 * Always DevHub's own, never one found on the PATH, and the same version on
 * every machine (`product.json`'s `tmuxVersion`): on this machine the one
 * inside the app (`out/tmux`, `terminal/bundledTmux.ts`), on a host the same
 * build delivered under `~/.devhub-server/tmux/<version>`. DevHub reads tmux's
 * answers as a protocol, and those differ between versions (tmux 3.4 escapes
 * the separators DevHub frames its listings with; its control mode leaves
 * DevHub's terminal blank), so a tmux DevHub did not choose is not one it
 * runs. It is still a method on the seam because only a host has to be given
 * one first.
 *
 * `environment` is what the resolved binary needs in order to be the tmux it
 * is: a shipped tmux carries its own compiled terminfo, and `TERMINFO` is how
 * a host's is told to read that — a bare appliance has no database at all.
 * This machine has its own terminal's database, which the bundled tmux reads
 * (`/usr/share/terminfo`, built in), and the empty record says so rather than
 * the absence of a field.
 */
export type TmuxProgram = OwnProgram<RunnableProgram>;

/**
 * One of DevHub's own programs on a machine (the `devhub` command, `rg`), as an
 * absolute path there; `unavailable` carries the sentence to show.
 */
export type ToolProgram = OwnProgram<Pick<RunnableProgram, "path">>;

/** A program of DevHub's own, absolute on its machine, and what its environment needs beside the machine's for it to be itself. */
export interface RunnableProgram {
	readonly path: string;
	readonly environment: Readonly<Record<string, string>>;
}

/** What a machine answers when asked for one of DevHub's own programs. */
type OwnProgram<Answer> =
	| ({ readonly kind: "resolved" } & Answer)
	| { readonly kind: "unavailable"; readonly reason: Reason };

/**
 * The Node one machine runs DevHub's own JavaScript on (the extension host,
 * `docs/extensions.md`, "Hosts and the one RPC"), and the environment
 * it needs to be Node — `TmuxProgram`'s shape, so every host is started one
 * way, with `path` as the program and `environment` added to its own.
 *
 * Here it is DevHub's Electron as Node (`process.execPath`,
 * `ELECTRON_RUN_AS_NODE=1`); on a host the delivered
 * `~/.devhub-server/node/<version>/bin/node`, with nothing to add. Never a
 * node found on the PATH (`docs/bundled-binaries.md`).
 */
export type NodeProgram = OwnProgram<RunnableProgram>;

/** A machine's `devhub` command, and whether it can reach DevHub. */
export interface TerminalLauncher {
	/**
	 * `undefined` when the command can reach DevHub's control socket; why it
	 * cannot, otherwise.
	 *
	 * Not a throw, because a machine whose panes cannot reach DevHub is still
	 * a machine a person works on, and not a silence either: this says it in
	 * a notice, in the log and in `devhub --metrics`.
	 */
	readonly unreachable: Reason | undefined;
	/**
	 * The directory holding this machine's `devhub` command, to be put on the
	 * PATH of every pane there — or `undefined` on the machine DevHub runs on,
	 * where `devhub` is on the person's PATH already and where putting a second
	 * one in front of it would be DevHub overruling a choice they made.
	 */
	readonly binDirectory: string | undefined;
	/**
	 * The `/devhub` skill written on this machine, for Agents started here:
	 * `root` goes to Claude's `--add-dir=`, `skillFile` into Codex's
	 * instructions, `cli` is the command it names. Undefined on the machine
	 * DevHub runs on (that skill is written at startup), and where none was
	 * asked for.
	 */
	readonly skill?: MachineSkill | undefined;
}

/** The `/devhub` skill as it is written on a machine. */
export interface MachineSkill {
	/** The directory handed to Claude's `--add-dir`. */
	readonly root: string;
	/** The SKILL.md itself, for Codex's instructions. */
	readonly skillFile: string;
	/** The launcher the skill tells the Agent to run. */
	readonly cli: string;
}

/** A `forwardLoopbackPort` held open. */
export interface LoopbackForward {
	/**
	 * The machine the port now reaches, for a sentence (`build-box`);
	 * undefined when nothing had to be forwarded, on this Mac.
	 */
	readonly to: string | undefined;
	/** Take the forward away. Rejects, in ssh's words, when it could not be. */
	close(): Promise<void>;
}

/** A program, its arguments, and what it needs in its environment. */
export interface MachineCommand extends Pick<CommandSpec, "file" | "args"> {
	readonly env: Readonly<Record<string, string>>;
}

export interface Runtime {
	/** `local`, or `ssh:<host>`. The key a per-host cache is filed under. */
	readonly id: MachineId;
	/** What it is called, for every sentence that names it (`model/machineName.ts`). */
	readonly names: MachineNames;
	/** `$HOME` on that machine; resolved once, at first use. */
	home(): Promise<string>;

	/**
	 * The environment a command DevHub runs on this machine runs in.
	 *
	 * On the seam because it is a fact about a machine and about nothing else,
	 * and because the alternative was the bug: a tmux server on a host was being
	 * started with *this Mac's* environment, which the caller had to hand.
	 * `PATH` then named directories that do not exist over there, `TMPDIR` named
	 * a `/var/folders/…` the host has never had — so `os.tmpdir()` in the CLI on
	 * the host wrote its `--wait` marker into nowhere and every `devhub -`
	 * failed with ENOENT — and `__CFBundleIdentifier` told programs on a NAS
	 * they were inside a macOS application bundle.
	 *
	 * The rule it makes structural: a machine's programs run in that machine's
	 * environment, and what DevHub adds to it is stated explicitly, per session,
	 * by the thing that needs it. Nothing of the calling process's environment
	 * crosses a machine boundary — not because a list of variables is filtered
	 * out of it, but because the caller never supplies one.
	 *
	 * Here it is the frozen launch environment (`loginEnvironment.ts`), which is
	 * this machine's login environment with DevHub's own runtime variables taken
	 * back out. There it is the host's login environment, read once from its own
	 * login shell. Both are "what a person's shell on that machine has", which
	 * is one rule with two answers rather than two rules.
	 *
	 * Resolved once per machine and then constant: a terminal must not observe
	 * an environment that changed under it.
	 *
	 * Also what `exec` and `spawnStream` run a program in when their caller
	 * names no environment (`ExecRequest.env`), on either machine.
	 */
	environment(): Promise<Readonly<Record<string, string>>>;

	exec(request: ExecRequest): Promise<ExecResult>;
	spawnPty(request: PtyRequest): Pty;
	/**
	 * What `spawnPty` would open, on this Mac, without opening it — for a PTY
	 * opened in another process (the pty host). Absent, or `undefined`: this
	 * machine's PTYs are opened only by `spawnPty`, in the process that asks.
	 */
	ptyPlan?(request: PtyRequest): PtyPlan | undefined;
	/**
	 * A long-lived program on this machine, over pipes. See `ByteStream`.
	 *
	 * Synchronous like `spawnPty`, and for the same reason the stream is an
	 * object rather than a promise of one: whatever the far machine needs
	 * first (its login environment, its container) is waited for inside the
	 * stream, and a failure there arrives through `ended` like every other.
	 */
	spawnStream(request: StreamRequest): ByteStream;

	/**
	 * What a configured program name means on this machine.
	 *
	 * `runtimes.git` is a string a person wrote, and turning it into something
	 * runnable is the one part of running a program that cannot be done from
	 * anywhere else: this Mac's `/opt/homebrew/bin/git` is not a path on
	 * somebody's server, and a PATH composed here names nothing there. So it is
	 * on the seam rather than at the caller, which would otherwise have to ask
	 * which machine it was talking to — the one question this interface exists
	 * to stop being asked.
	 *
	 * The answer is an absolute path on *that* machine, or an `unavailable`
	 * naming every directory that was searched, because a search nobody can see
	 * is a search nobody can correct. Locally the search is `searchPath`, this
	 * Mac's launch PATH. Remotely `searchPath` is not read: the far machine runs
	 * `command -v` under its own login environment and answers with its own
	 * path or its own PATH's directories, so a lookup here would be a second
	 * answer taken from the wrong disk.
	 */
	resolveProgram(
		configured: string,
		searchPath: string,
	): Promise<ConfiguredProgram>;

	/**
	 * The tmux this machine's adapter runs, installed on it if that is what
	 * this machine needs. Idempotent: one install per machine per DevHub start.
	 */
	tmuxProgram(): Promise<TmuxProgram>;

	/**
	 * DevHub's own `devhub` command on this machine (`docs/devhub-cli.md`):
	 * the app's here, the delivered one on a host. Idempotent like
	 * `tmuxProgram`; an unavailable answer is asked again next time.
	 */
	devhubProgram(): Promise<ToolProgram>;

	/**
	 * DevHub's own ripgrep on this machine (`ToolProgram`), for the Editor's
	 * search: the one inside the app here (`out/rg`, `runtime/bundledRg.ts`),
	 * the delivered one on a host (`~/.devhub-server/rg/<version>`), never the
	 * PATH's or the host's — as for tmux. Idempotent like `devhubProgram`;
	 * an unavailable answer is asked again next time.
	 */
	rgProgram(): Promise<ToolProgram>;

	/**
	 * DevHub's Node on this machine (`NodeProgram`), which runs the extension
	 * host there: Electron as Node here, the delivered Node on a host
	 * (`~/.devhub-server/node/<version>`), never the PATH's or the host's.
	 * Idempotent like `rgProgram`; an unavailable answer is asked again next
	 * time.
	 */
	nodeProgram(): Promise<NodeProgram>;

	/**
	 * What a Claude Agent started on this machine adds to its environment for
	 * the shell Claude Code runs its Bash tool in: DevHub's own bash as
	 * `CLAUDE_CODE_SHELL`, for that Agent's process alone — the
	 * one in the app here (`bundledBash.ts`), the delivered one on a host
	 * (`agentShell.ts`). Never a bash or zsh found on the machine
	 * (`docs/bundled-binaries.md`). Rejects, with a sentence naming the
	 * machine, the reason and the fix, when DevHub's bash cannot be had.
	 */
	claudeShell(): Promise<Readonly<Record<string, string>>>;

	/**
	 * A directory on this machine DevHub may put its own short-lived files in,
	 * made if it is not there.
	 *
	 * The one caller is the tmux bootstrap config (`oneShotFiles.ts`), which is a real
	 * product artifact and not test scratch: it is a path handed to `tmux -f`,
	 * so it has to be a path on the machine tmux is about to start on. That is
	 * the whole reason it is on the seam — `userDataPath` is a directory on
	 * this Mac, and a caller that passed it to a far machine would be naming a
	 * file that is not there.
	 */
	scratchDirectory(): Promise<string>;

	stat(path: string): Promise<FileKind>;
	/**
	 * A whole file and what stands in its way, in one act on its machine: one
	 * command there, no child process here while the disk answers
	 * (`fileThreads.ts`). `ask` says what is not to be sent: a file too large,
	 * or the version the asker has (`FileAsk`). It fails once nothing has
	 * begun to come in `FILE_LOOK_TIMEOUT_MS`, on every machine.
	 */
	readFile(path: string, ask: FileAsk): Promise<FileFound>;
	/**
	 * Save a whole file over the version it was read at, in one act on its
	 * machine: `null` over nothing, `ANY_VERSION` over whatever is there. The
	 * look at what is there and the write into it are next to each other
	 * there. It keeps the file's mode, owner and links (`wholeFile.ts`), on
	 * every machine; a new one gets `mode`, or what the machine's umask leaves.
	 * A connection lost before all of `bytes` arrived leaves the file as it
	 * was; one lost after that does not stop the save. Either is `unanswered`, as is one a disk here has not answered in
	 * `transferTimeoutMs`, and the same save asked again is not `changed`.
	 */
	saveFile(
		path: string,
		bytes: Uint8Array,
		over: string | null,
		mode?: number,
	): Promise<FileSaved>;
	/** What is in a folder; it fails after `PROBE_TIMEOUT_MS`, on every machine. */
	readdir(path: string): Promise<readonly DirectoryEntry[]>;
	removeTree(path: string): Promise<void>;
	makeDirectory(path: string): Promise<void>;
	realpath(path: string): Promise<string>;
	/** What the symbolic link at `path` says, as it is written; `undefined` when none is there. */
	linkAt(path: string): Promise<string | undefined>;
	/**
	 * The first of `chain` — a path, then each of its ancestors in turn, as
	 * `cli/canonical.ts` makes it — that exists, `realpath`ed, and whether
	 * what it resolves to is a directory, or that is a link to nothing:
	 * `canonicalise`'s questions (`stat`, then `realpath` and `stat`, or
	 * `linkAt`) for every missing component, in one answer.
	 * `undefined` when none of them exists.
	 *
	 * Optional: on this Mac they are three system calls, and `canonicalise`
	 * asks them one by one. On a host each is a command over ssh, a round trip
	 * apiece, and `devhub <file>` from a host pane waited for three of them
	 * before anything was opened.
	 */
	deepestExisting?(
		chain: readonly string[],
	): Promise<DeepestExisting | undefined>;

	/**
	 * The honest replacement for `fs.watch`. Rejects for a folder that is no
	 * checkout; from then on it keeps itself going, and `trouble` is told
	 * while it cannot (`followedFolder.ts`).
	 */
	watchGitDirectory(
		worktree: string,
		onChange: () => void,
		trouble: FollowFailed,
	): Promise<Watcher>;

	/**
	 * DevHub's `devhub` command installed on this machine, by each call: who
	 * asks once per machine is `DevhubCommands` (`main/shell`).
	 */
	terminalLauncher(spec: TerminalLauncherSpec): Promise<TerminalLauncher>;

	/**
	 * Make `localhost:<port>` on this Mac reach `localhost:<port>` on this
	 * machine, until the forward is closed.
	 *
	 * What an OAuth sign-in run on this machine needs (`mcpSignIn.ts`): the
	 * command listens for the browser's redirect on a `localhost` port of the
	 * machine it runs on, and the browser that follows the redirect is this
	 * Mac's. On this Mac the port is already the same port, so there is
	 * nothing to make; on a host it is `ssh -O forward -L` on the host's
	 * master, cancelled by `close`. Refused, in ssh's words, when the port
	 * cannot be bound here.
	 */
	forwardLoopbackPort(port: number): Promise<LoopbackForward>;

	readonly cadence: RuntimeCadence;
	/**
	 * The machine as its own toolchain's path table: always the identity
	 * (`IDENTITY_PATH_MAP`). It is here so that a machine's runtime *is* a
	 * `ToolchainRuntime`, the Workspace's toolchain when no container is
	 * attached, with no wrapper to hold apart from it.
	 */
	readonly paths: PathMap;
	/**
	 * This computer woke up, so a connection it slept on may be a corpse.
	 *
	 * On every runtime and not only the ssh one, because "what a sleep did to
	 * this connection" is a fact about a machine, and a caller that had to ask
	 * which kind of runtime it was holding is the branch `registry.ts` exists
	 * to prevent. Locally there is nothing to re-establish and the answer is to
	 * do nothing — which is an answer, not an omission.
	 *
	 * It must not throw and must not be waited on: the machine is asked whether
	 * it still answers, and what is asked of it next waits on that.
	 */
	resumed(): void;
	/**
	 * While the machine does not answer: since when, and what DevHub does about
	 * it. Every change is told (`connectivity.ts`, `onMachineSilenceChanged`).
	 * Never, of this computer.
	 */
	silence(): MachineSilence | undefined;
	/**
	 * The person asks for the machine: reached now, and what reaching it asks
	 * is asked of them. Every other way to it may wait on them and never asks
	 * by itself once the machine has been connected. Rejects when it could
	 * not be reached.
	 */
	reach(): Promise<void>;
	/**
	 * Opened for DevHub's own errand (the startup sweep), without asking
	 * anybody: true once it is open. False where opening it would take the
	 * person, or it does not answer: the errand waits for it to be connected
	 * for a reason of theirs. This computer is always open.
	 */
	openQuietly(): Promise<boolean>;
	/**
	 * The Tailscale sign-in its connection waits on, or one that did not
	 * finish, link and all: for its notice and the notice's buttons. Never, of
	 * this computer.
	 */
	tailscaleSignIn(): TailscaleSignIn | undefined;
	/** The person's Cancel on the one waiting. */
	cancelTailscaleSignIn(): void;
	/**
	 * The person's Sign In Again after one that did not finish. Rejects with a
	 * failure the network gave: the sign-in no longer stands to say it.
	 */
	retryTailscaleSignIn(): Promise<void>;
	reading(): RuntimeReading;
}

/**
 * Which toolchain, as a key: a machine's own `MachineId`, or a container on
 * a machine, made by `containerToolchainId` alone.
 *
 * A container's names its Docker id, not the name or the labels it was found
 * by: a rebuild gives a new id and a new filesystem, and so a new key, under
 * which everything delivered into the old one (Node, the toolchain host) is
 * made again (`docs/container-workspaces.md`, "One id, one filesystem").
 */
export type ToolchainId = MachineId | `container:${string}@${MachineId}`;

/** The id of the container `containerId` (Docker's) on the machine `machine`. */
export function containerToolchainId(
	machine: MachineId,
	containerId: string,
): ToolchainId {
	return `container:${containerId}@${machine}`;
}

/** `RuntimeReading`, for a toolchain. */
export type ToolchainReading = Omit<RuntimeReading, "id"> & {
	readonly id: ToolchainId;
};

/**
 * The part of `Runtime` a Workspace's toolchain needs, and its path table
 * (`docs/container-workspaces.md`, "The toolchain runtime").
 *
 * The toolchain is where language servers, `:!`, builds and the `toolchain`
 * extension parts run: the container attached to the Workspace, else the
 * machine. A machine's `Runtime` is one as it stands (`paths` is the
 * identity); a container's is `ContainerToolchain`, composed on its
 * machine's runtime. What is not here (a pty, tmux, the `devhub` command, a
 * git watch) cannot be asked of a toolchain, because nothing should.
 *
 * Its `id` and `reading` are a `ToolchainId`'s, so a container can name
 * itself; every other member is `Runtime`'s own, `nodeProgram` among
 * them: a container's is the delivered Node written into it.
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

/** `configured` as `place` finds it with the PATH of its own environment. */
export async function programOn(
	place: Pick<Runtime, "environment" | "resolveProgram">,
	configured: string,
): Promise<ConfiguredProgram> {
	return place.resolveProgram(
		configured,
		(await place.environment())["PATH"] ?? "",
	);
}
