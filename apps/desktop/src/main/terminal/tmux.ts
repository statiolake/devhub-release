/**
 * DevHub's PTYs on one machine, each a window of one tmux session
 * (`docs/terminal-mode.md`, "The terminal: a PTY DevHub draws"). A PTY another
 * DevHub made is refused, never acted on: its id and owner are read in the
 * permit that acts on it.
 *
 * With the files beside it (`tmux*.ts`, `ptyWindows.ts`, `olderSessions.ts`,
 * `ownedSessions.ts`) and `pty/tmux/`, the only code that knows it is tmux: its
 * sockets, session names, markers and formats stop here.
 */

import { splitLines } from "../../model/lineDiff.js";
import { MAX_CELLS } from "../../ipc/terminal.js";
import { isId, type PtyId } from "../../model/ids.js";
import type { MachineId } from "../../model/machineId.js";
import { originValue } from "../../model/paneOrigin.js";
import { DEVHUB_VARIABLES } from "../cli/devhubLine.js";
import { saidAsQuit } from "../shell/lifecycle.js";
import { localRuntime } from "../runtime/registry.js";
import type { Runtime, TmuxProgram } from "../runtime/runtime.js";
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
	type ReportAnomaly,
	type StateNames,
	ptyGone,
} from "./ports.js";
import { failureText } from "../../model/failure.js";
import type { Reason } from "../../model/refusal.js";
import { captureWords, PANE_STATE_FIELDS } from "../pty/tmux/restore.js";
import { filledIn, outOfModes } from "../pty/tmux/input.js";
import {
	PTY_SESSION,
	PTY_SESSION_TARGET,
	sessionTarget,
} from "../pty/tmux/names.js";
import { machinePrefix, machineWhere } from "../../model/machineName.js";
import { joined } from "../../model/japaneseSpacing.js";
import { isNotAnothers, isOwnerId, refuseAnothers, toAdopt } from "./owner.js";
import { commandNameOfLine } from "./paneActivity.js";
import {
	historyLimitArgs,
	sessionEnvironmentRemoved,
} from "./serverEnvironment.js";
import {
	PTY_MARKED_FILTER,
	PTY_WINDOW_FORMAT,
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
	serverRuns,
} from "./serverLook.js";
import { envArguments, tmuxFormatText, resizeWindow } from "./tmuxWords.js";
import {
	TmuxClient,
	type AttachedClient,
	type TmuxOutput,
} from "./tmuxClient.js";
import { MachineProcesses, type TerminalJobs } from "./machineProcesses.js";
import { OneShotFiles } from "./oneShotFiles.js";
import { LaunchScripts } from "./launchScripts.js";
import { PaneTools } from "./paneTools.js";
import { TmuxServer, type ServerCalls } from "./tmuxServer.js";
import { containerTerminalText } from "./containerTerminal.js";
import { OlderSessions } from "./olderSessions.js";
import { OwnedSessions } from "./ownedSessions.js";
import { settingsPath } from "../../model/menuPath.js";
import { TMUX_OPTIONS, TMUX_SOCKET } from "../../model/settingsSections.js";
import {
	type PtyText,
	agentOfPty,
	isTerminal,
	type PtySpec,
} from "../pty/ptyServer.js";
import type { TextRange } from "../../model/paneCommands.js";
import { hasPtySession } from "./tmuxSessions.js";

const DEFAULT_TIMEOUT_MS = 3_000;

/**
 * A pane as it starts: with its title, or with none at all in place of the
 * host name tmux gives one. An empty title is one that has not spoken
 * (`LiveAgentSession.title`).
 */
const setPaneTitle = (target: string, title: string | undefined): string[] => [
	"select-pane",
	"-t",
	target,
	"-T",
	tmuxFormatText(title ?? ""),
];

