/**
 * DevHub's PTYs on one machine, each a window of one tmux session.
 *
 * Why tmux at all: a terminal must survive the app. The shell runs in the
 * tmux server, and what DevHub shows is a client of it. Closing a window, or
 * quitting DevHub, ends clients, never the server, so the same shell, with
 * its scrollback and its running command, is there on the next launch.
 *
 * With the files beside it (`tmux*.ts`, `ptyWindows.ts`, `olderSessions.ts`,
 * `ownedSessions.ts`) and `pty/tmux/`, the only code that knows it is tmux:
 * its sockets, session names, markers and formats stop here.
 *
 * - One command, run and its refusal read: `tmuxClient.ts`.
 * - The server on the socket, and the permit an operation holds:
 *   `tmuxServer.ts`. A server without DevHub's marker is refused.
 * - The PTYs, made, read, written to and ended: here. A PTY another DevHub
 *   made is refused, never acted on: its id and owner are read in the permit
 *   that acts on it.
 * - The sessions an earlier DevHub made: taken in by `olderSessions.ts`, and
 *   counted and ended by `ownedSessions.ts`.
 */

import type { MachineId } from "../../model/machineId.js";
import { originValue } from "../../model/paneOrigin.js";
import { DEVHUB_VARIABLES } from "../cli/devhubLine.js";
import { runtimesLetGo } from "../shell/lifecycle.js";
import { localRuntime } from "../runtime/registry.js";
import type { Runtime } from "../runtime/runtime.js";
import type { PtyLaunch, PtyPlan } from "./pty.js";
import { tmpdir } from "node:os";
import {
	FIELD_SEPARATOR,
	parseCapture,
	shapeFailure,
	splitRecords,
} from "./command.js";
import {
	isSafeTmuxArgument,
	isValidSocketName,
} from "../../model/configTables/runtimes.js";
import {
	CancellationToken,
	portFailure,
	socketName,
	type RuntimeLaunchContext,
	type StateNames,
} from "./ports.js";
import { failureText } from "../../model/failure.js";
import type { Reason } from "../../model/refusal.js";
import { captureWords, PANE_STATE_FIELDS } from "../pty/tmux/restore.js";
import { PTY_TARGET } from "../pty/tmux/input.js";
import { PTY_SESSION } from "../pty/tmux/names.js";
import { machinePrefix, machineWhere } from "../../model/machineName.js";
import { joined } from "../../model/japaneseSpacing.js";
import { isNotAnothers, isOwnerId, refuseAnothers, toAdopt } from "./owner.js";
import { commandName } from "./paneActivity.js";
import {
	historyLimitArgs,
	sessionEnvironmentRemoved,
} from "./serverEnvironment.js";
import {
	PTY_MARKED_FILTER,
	PTY_WINDOW_FORMAT,
	type PtyWindowSpec,
	isPtyWindowId,
	ptyWindowTarget,
	ptyWindowMarks,
	setWindowOption,
	LOGIN_SHELL,
	PTY_SHELL_OPTION,
	PTY_CONTEXT_OPTION,
	keptWhileStarting,
	ptySessionSetup,
	remainOnExit,
	ptyWindowsFrom,
	PTY_KIND_OPTION,
	type PtyWindow,
	PTY_OWNER_OPTION,
} from "./ptyWindows.js";
import {
	LISTED_RECORD,
	lookAtServer,
	SAY_LISTED,
	type ServerLook,
} from "./serverLook.js";
import { envArguments, tmuxFormatText } from "./tmuxWords.js";
import {
	type RuntimeExecutable,
	TmuxClient,
	type AttachedClient,
	type TmuxOutput,
} from "./tmuxClient.js";
import { MachineProcesses, type TerminalJobs } from "./machineProcesses.js";
import { OneShotFiles } from "./oneShotFiles.js";
import { LaunchScripts } from "./launchScripts.js";
import { PaneTools } from "./paneTools.js";
import { TmuxServer, type ServerCalls } from "./tmuxServer.js";
import { OlderSessions } from "./olderSessions.js";
import { OwnedSessions } from "./ownedSessions.js";
import { SETTINGS_SECTION_NAMES } from "../../model/settingsSections.js";

const DEFAULT_TIMEOUT_MS = 3_000;