export interface TmuxTerminalRuntimeOptions {
	readonly context: RuntimeLaunchContext;
	/** Unavailable disables the runtime. */
	readonly tmux: TmuxProgram;
	/**
	 * The version every server this runtime drives must be
	 * (`TmuxServer.ensureVersion`). Absent: any.
	 */
	readonly serverVersion?: string;
	/** `terminal.shell`; "": the machine's login shell. */
	readonly shell: () => string;
	/** The configured `runtimes.tmux_args`. Anything unsafe disables the runtime. */
	readonly tmuxArgs: readonly string[];
	/** The configured `runtimes.tmux_socket_name`. */
	readonly effectiveSocketName: string;
	/** This DevHub's id (`DevhubOwner`). */
	readonly owner: string;
	readonly named: () => StateNames;
	/**
	 * Where this machine's own `devhub` command is (`remoteCliBinDirectory`).
	 * Absent on the machine DevHub runs on (`PaneTools.path` says why).
	 */
	readonly paneBinDirectory?: string;
	readonly paneTools?: { readonly directory: string };
	/**
	 * For the clipboard tools on this machine (`clipboardShims.ts`). Absent on a
	 * host.
	 */
	readonly controlSocketPath?: string;
	readonly timeoutMs?: number;
	readonly scratchDirectory?: string;
	/**
	 * The machine tmux runs on. The runtime's, not a parameter of each command:
	 * every command in a queue has to reach the same server, and a `capture-pane`
	 * sent to another machine than the `list-sessions` that named the pane is a
	 * wrong answer, not a slower one.
	 */
	readonly host?: Runtime;
	/**
	 * What programs in a pane are told of the colour theme
	 * (`main/shell/themePublication.ts`), asked for each time it is stated.
	 */
	readonly themeEnvironment?: () => Readonly<Record<string, string>>;
	/** `docs/terminal-mode.md`, "How long the history is". */
	readonly historyLines: () => number;
	/**
	 * Names this DevHub's launch scripts on a machine other DevHubs may share
	 * (`remoteProfileTag`), so that the sweep of a crash's leftovers takes only
	 * its own. Absent: `local`.
	 */
	readonly launchTag?: string;
	/** The app's notices. Absent: the log. */
	readonly reportAnomaly?: ReportAnomaly;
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
	#fronts: ReadonlyMap<PtyId, TerminalFront> = new Map();
	readonly owner: string;
	private readonly context: RuntimeLaunchContext;
	private readonly tmux: TmuxProgram;
	private readonly shell: () => string;
	private readonly historyLines: () => number;
	readonly client: TmuxClient;
	private readonly processes: MachineProcesses;
	readonly server: TmuxServer;
	private readonly launches: LaunchScripts;
	private readonly older: OlderSessions;
	readonly owned: OwnedSessions;
	private readonly reportAnomaly: ReportAnomaly;
	private readonly host: Runtime;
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
						shown: `${settingsPath("Terminal", TMUX_OPTIONS)} に、DevHub が tmux に渡せない引数があるため、tmux を起動しません。そこから取り除いてください。`,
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
			panePath: (base) => this.paneTools.path(base),
			serverLost: (socket, command) => this.server.serverDied(socket, command),
		});
		this.processes = new MachineProcesses(this.client, this.timeoutMs);
		const files = new OneShotFiles({
			host: this.host,
			directory: options.scratchDirectory ?? tmpdir(),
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
			tag: options.launchTag ?? "local",
			client: this.client,
			timeoutMs: this.timeoutMs,
		});
	}

	get machine(): MachineId {
		return this.host.id;
	}

	get where(): string {
		return machineWhere(this.host.names);
	}

	/**
	 * A client has to run where the server is, so the ssh hop, where there is
	 * one, is in it.
	 */
	ptyPlan(launch: PtyLaunch): PtyPlan | undefined {
		return this.host.ptyPlan?.(launch);
	}

	get unavailableReason(): Reason | undefined {
		if (this.tmux.kind === "unavailable") return this.tmux.reason;
		if (!this.server.hasSocket) {
			return {
				message: `DevHub has no usable tmux socket name for the terminals${this.where}.`,
				shown: `${joined(machinePrefix(this.host.names), "ターミナルに")}使える tmux のソケット名がありません。${settingsPath("Terminal", TMUX_SOCKET)} を確かめてください。`,
			};
		}
		return undefined;
	}

	get adapterAvailable(): boolean {
		return this.unavailableReason === undefined;
	}

	/** What the machine's stream of its PTYs is opened with (`ptyPlan`). */
	streamClient(): AttachedClient {
		return this.client.attached(
			this.server.socket(),
			sessionTarget(PTY_SESSION),
		);
	}

	/**
	 * Tell a running server the colour theme and the history's length again. A
	 * pane made from now on is given the theme; a program already running has it
	 * from the theme file (`docs/window-and-pages.md`, "Terminal programs"). No
	 * server is started for this, and one that is not DevHub's is left alone.
	 */
	async publishSettings(cancel = new CancellationToken()): Promise<void> {
		if (!this.adapterAvailable) return;
		return this.server.operation(cancel, async (at) => {
			const seen = await lookAtServer(at);
			if (seen.kind === "foreign" || !serverRuns(seen.look)) return;
			await this.server.stateSettings(at, this.historyLines());
		});
	}

	/** One tmux client. No server is nothing on it, not a failure. */
	async ptyProcesses(cancel = new CancellationToken()): Promise<
		Pick<ServerLook, "clients" | "windows"> & {
			/** Absent when there is no server. */
			readonly serverPid: number | undefined;
		}
	> {
		return this.server.holding(cancel, async (at) => {
			const look = await this.server.look(at);
			const { clients, windows } = look;
			return {
				serverPid:
					look.serverPid === undefined ? undefined : Number(look.serverPid),
				clients,
				windows: this.notAnothers(windows),
			};
		});
	}

	// The PTY session, `devhub-pty`, is `window-size manual`: a window is the
	// size DevHub gives it, whatever client is attached.
	//
	// It is no one DevHub's: a host reached by two Macs, or a Mac with two
	// DevHubs on one server, has one, and each window says whose it is. It goes
	// when its last window does, and the next spawn makes it again.

	/**
	 * The window is made, marked and read back by one client queue, so it is
	 * never seen half-owned: with the look before it, two tmux clients for a
	 * server that is up.
	 */
	async ptySpawn(
		spec: PtySpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (!isId<PtyId>(spec.id)) throw portFailure("failed");
		// Before the pane: its PATH is stated as it is made.
		await this.paneTools.ensure();
		return this.server.operation(cancel, async (at) => {
			let seen = await this.server.look(at);
			if (!this.server.hasEnvironment(at.socket, seen.serverPid))
				seen = await this.server.ensureServer(at);
			await this.checkPtyRoot(spec.root);
			const agentId = agentOfPty(spec);
			if (
				seen.windows.some(
					(window) =>
						window.id === spec.id ||
						(agentId !== undefined && agentOfPty(window) === agentId),
				)
			) {
				throw portFailure("conflict", {
					technical: `The PTY ${spec.id}, or another of its Agent, is already there: DevHub never takes one over`,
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
					devhub: this.owner,
					workspaceId: spec.workspaceId,
					owner: spec.owner,
				}),
				...(isTerminal(spec) && spec.command === undefined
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
							...setWindowOption(
								target,
								PTY_CONTEXT_OPTION,
								containerTerminalText(spec.context),
							),
						]),
				...(spec.keepAfterExit
					? remainOnExit(target)
					: isTerminal(spec)
						? keptWhileStarting(
								target,
								// A container's shell is run by a command.
								spec.command === undefined || spec.context !== undefined,
							)
						: []),
				";",
				...setPaneTitle(target, spec.title),
				...(spec.size === undefined
					? []
					: [";", ...resizeWindow(target, spec.size)]),
			];
			// After the making and its marks, in the same queue: that it was made
			// (`created`), then every PTY window, to read it back from.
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
			// With each PTY: `docs/terminal-mode.md`, "How long the history is".
			const history = [...historyLimitArgs(this.historyLines()), ";"];
			const window = [
				...history,
				"new-window",
				"-d",
				"-t",
				PTY_SESSION_TARGET,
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
				const there = hasPtySession(seen.sessions);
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
			const made = ptyWindowsFrom(
				splitRecords(output.stdout).slice(1),
			).windows.find((window) => window.id === spec.id);
			if (made === undefined) throw shapeFailure("no PTY where one was made");
			if (made.devhub !== this.owner || made.workspaceId !== spec.workspaceId) {
				throw portFailure("conflict");
			}
		});
	}

	/** Run a PTY's command again in its window, which stays listed. */
	async ptyRespawn(
		spec: PtySpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (spec.command === undefined) throw portFailure("failed");
		const command = spec.command;
		await this.paneTools.ensure();
		await this.ptyOperation(spec.id, cancel, async (at, window, seen) => {
			if (window.workspaceId !== spec.workspaceId)
				throw portFailure("conflict");
			await this.checkPtyRoot(spec.root);
			// A restart can be the first pane this DevHub makes on a server an
			// earlier one started.
			if (!this.server.hasEnvironment(at.socket, seen.serverPid))
				await this.server.ensureServer(at.again());
			const environment = envArguments({
				...this.ptyEnvironment(spec),
				...command.env,
			});
			const launch = await this.launches.write(command);
			const target = window.pane;
			const taken = async (): Promise<boolean | undefined> => {
				const now = await this.standingWindow(at.again(), spec.id).catch(
					() => undefined,
				);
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
					...setWindowOption(target, PTY_KIND_OPTION, spec.owner.kind),
					";",
					...setPaneTitle(target, spec.title),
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
	 * Every PTY window this DevHub may act on. `jobs`: each terminal's with what
	 * it runs (`inFront`), which is read only when asked for.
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
			if (await this.older.takeIn(at, seen)) seen = await this.server.look(at);
			const windows = this.notAnothers(seen.windows);
			return jobs ? await this.inFront(windows, at) : windows;
		});
	}

	private notAnothers(windows: readonly PtyWindow[]): readonly PtyWindow[] {
		return windows.filter(({ devhub }) => isNotAnothers(devhub, this.owner));
	}

	/**
	 * What each terminal runs, and a container's what runs in the container, its
	 * name too.
	 *
	 * One that has written nothing and changed nothing since it was read twice is
	 * not read again: twice, because a program is started a moment after the line
	 * that starts it is echoed. So a quiet terminal costs nothing, and one at
	 * work two runs of `ps` for all of them, and one `docker exec` for each
	 * container's.
	 */
	private async inFront(
		windows: readonly PtyWindow[],
		at: ServerCalls,
	): Promise<readonly PtyWindow[]> {
		const terminals = windows.filter(
			(window): window is PtyWindow & { readonly pid: number } =>
				isTerminal(window) && window.pid !== undefined,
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
					here !== undefined && window.container !== undefined
						? await this.processes.containerJobs(window.container, at.cancel)
						: undefined;
				const mark = markOf(window);
				return [
					window.id,
					{
						mark,
						settled:
							known.get(window.id)?.mark === mark &&
							here !== undefined &&
							(window.container === undefined || inside !== undefined),
						...(here === undefined ? {} : { jobs: inside ?? here }),
						...(inside === undefined
							? {}
							: { command: commandNameOfLine(inside.argv) }),
					},
				] as const;
			}),
		);
		const fresh = new Map<PtyId, TerminalFront>(read);
		this.#fronts = new Map(
			terminals.flatMap(({ id }) => {
				const front = fresh.get(id) ?? known.get(id);
				return front === undefined ? [] : [[id, front] as const];
			}),
		);
		return windows.map((window) => {
			const front = fresh.get(window.id) ?? known.get(window.id);
			if (front === undefined || window.pid === undefined) return window;
			const { command, jobs } = front;
			return {
				...window,
				...(jobs === undefined ? {} : { jobs }),
				...(command === undefined ? {} : { command }),
			};
		});
	}

	/** Whoever's: what the sweep decides on. */
	async ptyWindowsAll(
		cancel = new CancellationToken(),
	): Promise<readonly PtyWindow[]> {
		return this.server.operation(cancel, async (at) => {
			return (await this.server.look(at)).windows;
		});
	}

	/** For a PTY window from before owners (the sweep's adopt). */
	async ptyAdoptWindow(
		id: PtyId,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.ptyOperation(id, cancel, async (at, window) => {
			if (!toAdopt(`PTY ${id}`, window.devhub, this.owner)) return;
			await at.must(setWindowOption(window.pane, PTY_OWNER_OPTION, this.owner));
		});
	}

	/**
	 * `sends`: commands, each with its target to be filled in (`PTY_TARGET`). The
	 * window's id and owner are read first, in the same held permit: a keystroke
	 * typed into the wrong program cannot be taken back.
	 */
	async ptySend(
		id: PtyId,
		sends: readonly (readonly string[])[],
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.ptyOperation(id, cancel, async (at, window) => {
			const target = window.pane;
			for (const words of sends) {
				await at.must([...outOfModes(target), ";", ...filledIn(words, target)]);
			}
		});
	}

	async ptyResize(
		id: PtyId,
		cols: number,
		rows: number,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (!(cols > 0 && rows > 0 && cols <= MAX_CELLS && rows <= MAX_CELLS))
			throw portFailure("failed");
		await this.ptyOperation(id, cancel, async (at, window) => {
			await at.must(
				resizeWindow(window.pane, {
					cols: Math.floor(cols),
					rows: Math.floor(rows),
				}),
			);
		});
	}

	async ptyWindow(
		id: PtyId,
		cancel = new CancellationToken(),
	): Promise<PtyWindow> {
		return this.ptyOperation(id, cancel, (_at, window) =>
			Promise.resolve(window),
		);
	}

	/**
	 * One whose program ends meanwhile is no failure: what that had started is
	 * stopped all the same.
	 */
	async ptyKill(id: PtyId, cancel = new CancellationToken()): Promise<void> {
		if (!isId<PtyId>(id)) throw portFailure("failed");
		return this.server.operation(cancel, (at) => this.ptyEnd(at, id));
	}

	/** `ptyKill` on the socket of `at`, inside a permit already held (a socket change). */
	async ptyEnd(at: ServerCalls, id: PtyId): Promise<void> {
		const standing = () => this.standingWindow(at, id);
		const window = await standing();
		if (window === undefined) return;
		refuseAnothers(`PTY ${id}`, window.devhub, this.owner);
		// A kept PTY whose program has ended has no process to read a
		// tree from: its pane is all there is to end.
		const { pid } = window;
		const tree =
			pid !== undefined
				? await this.processes
						.tree([pid], id, at.cancel)
						.catch(async (failure: unknown) => {
							if ((await standing()) === undefined) return [];
							throw failure;
						})
				: [];
		const recheck = await standing();
		if (recheck !== undefined) {
			if (recheck.pane !== window.pane) throw portFailure("conflict");
			// The window: what another client split off in it carries the PTY's id
			// too, and would stand as the PTY that was ended.
			const output = await at.run(["kill-window", "-t", recheck.pane]);
			if (!output.success && (await standing()) !== undefined)
				throw output.refusal();
		}
		await this.processes.reap(tree, at.cancel);
	}

	async ptySnapshot(
		id: PtyId,
		cancel = new CancellationToken(),
	): Promise<{
		readonly fields: readonly string[];
		readonly lines: readonly string[];
	}> {
		return this.ptyOperation(id, cancel, async (at, window) => {
			const state = await at.must([
				"display-message",
				"-p",
				"-t",
				window.pane,
				PANE_STATE_FIELDS.join(FIELD_SEPARATOR),
			]);
			const fields =
				parseCapture(state.stdout).split("\n")[0]?.split(FIELD_SEPARATOR) ?? [];
			const capture = await at.must(captureWords(window.pane, fields));
			const lines = splitLines(parseCapture(capture.stdout));
			return { fields, lines };
		});
	}

	async ptyText(
		id: PtyId,
		range: TextRange,
		styled: boolean,
		cancel = new CancellationToken(),
	): Promise<PtyText> {
		return this.ptyOperation(id, cancel, async (at, window) => {
			const capture = await at.must([
				"capture-pane",
				"-p",
				"-J",
				...(styled ? ["-e"] : []),
				"-t",
				window.pane,
				...(range.kind === "screen"
					? []
					: range.kind === "all"
						? ["-S", "-"]
						: ["-S", String(-Math.max(1, Math.floor(range.lines)))]),
			]);
			return { screen: parseCapture(capture.stdout), title: window.title };
		});
	}

	async ptySignal(
		id: PtyId,
		signal: string,
		cancel = new CancellationToken(),
	): Promise<void> {
		const window = await this.ptyWindow(id, cancel);
		if (window.pid === undefined)
			throw portFailure("failed", {
				reason: {
					message: `PTY ${id}'s program has ended`,
					shown: "このターミナルのプログラムはもう終了しています。",
				},
			});
		await this.processes.signalForeground(window.pid, signal, cancel);
	}

	private async ptyOperation<T>(
		id: PtyId,
		cancel: CancellationToken,
		work: (at: ServerCalls, window: PtyWindow, seen: ServerLook) => Promise<T>,
	): Promise<T> {
		if (!isId<PtyId>(id)) throw portFailure("failed");
		return this.server.operation(cancel, async (at) => {
			const seen = await this.server.look(at);
			const window = seen.windows.find((one) => one.id === id);
			if (window === undefined) throw ptyGone(id);
			refuseAnothers(`PTY ${id}`, window.devhub, this.owner);
			return work(at, window, seen);
		});
	}

	private async standingWindow(
		at: ServerCalls,
		id: PtyId,
	): Promise<PtyWindow | undefined> {
		const { windows } = await this.server.look(at);
		return windows.find((window) => window.id === id);
	}

	/** After a failed spawn: whether its window, and so its script, is there. */
	private async ptyTaken(
		at: ServerCalls,
		id: PtyId,
	): Promise<boolean | undefined> {
		try {
			return (await this.standingWindow(at.again(), id)) !== undefined;
		} catch (failure: unknown) {
			// A start in flight as the shutdown lets go of the runtimes fails on
			// that, and so does this look after it (`shell/lifecycle.ts`). Before
			// that, not knowing is a failure.
			const said = `after a failed start, DevHub could not read whether PTY ${id} is there${this.where}: ${failureText(failure)}`;
			if (!saidAsQuit(said)) console.error(`[devhub] ${said}`);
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
	 * Which pane a `devhub` runs in is not one of its variables: it is the PTY
	 * whose terminal is its controlling one.
	 */
	private ptyEnvironment(spec: PtySpec): Record<string, string> {
		return {
			[DEVHUB_VARIABLES.origin]: originValue({
				machine: this.machine,
				workspaceId: spec.workspaceId,
				agentId: agentOfPty(spec),
			}),
			...this.paneTools.environment(),
		};
	}
}