export interface TmuxTerminalRuntimeOptions {
	readonly context: RuntimeLaunchContext;
	/** DevHub's own tmux on that machine (`Runtime.tmuxProgram`); unavailable disables the runtime. */
	readonly tmux: RuntimeExecutable;
	/**
	 * What that particular tmux needs in its environment in order to be itself.
	 *
	 * A tmux DevHub shipped to a host carries its own compiled terminfo, because
	 * a statically linked ncurses has the code and no database and a bare
	 * appliance has no database either; `TERMINFO` is how it is told to read the
	 * one that travelled with it. It belongs to the executable and not to the
	 * context: another machine's tmux would need something else, which is
	 * exactly why it arrives beside the path rather than in the shared
	 * launch environment.
	 */
	readonly tmuxEnvironment?: Readonly<Record<string, string>>;
	/**
	 * The tmux version every server this runtime drives must be: the one it
	 * runs (`product.json`'s `tmuxVersion`), up to the fixes DevHub's build
	 * carries (`tmuxRelease`). A running server of another release — one an
	 * older DevHub started with the tmux on the PATH — is refused, never
	 * driven and never stopped (`TmuxServer.ensureVersion`). Absent: any.
	 */
	readonly serverVersion?: string;
	/**
	 * The shell a terminal runs (`terminal.shell`), asked as each is started;
	 * "": the machine's login shell.
	 */
	readonly shell: () => string;
	/** The configured `runtimes.tmux_args`. Anything unsafe disables the runtime. */
	readonly tmuxArgs: readonly string[];
	/** The configured `runtimes.tmux_socket_name`. */
	readonly effectiveSocketName: string;
	/**
	 * This DevHub's owner id (`DevHubOwner`), written on every session it
	 * makes (`OWNER_OPTION`): the sweep closes only sessions that carry it.
	 */
	readonly owner: string;
	/**
	 * What this DevHub's state names now: a session from before owners that
	 * carries one of its Workspaces is this DevHub's, taken in on the first
	 * listing (`ptyList`).
	 */
	readonly named: () => StateNames;
	/**
	 * The directory holding this machine's own `devhub` command, put in front
	 * of every pane's PATH.
	 *
	 * Absent on the machine DevHub runs on, where `devhub` is already on the
	 * person's PATH and is theirs. Present on every other one, where nothing
	 * on the PATH can reach DevHub at all — see `remoteCliBinDirectory`, which
	 * derives it from the machine's `$HOME` and this DevHub's socket, so it can
	 * be stated before the file it names has been written.
	 */
	readonly paneBinDirectory?: string;
	/**
	 * Where the pane tools go on this machine (`paneTools.ts`): DevHub's
	 * `tmux` and the clipboard tools. Once they have been written, the
	 * directory goes in front of every pane's PATH, before
	 * `paneBinDirectory`.
	 */
	readonly paneTools?: { readonly directory: string };
	/**
	 * The control socket DevHub answers on here, for the clipboard tools
	 * among the pane tools on this Mac (`clipboardShims.ts`). On a host
	 * they run the `devhub` in `paneBinDirectory`, which names its own.
	 */
	readonly controlSocketPath?: string;
	readonly timeoutMs?: number;
	/**
	 * Where the files tmux reads once are written (`oneShotFiles.ts`): the
	 * bootstrap config and each session's command. On the machine tmux runs
	 * on, and DevHub's own (`Runtime.scratchDirectory`).
	 */
	readonly scratchDirectory?: string;
	/**
	 * The machine tmux runs on.
	 *
	 * One tmux server per machine, and this adapter speaks to one of them. It
	 * is a constructor argument rather than a parameter of every command
	 * because every command in a queue has to reach the same server: a
	 * `capture-pane` sent to a different machine than the `list-sessions` that
	 * named the pane is not a slower answer, it is a wrong one.
	 */
	readonly host?: Runtime;
	/**
	 * What DevHub publishes about its colour theme to every program in a pane
	 * (`DEVHUB_THEME` and the rest, `main/shell/themePublication.ts`), asked
	 * for each time it is stated. It lives in the server's *global*
	 * environment and nowhere else: a pane created later inherits it, and a
	 * session-level copy would shadow the next change.
	 */
	readonly themeEnvironment?: () => Readonly<Record<string, string>>;
	/**
	 * Lines of history a PTY keeps (`[terminal] history_lines`). tmux holds
	 * the number, one for all the PTYs of a server, the open ones too: a view
	 * is given all the history, and keeps as much (`PtySnapshot.historyLimit`).
	 */
	readonly historyLines: () => number;
	/**
	 * What names this DevHub's launch scripts on a machine other DevHubs may
	 * share (`remoteProfileTag`): the sweep of a crash's leftovers takes only
	 * its own. Absent: `local`.
	 */
	readonly launchTag?: string;
	/**
	 * Where an anomaly nobody is waiting for goes — a file DevHub could not
	 * remove, a sweep that did not run: the app's notices. `what` names the
	 * work that failed as the person reads it, a noun (`errorWire`). Absent:
	 * the log.
	 */
	readonly reportAnomaly?: (failure: unknown, what: string) => void;
}

/** What a terminal ran in front when it was last read (`inFront`). */
interface TerminalFront {
	/** The terminal as it was then: while this holds, nothing was written. */
	readonly mark: string;
	/** It was read twice so. */
	readonly settled: boolean;
	readonly jobs?: TerminalJobs;
	/** A container's terminal: the name of what runs in the container. */
	readonly command?: string;
}

export class TmuxTerminalRuntime {
	#fronts: ReadonlyMap<string, TerminalFront> = new Map();
	/** This DevHub's owner id (`TmuxTerminalRuntimeOptions.owner`). */
	readonly owner: string;
	private readonly context: RuntimeLaunchContext;
	private readonly tmux: RuntimeExecutable;
	private readonly shell: () => string;
	private readonly historyLines: () => number;
	/** One tmux command on this machine, run. */
	readonly client: TmuxClient;
	private readonly processes: MachineProcesses;
	/** The server on the socket, and what is on it. */
	readonly server: TmuxServer;
	private readonly launches: LaunchScripts;
	private readonly older: OlderSessions;
	/** The sessions here that DevHub made, for the sweep and a socket change. */
	readonly owned: OwnedSessions;
	private readonly reportAnomaly: (failure: unknown, what: string) => void;
	private readonly host: Runtime;
	/** What is in front of a pane's PATH here. */
	readonly paneTools: PaneTools;
	readonly timeoutMs: number;

	constructor(options: TmuxTerminalRuntimeOptions) {
		if (!isOwnerId(options.owner))
			throw new Error(`not an owner id: ${options.owner}`);
		this.owner = options.owner;
		this.context = options.context;
		// One unsafe argument disables the adapter rather than being filtered
		// out of it: a config that asked for something DevHub will not do must
		// not be silently reinterpreted as one that did not ask.
		const argumentsSafe = options.tmuxArgs.every(isSafeTmuxArgument);
		this.tmux = argumentsSafe
			? options.tmux
			: {
					kind: "unavailable",
					reason: {
						message:
							"DevHub will not run tmux with the configured tmux_args: one of them is not an argument DevHub passes on.",
						shown: `設定ウインドウの「${SETTINGS_SECTION_NAMES.Terminal}」の「オプション」に、DevHub が tmux に渡せない引数があるため、tmux を起動しません。そこから取り除いてください。`,
					},
				};

		this.shell = options.shell;
		this.historyLines = options.historyLines;
		this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		this.host = options.host ?? localRuntime();
		this.reportAnomaly =
			options.reportAnomaly ??
			((failure, what) =>
				console.error(`[devhub] ${what}: ${failureText(failure)}`));
		this.paneTools = new PaneTools({
			host: this.host,
			tools: this.tmux.kind === "unavailable" ? undefined : options.paneTools,
			binDirectory: options.paneBinDirectory,
			controlSocketPath: options.controlSocketPath,
			userZdotdir: this.context.environment["ZDOTDIR"],
		});

		this.client = new TmuxClient({
			host: this.host,
			tmux: this.tmux,
			args: argumentsSafe ? options.tmuxArgs : [],
			home: this.context.home,
			environment: this.context.environment,
			ownEnvironment: options.tmuxEnvironment ?? {},
			panePath: (base) => this.paneTools.path(base),
			serverLost: (socket, command) => this.server.serverDied(socket, command),
		});
		this.processes = new MachineProcesses(this.client, this.timeoutMs);
		const directory = options.scratchDirectory ?? tmpdir();
		const files = new OneShotFiles({
			host: this.host,
			directory,
			reportAnomaly: this.reportAnomaly,
		});
		this.server = new TmuxServer({
			client: this.client,
			files,
			host: this.host,
			socket: isValidSocketName(options.effectiveSocketName)
				? socketName(options.effectiveSocketName)
				: undefined,
			timeoutMs: this.timeoutMs,
			version: options.serverVersion,
			themeEnvironment: options.themeEnvironment ?? (() => ({})),
			reportAnomaly: this.reportAnomaly,
		});
		this.older = new OlderSessions({
			server: this.server,
			host: this.host,
			owner: this.owner,
			home: this.context.home,
			named: options.named,
			reportAnomaly: this.reportAnomaly,
		});
		this.owned = new OwnedSessions({
			client: this.client,
			server: this.server,
			owner: this.owner,
			home: this.context.home,
			available: () => this.adapterAvailable,
			ptys: this,
		});
		this.launches = new LaunchScripts({
			shell: this.shell,
			files,
			directory,
			tag: options.launchTag ?? "local",
			client: this.client,
			timeoutMs: this.timeoutMs,
			host: this.host,
			reportAnomaly: this.reportAnomaly,
		});
	}

	/** Which machine this adapter's tmux server is on. */
	get machine(): MachineId {
		return this.host.id;
	}

	/** For a log's sentence: which machine, after what is there. */
	get where(): string {
		return machineWhere(this.host.names);
	}

	/**
	 * What a client of this server is started as, said for the pty host to
	 * start (`Runtime.ptyPlan`): the client has to run where the server is — a
	 * `tmux -L devhub attach` on this Mac reaches nothing across a network —
	 * so the ssh hop, where there is one, is that runtime's business and not
	 * the attachment logic's.
	 */
	ptyPlan(launch: PtyLaunch): PtyPlan | undefined {
		return this.host.ptyPlan?.(launch);
	}

	/**
	 * Why this machine has no usable tmux, or nothing when it has one. A
	 * caller that has to tell somebody asks for this; one that only needs to
	 * know whether asks for `adapterAvailable`.
	 */
	get unavailableReason(): Reason | undefined {
		if (this.tmux.kind === "unavailable") return this.tmux.reason;
		if (!this.server.hasSocket) {
			return {
				message: `DevHub has no usable tmux socket name for the terminals${this.where}.`,
				shown: `${joined(machinePrefix(this.host.names), "ターミナルに")}使える tmux のソケット名がありません。設定ウインドウの「${SETTINGS_SECTION_NAMES.Terminal}」の「ソケット」を確かめてください。`,
			};
		}
		return undefined;
	}

	/** True when a tmux executable and a usable socket name are both present. */
	get adapterAvailable(): boolean {
		return this.unavailableReason === undefined;
	}

	/**
	 * What the machine's stream of its PTYs is opened with (`ptyPlan`): a
	 * client attached to the session every PTY is in, wherever it is drawn.
	 */
	streamClient(): AttachedClient {
		return this.client.attached(this.server.socket(), `=${PTY_SESSION}`);
	}

	// Each operation below holds the server's permit (`TmuxServer.operation`).

	/**
	 * Say the colour theme and the history's length again to a server that is
	 * running, after either changed.
	 *
	 * The theme is `set-environment -g`, so every pane made from now on — in
	 * any session — inherits it. Programs already running keep the environment
	 * they started with; the theme file is
	 * how those learn (`docs/window-and-pages.md`, Terminal programs). The
	 * history's length is every open PTY's at once: one that has more lines
	 * than a lowered one lets go of the oldest.
	 *
	 * No server is started for this, and one that is not DevHub's is left
	 * alone.
	 */
	async publishSettings(cancel = new CancellationToken()): Promise<void> {
		if (!this.adapterAvailable) return;
		return this.server.operation(cancel, async (at) => {
			const seen = await lookAtServer(at);
			if (seen === "wrong" || seen.serverPid === "") return;
			await this.server.stateSettings(at, this.historyLines());
		});
	}

	/**
	 * The server's pid, every client's, and this DevHub's PTY windows, in
	 * one tmux client — what the Task Manager attributes processes by.
	 *
	 * No server is nothing on it, not a failure.
	 */
	async ptyProcesses(cancel = new CancellationToken()): Promise<{
		/** The server's own pid; absent when there is no server. */
		readonly serverPid: number | undefined;
		readonly clients: readonly number[];
		readonly windows: readonly PtyWindow[];
	}> {
		return this.server.holding(cancel, async (at) => {
			const { serverPid, clients, windows } = await this.server.look(at);
			return {
				serverPid: serverPid === "" ? undefined : Number(serverPid),
				clients,
				windows: windows.filter((window) =>
					isNotAnothers(window.owner, this.owner),
				),
			};
		});
	}

	// --- The PTY session (`devhub-pty`) -------------------------------------
	//
	// Every PTY behind the PTY server (`pty/ptyServer.ts`) is one window of
	// one session per server, `devhub-pty`, named by DevHub's id for it and
	// carrying that id, its owner, its Workspace and its kind as window
	// options (`PTY_WINDOW_OPTIONS`). The session is `window-size manual`:
	// a window is the size DevHub gives it, whatever client is attached, and
	// each is drawn on its own (`pty/tmux/machineStream.ts`). tmux has no say
	// in where anything is drawn, and no window's layout is ever split.
	//
	// The session is no DevHub's: a host reached by two Macs, or a Mac with
	// two DevHubs on one server, has one, and each window says whose it is.
	// It goes when its last window does and is made again by the next spawn.

	/**
	 * Start one PTY: its window, made, marked and read back by one client
	 * queue (so it is never seen half-owned), after one look at the server
	 * (`TmuxServer.look`). Two tmux clients for a server that is up.
	 */
	async ptySpawn(
		spec: PtyWindowSpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (!isPtyWindowId(spec.id)) throw portFailure("failed");
		// Before the pane: its PATH is stated as it is made.
		await this.paneTools.ensure();
		return this.server.operation(cancel, async (at) => {
			// One look says everything the start is decided on: the server is
			// DevHub's (its marker), no PTY has this id, and whether the
			// session is there. A server not up, or one this DevHub has not
			// stated its environment to, is brought up first (`ensureServer`).
			let seen = await this.server.look(at);
			if (!this.server.hasEnvironment(at.socket, seen.serverPid))
				seen = await this.server.ensureServer(at);
			await this.checkPtyRoot(spec.root);
			if (seen.windows.some((window) => window.id === spec.id)) {
				throw portFailure("conflict", {
					technical: `A PTY ${spec.id} is already there: DevHub never takes one over by its id`,
				});
			}
			const variables = {
				...this.ptyEnvironment(spec),
				...(spec.command === undefined ? spec.env : spec.command.env),
			};
			const environment = envArguments(variables);
			const launch = await this.launches.write(spec.command);
			const program = ["--", ...launch.argv];
			const target = ptyWindowTarget(spec.id);
			const marks = [
				...ptyWindowMarks(target, {
					id: spec.id,
					owner: this.owner,
					workspaceId: spec.workspaceId,
					kind: spec.kind,
				}),
				// A terminal started as the person's shell: that shell is
				// what runs in front while nothing else does.
				...(spec.kind === "terminal" && spec.command === undefined
					? [
							";",
							...setWindowOption(
								target,
								PTY_SHELL_OPTION,
								this.shell() || LOGIN_SHELL,
							),
						]
					: []),
				...(spec.context === undefined
					? []
					: [
							";",
							...setWindowOption(target, PTY_CONTEXT_OPTION, spec.context),
						]),
				...(spec.keepAfterExit
					? remainOnExit(target)
					: spec.kind === "terminal"
						? keptWhileStarting(
								target,
								// A container's shell is run by a command.
								spec.command === undefined || spec.context === "container",
							)
						: []),
				// An Agent's pane starts with no title at all, in place of the
				// host name tmux gives one: an empty title is one that has not
				// spoken (`LiveAgentSession.title`). A terminal given one
				// starts with it.
				";",
				"select-pane",
				"-t",
				target,
				"-T",
				tmuxFormatText(spec.title ?? ""),
				...(spec.size === undefined
					? []
					: [
							";",
							"resize-window",
							"-t",
							target,
							"-x",
							String(spec.size.cols),
							"-y",
							String(spec.size.rows),
						]),
			];
			// After the making and its marks, in the same queue: that it was
			// made (`created`), then every PTY window, to read it back from.
			const readBack = [
				";",
				...SAY_LISTED,
				";",
				"list-panes",
				"-a",
				"-f",
				PTY_MARKED_FILTER,
				"-F",
				PTY_WINDOW_FORMAT,
			];
			// Said with each: a server an earlier DevHub started, and one that
			// did not answer when the setting changed, have it from here.
			const history = [...historyLimitArgs(this.historyLines()), ";"];
			const window = [
				...history,
				"new-window",
				"-d",
				"-t",
				`=${PTY_SESSION}:`,
				"-n",
				spec.id,
				"-c",
				tmuxFormatText(spec.root),
				...environment,
				...program,
				...marks,
				...readBack,
			];
			const session = [
				...history,
				"new-session",
				"-d",
				"-s",
				PTY_SESSION,
				"-n",
				spec.id,
				"-c",
				tmuxFormatText(spec.root),
				...environment,
				...program,
				...ptySessionSetup(this.context.home),
				...sessionEnvironmentRemoved(Object.keys(variables)),
				...marks,
				...readBack,
			];
			let output: TmuxOutput;
			// Whether the queue got past the making: nothing before the
			// record prints, so it is the first, or not there.
			const created = () => splitRecords(output.stdout)[0] === LISTED_RECORD;
			try {
				const there = seen.sessions.some(
					(session) => session.name === PTY_SESSION,
				);
				output = await at.run(there ? window : session);
				// Another DevHub made the session between the look and the
				// create: the window goes into the one it made.
				if (
					!output.success &&
					!there &&
					/duplicate session/u.test(output.stderr.toString("utf8"))
				) {
					output = await at.run(window);
				}
			} catch (failure: unknown) {
				await this.launches.settle(launch, await this.ptyTaken(at, spec.id));
				throw failure;
			}
			if (!created()) {
				await this.launches.settle(launch, await this.ptyTaken(at, spec.id));
				if (output.success) throw shapeFailure("no record of the PTY's making");
				throw output.refusal();
			}
			// Read back in the queue that made it: tmux takes in a program's end
			// after the queue, so one that ended at once is still there.
			const made = ptyWindowsFrom(splitRecords(output.stdout).slice(1)).find(
				(window) => window.id === spec.id,
			);
			if (made === undefined) throw shapeFailure("no PTY where one was made");
			if (made.owner !== this.owner || made.workspaceId !== spec.workspaceId) {
				throw portFailure("conflict");
			}
		});
	}

	/** Run a PTY's command again in its window, which stays listed. */
	async ptyRespawn(
		spec: PtyWindowSpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (spec.command === undefined) throw portFailure("failed");
		const command = spec.command;
		// Before the program: its PATH is stated as it is started.
		await this.paneTools.ensure();
		await this.ptyOperation(spec.id, cancel, async (at, window, seen) => {
			if (window.workspaceId !== spec.workspaceId)
				throw portFailure("conflict");
			await this.checkPtyRoot(spec.root);
			// A restart can be the first pane this DevHub makes on a server an
			// earlier DevHub started: the server is told this DevHub's
			// environment first, as for a spawn (`stateServerEnvironment`).
			if (!this.server.hasEnvironment(at.socket, seen.serverPid))
				await this.server.ensureServer(at.again());
			const environment = envArguments({
				...this.ptyEnvironment(spec),
				...command.env,
			});
			const launch = await this.launches.write(command);
			const target = ptyWindowTarget(spec.id);
			const taken = async (): Promise<boolean | undefined> => {
				const now = (
					await this.server.look(at.again()).catch(() => undefined)
				)?.windows.find((one) => one.id === spec.id);
				return now === undefined ? undefined : now.pid !== window.pid;
			};
			let output: TmuxOutput;
			try {
				output = await at.run([
					"respawn-pane",
					"-k",
					"-t",
					target,
					"-c",
					tmuxFormatText(spec.root),
					...environment,
					"--",
					...launch.argv,
					";",
					...setWindowOption(target, PTY_KIND_OPTION, spec.kind),
					";",
					"select-pane",
					"-t",
					target,
					"-T",
					tmuxFormatText(spec.title ?? ""),
				]);
			} catch (failure: unknown) {
				await this.launches.settle(launch, await taken());
				throw failure;
			}
			if (!output.success) {
				await this.launches.settle(launch, await taken());
				throw output.refusal();
			}
		});
	}

	/**
	 * Every PTY window this DevHub may act on (its own, and those from
	 * before owners), from one client queue.
	 * A window from the session an Agent had before `devhub-pty` that this
	 * DevHub made is moved in first (`olderSessions.ts`), its program running on.
	 * What each terminal runs (`jobs`) is read only when `jobs` asks for it
	 * (`inFront`).
	 */
	async ptyList(
		cancel = new CancellationToken(),
		jobs = false,
	): Promise<readonly PtyWindow[]> {
		return this.server.operation(cancel, async (at) => {
			let seen = await this.server.look(at);
			// What is this DevHub's and not yet in `devhub-pty` is taken in
			// here, on the listing every reading starts from, so nothing reads
			// such a session as gone first.
			if (await this.older.takeIn(at, seen.sessions))
				seen = await this.server.look(at);
			const windows = seen.windows.filter((window) =>
				isNotAnothers(window.owner, this.owner),
			);
			return jobs ? await this.inFront(windows, at) : windows;
		});
	}

	/**
	 * The windows, each terminal with what it runs (`TerminalJobs`); a
	 * container's terminal with what runs in the container, its name too.
	 *
	 * One that has written nothing and changed nothing since it was read twice
	 * is not read again: twice, because a program is started a moment after
	 * the line that starts it is echoed. So a quiet terminal costs nothing, and
	 * one at work two runs of `ps` for all of them, and one `docker exec` for
	 * each container's.
	 */
	private async inFront(
		windows: readonly PtyWindow[],
		at: ServerCalls,
	): Promise<readonly PtyWindow[]> {
		const terminals = windows.filter(
			(window) => window.kind === "terminal" && window.exited === undefined,
		);
		const markOf = (window: PtyWindow) =>
			[window.pid, window.command, window.written, window.activity].join(" ");
		const known = this.#fronts;
		const stale = terminals.filter((window) => {
			const front = known.get(window.id);
			return front?.mark !== markOf(window) || !front.settled;
		});
		const seen =
			stale.length === 0
				? new Map<number, TerminalJobs>()
				: await this.processes.jobs(
						stale.map((window) => window.pid),
						at.cancel,
						at.deadline,
					);
		const read = await Promise.all(
			stale.map(async (window) => {
				const here = seen.get(window.pid);
				const inside =
					here !== undefined && window.context === "container"
						? await this.processes.containerJobs(here.argv, at.cancel)
						: undefined;
				const mark = markOf(window);
				return [
					window.id,
					{
						mark,
						settled:
							known.get(window.id)?.mark === mark &&
							here !== undefined &&
							(window.context === undefined || inside !== undefined),
						...(here === undefined ? {} : { jobs: inside ?? here }),
						...(inside === undefined
							? {}
							: { command: commandName(inside.argv.split(/\s/u, 1)[0] ?? "") }),
					},
				] as const;
			}),
		);
		const fresh = new Map<string, TerminalFront>(read);
		// Only what is listed is kept: a terminal that has gone is forgotten.
		this.#fronts = new Map(
			terminals.flatMap(({ id }) => {
				const front = fresh.get(id) ?? known.get(id);
				return front === undefined ? [] : [[id, front] as const];
			}),
		);
		return windows.map((window) => {
			const front = fresh.get(window.id) ?? known.get(window.id);
			if (front === undefined || window.exited !== undefined) return window;
			const { command, jobs } = front;
			return {
				...window,
				...(jobs === undefined ? {} : { jobs }),
				...(command === undefined ? {} : { command }),
			};
		});
	}

	/**
	 * Every PTY window on the server, whoever's: what the sweep decides on
	 * (`sessionSweep.ts`), as `markedSessions` is for sessions.
	 */
	async ptyWindowsAll(
		cancel = new CancellationToken(),
	): Promise<readonly PtyWindow[]> {
		return this.server.operation(cancel, async (at) => {
			return (await this.server.look(at)).windows;
		});
	}

	/** Give a PTY window from before owners this DevHub's id (the sweep's adopt). */
	async ptyAdoptWindow(
		id: string,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.ptyOperation(id, cancel, async (at, window) => {
			if (!toAdopt(`PTY ${id}`, window.owner, this.owner)) return;
			const output = await at.run(
				setWindowOption(ptyWindowTarget(id), PTY_OWNER_OPTION, this.owner),
			);
			if (!output.success) throw output.refusal();
		});
	}

	/**
	 * Send to a PTY: `sends` are the commands, each a `send-keys` or buffer
	 * command whose target is filled in here (`PTY_TARGET`). The window's id and
	 * owner are read first, in the same held permit: a keystroke typed into
	 * the wrong program cannot be taken back.
	 */
	async ptySend(
		id: string,
		sends: readonly (readonly string[])[],
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.ptyOperation(id, cancel, async (at, window) => {
			const target = window.pane;
			for (const words of sends) {
				const filled = words.map((word) =>
					word === PTY_TARGET ? target : word,
				);
				const sent = await at.run(filled);
				if (!sent.success) throw sent.refusal();
			}
		});
	}

	async ptyResize(
		id: string,
		cols: number,
		rows: number,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (!(cols > 0 && rows > 0 && cols <= 10_000 && rows <= 10_000))
			throw portFailure("failed");
		await this.ptyOperation(id, cancel, async (at, window) => {
			const output = await at.run([
				"resize-window",
				"-t",
				window.pane,
				"-x",
				String(Math.floor(cols)),
				"-y",
				String(Math.floor(rows)),
			]);
			if (!output.success) throw output.refusal();
		});
	}

	/** The window's program, as the listing reads it (its pid, its size). */
	async ptyWindow(
		id: string,
		cancel = new CancellationToken(),
	): Promise<PtyWindow> {
		return this.ptyOperation(id, cancel, (_at, window) =>
			Promise.resolve(window),
		);
	}

	/**
	 * End one PTY and everything its program started (`processTree.ts`): a
	 * background job in a group of its own does not get tmux's hang-up. One
	 * already gone is not a failure, nor one whose program ends meanwhile:
	 * what it had started is stopped all the same. One by that id that is
	 * another DevHub's is a conflict. The window is read again just before
	 * the kill.
	 */
	async ptyKill(id: string, cancel = new CancellationToken()): Promise<void> {
		if (!isPtyWindowId(id)) throw portFailure("failed");
		return this.server.operation(cancel, async (at) => {
			const standing = async () =>
				(await this.server.look(at)).windows.find((one) => one.id === id);
			const window = await standing();
			if (window === undefined) return;
			refuseAnothers(`PTY ${id}`, window.owner, this.owner);
			// A kept PTY whose program has ended has no process to read a
			// tree from: its pane is all there is to end.
			const tree =
				window.pid > 0 && window.exited === undefined
					? await this.processes
							.tree([window.pid], id, cancel)
							.catch(async (failure: unknown) => {
								if ((await standing()) === undefined) return [];
								throw failure;
							})
					: [];
			const recheck = await standing();
			if (recheck !== undefined) {
				if (recheck.pane !== window.pane) throw portFailure("conflict");
				const output = await at.run(["kill-pane", "-t", recheck.pane]);
				if (!output.success && (await standing()) !== undefined)
					throw output.refusal();
			}
			await this.processes.reap(tree, cancel);
		});
	}

	/** A PTY's whole state, for a fresh engine (`pty/tmux/restore.ts`). */
	async ptySnapshot(
		id: string,
		cancel = new CancellationToken(),
	): Promise<{
		readonly fields: readonly string[];
		readonly lines: readonly string[];
	}> {
		return this.ptyOperation(id, cancel, async (at, window) => {
			const state = await at.run([
				"display-message",
				"-p",
				"-t",
				window.pane,
				PANE_STATE_FIELDS.join(FIELD_SEPARATOR),
			]);
			if (!state.success) throw state.refusal();
			const fields =
				parseCapture(state.stdout).split("\n")[0]?.split(FIELD_SEPARATOR) ?? [];
			const capture = await at.run(captureWords(window.pane, fields));
			if (!capture.success) throw capture.refusal();
			const lines = parseCapture(capture.stdout).split("\n");
			if (lines.at(-1) === "") lines.pop();
			return { fields, lines };
		});
	}

	/**
	 * A PTY's screen, its last `lines` or all it has, wrapped lines joined:
	 * plain, or `styled` with the escape sequences that draw its colours;
	 * and its title.
	 */
	async ptyText(
		id: string,
		range: "screen" | "all" | { readonly lines: number },
		styled: boolean,
		cancel = new CancellationToken(),
	): Promise<{ readonly screen: string; readonly title: string }> {
		return this.ptyOperation(id, cancel, async (at, window) => {
			const capture = await at.run([
				"capture-pane",
				"-p",
				"-J",
				...(styled ? ["-e"] : []),
				"-t",
				window.pane,
				...(range === "screen"
					? []
					: range === "all"
						? ["-S", "-"]
						: ["-S", String(-Math.max(1, Math.floor(range.lines)))]),
			]);
			if (!capture.success) throw capture.refusal();
			return { screen: parseCapture(capture.stdout), title: window.title };
		});
	}

	/** The foreground process group of a PTY's terminal, sent `signal`. */
	async ptySignal(
		id: string,
		signal: string,
		cancel = new CancellationToken(),
	): Promise<void> {
		const window = await this.ptyWindow(id, cancel);
		if (window.exited !== undefined)
			throw portFailure("failed", {
				reason: {
					message: `PTY ${id}'s program has ended`,
					shown: "このターミナルのプログラムはもう終了しています。",
				},
			});
		await this.processes.signalForeground(window.pid, signal, cancel);
	}

	/**
	 * Hold the permit and act on one PTY window this DevHub may act on: its
	 * own, or one from before owners. Another DevHub's is a conflict.
	 */
	private async ptyOperation<T>(
		id: string,
		cancel: CancellationToken,
		work: (at: ServerCalls, window: PtyWindow, seen: ServerLook) => Promise<T>,
	): Promise<T> {
		if (!isPtyWindowId(id)) throw portFailure("failed");
		return this.server.operation(cancel, async (at) => {
			const seen = await this.server.look(at);
			const window = seen.windows.find((one) => one.id === id);
			if (window === undefined)
				throw portFailure("conflict", {
					reason: {
						message: `No PTY ${id} is running`,
						shown: "このターミナルはもう動いていません。",
					},
				});
			refuseAnothers(`PTY ${id}`, window.owner, this.owner);
			return work(at, window, seen);
		});
	}

	/** After a spawn that failed: whether its window, and so its script, is there. */
	private async ptyTaken(
		at: ServerCalls,
		id: string,
	): Promise<boolean | undefined> {
		try {
			const { windows } = await this.server.look(at.again());
			return windows.some((window) => window.id === id);
		} catch (failure: unknown) {
			// A start in flight as the shutdown lets go of the runtimes fails on
			// that, and so does this look after it (`shell/lifecycle.ts`): it is
			// the quit's, as `refuse` says a terminal request's. Before that, not
			// knowing is a failure.
			const said = `after a failed start, DevHub could not read whether PTY ${id} is there${this.where}: ${failureText(failure)}`;
			if (runtimesLetGo()) console.log(`[devhub] quit: ${said}`);
			else console.error(`[devhub] ${said}`);
			return undefined;
		}
	}

	private async checkPtyRoot(root: string): Promise<void> {
		if ((await this.host.stat(root)) !== "directory")
			throw portFailure("root_missing");
		let canonical: string;
		try {
			canonical = await this.host.realpath(root);
		} catch (failure: unknown) {
			throw portFailure("root_inaccessible", { cause: failure });
		}
		if (canonical !== root)
			throw portFailure("conflict", {
				technical: `A PTY was asked for at ${root}, which resolves to ${canonical}: its folder must be its canonical path`,
			});
	}

	/**
	 * A PTY's variables: where it is (`DEVHUB_ORIGIN`: an Agent's, or its
	 * Workspace's for a terminal pane). Which pane a `devhub` runs in is not
	 * one of them: it is the PTY whose terminal is its controlling one.
	 */
	private ptyEnvironment(spec: PtyWindowSpec): Record<string, string> {
		return {
			[DEVHUB_VARIABLES.origin]: originValue({
				machine: this.machine,
				workspaceId: spec.workspaceId,
				agentId: spec.kind === "terminal" ? undefined : spec.id,
			}),
			...this.paneTools.environment(),
		};
	}
}
