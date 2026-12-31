/**
 * A host behind OpenSSH, as a `Runtime`: one client process per operation,
 * multiplexed over one connection per host, and the opening of that.
 *
 * Killing the local client's process group is what a deadline *means* across a
 * network: the client dies, the channel closes, and the remote command gets its
 * `SIGHUP` from sshd.
 */

import { briefly } from "./briefly.js";
import { limitLength } from "../../model/amounts.js";
import { later } from "../../model/later.js";
import {
	failureSaying,
	isCancellation,
	failureText,
	NamedFailure,
} from "../../model/failure.js";
import { type MachineId, machineOfHost } from "../../model/machineId.js";
import { Buffer } from "node:buffer";
import { homedir } from "node:os";
import {
	childEnvironment,
	childEnvironmentMade,
} from "../shell/loginEnvironment.js";
import { StringDecoder } from "node:string_decoder";
import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import { privateDirectory } from "./privateDirectory.js";
import { RoundTrips } from "./roundTrips.js";
import type { CommandSpec } from "../terminal/childRun.js";
import { OperationDeadline, runBounded } from "../terminal/command.js";
import {
	CancellationToken,
	PortFailure,
	portFailure,
	isTimedOut,
	untilCancelled,
} from "../terminal/ports.js";
import { HUB_UNAVAILABLE, type HubRoute } from "../terminal/hubChild.js";
import {
	type PtyLaunch,
	openPty,
	type Pty,
	type PtyFactory,
	type PtyPlan,
} from "../terminal/pty.js";
import {
	REMOTE_REPOSITORY_FOCUS_REFRESH_MIN_INTERVAL_MS,
	remoteReconcileIntervalMs,
} from "./cadence.js";
import type { StreamLaunch } from "./byteStream.js";
import {
	HEAD_WATCH_POLL_MS,
	RemoteShellRuntime,
} from "./remoteShellRuntime.js";
import {
	PROBE_LIMITS,
	PROBE_TIMEOUT_MS,
	remoteScript,
	scriptRefusal,
} from "./remoteScript.js";
import type {
	ExecLimits,
	ExecRequest,
	ExecResult,
	LoopbackForward,
	Runtime,
	RuntimeCadence,
	RuntimeReading,
	StreamEnd,
	TerminalLauncher,
	TerminalLauncherSpec,
} from "./runtime.js";
import {
	silenceRefusal,
	type MachineSilence,
} from "../../model/machineSilence.js";
import type { HostTool, ToolDeliveries, ToolDelivery } from "./toolDelivery.js";
import { sshHelperEnvironment } from "./bundledSsh.js";
import {
	controlDirectorySwept,
	controlStamp,
	isClientSpawnFailure,
	sshClientGone,
	sshClientReady,
} from "./sshClient.js";
import {
	heldConnectionEnd,
	nearTailscaleCheck,
	readTailscaleCheck,
	holdExit,
	TailscaleBanners,
	withoutSignInLinks,
	type TailscaleCheck,
	type TailscaleSignIn,
	KEPT_CHARS,
} from "./tailscaleCheck.js";
import { withoutLinks, failureWithoutLinks } from "../../model/withoutLinks.js";

import { bothRead, type Reason, Refusal } from "../../model/refusal.js";
import { programWhy } from "../../model/programSaid.js";
import type { MachineNames } from "../../model/machineName.js";
import {
	AUTHENTICATION_READ_SECONDS,
	controlPathOf,
	fitsControlPath,
	sshOptionArgv,
	type SshPurpose,
} from "./sshOptions.js";
import { socketPathMost } from "./socketDirectory.js";
import {
	clientFailure,
	isTransportFailure,
	needsPersonFailure,
	signInFailure,
	unreachableFailure,
	SSH_FAILED,
} from "./sshFailures.js";
import {
	isMuxFailure,
	isSessionRefused,
	muxFallbackWarning,
	MuxSessions,
} from "./muxSessions.js";
import { HostLauncher } from "./hostLauncher.js";
import { type HostKeys, SshHostConfig } from "./sshHostConfig.js";
import { ControlMaster } from "./controlMaster.js";
import { ControlSocketForward } from "./controlForward.js";
import { HostHub, hubFailureCode } from "./hostHub.js";
import {
	MACHINE_ASK_AGAIN_MS,
	type LetGoReason,
	MachineStanding,
	SILENT_AFTER_MS,
} from "./machineStanding.js";
import { baseName } from "../../model/pathNames.js";
import { REREAD_EVERY_MS } from "../../model/unfollowedWords.js";
import { succeeded } from "../../model/endedWords.js";

/** A Tailscale sign-in aside. */
const OPEN_TIMEOUT_MS = PROBE_TIMEOUT_MS;

const OPENED_AGAIN = "not latched, and opened again on the next command";

/**
 * Above Tailscale's own bound, so it is Tailscale's reason a person reads and
 * this only keeps a wait from being endless: the server long-polls the check
 * for thirty minutes (`delegateFetchTimeout`) and closes the connection five
 * after that (`holdDelegateGrace`), saying why.
 */
const SIGN_IN_LIMIT_MS = 40 * 60_000;

/**
 * Counted only while the system says there is a network. Why 15 s:
 * `docs/decisions/remote-ssh.md`.
 */
const WAKE_ANSWER_MS = 15_000;

/** How often the network is looked at. */
const LOOK_MS = 250;

export interface SshProgram {
	/** Absolute, and never a name to look up. */
	readonly path: string;
	/** `product.json`'s `opensshVersion`. */
	readonly version: string;
	/** `bundledSshBuild`. Absent in tests, whose clients are fakes. */
	readonly build?: string;
}

export interface SshRuntimeOptions extends Partial<ToolDeliveries> {
	/** As a person wrote it: usually an alias from `~/.ssh/config`. */
	readonly host: string;
	/** Commands and streams go through `HostHub`. */
	readonly hub?: boolean;
	/** Already length-checked (`chooseControlDirectory`). */
	readonly controlDirectory: string;
	readonly ssh: SshProgram;
	readonly ptyFactory?: PtyFactory;
	/** For tests: what the local ssh client starts with. */
	readonly localEnvironment?: Readonly<Record<string, string | undefined>>;
	readonly openTimeoutMs?: number;
	readonly wakeAnswerMs?: number;
	readonly askAgainMs?: number;
	/**
	 * What the system says: no is believed, yes is not proof. Absent (tests, the
	 * PTY program): yes.
	 */
	readonly online?: () => boolean;
	/**
	 * Asked at every ssh, so a changed setting is used by the next one. Absent
	 * (tests, the PTY program): `BatchMode=yes` and the person's own environment.
	 */
	readonly secrets?: SshRuntimeSecrets;
	/**
	 * Settled once the master of the host's former runtime is gone, and never a
	 * rejection. The two have one control socket (`%C`), so what runs before that
	 * runs on the master that is about to exit.
	 */
	readonly former?: Promise<void> | undefined;
}

type OwnSshSpec = CommandSpec & { readonly ownSsh: string };

/** As the askpass sees it. */
export interface SshOpening {
	/**
	 * Whether a question of this host's ssh stands before the person now
	 * (1Password's or the Keychain's own among them, while a key is read):
	 * the wait is theirs, and the opening's time budget does not run.
	 */
	standing(): boolean;
	/**
	 * Whether the askpass took something from the person that only another
	 * ssh can use (a key opened with a typed passphrase): true once, and
	 * the opening runs its ssh again.
	 */
	again(): boolean;
	/**
	 * Whether it went without something only the person can give: ssh had
	 * something to ask that was put to nobody (nobody waited to be asked, or
	 * they had refused it, `declined`), or a key DevHub holds was not read.
	 * A key is read once per ask, so the opening is not run again by itself.
	 */
	unasked(): boolean;
	end(): void;
}

export interface SshConnectionSecrets {
	/** Prompts go to the askpass. */
	readonly askpass: boolean;
	readonly environment: Readonly<Record<string, string>>;
	/**
	 * Undefined: no key is held for the host, and it has no `IdentityAgent` of its
	 * own.
	 */
	readonly identityAgent?: string;
}

export interface SshRuntimeSecrets {
	/**
	 * `names`: the host and the `HostName` ssh resolves it to, as its password
	 * prompt says them. `identityAgent`: the host's own, as `ssh -G` printed it
	 * (undefined: none set, or not asked yet), which DevHub's socket for the host
	 * passes through to.
	 */
	connection(
		host: string,
		names: readonly string[],
		hostKeys: HostKeys,
		identityAgent: string | undefined,
	): SshConnectionSecrets;
	/**
	 * `asks`: whether a person waits on it, read when ssh has something to ask (a
	 * password, a passphrase, a new host's key); only then is the person asked.
	 */
	opening?(host: string, asks: () => boolean): SshOpening;
	/** The person asks for `host`: a question they refused may be asked again. */
	askAgain?(host: string): void;
}

class AsideChecked extends Error {
	constructor(readonly said: NamedFailure) {
		super("a command beside the master met a Tailscale check");
	}
}

interface Opening {
	done: Promise<void>;
	readonly cancel: CancellationToken;
	abandoned: boolean;
	/**
	 * DevHub's own errand (`openQuietly`), until somebody joins it: then it is
	 * theirs, and a check is asked as for any opening. One wait, not a quiet one
	 * and then theirs after it.
	 */
	quiet: boolean;
}

type SilentHow =
	/** The connection is gone. */
	| { readonly kind: "lost" }
	/** Of a machine that had answered so often (`MachineStanding.unanswered`). */
	| { readonly kind: "unanswered"; readonly answers: number };

class QuietlyChecked extends Error {}

/** `after-sign-in`: one after a sign-in the first asked for. */
type ConnectStage = "open" | "after-sign-in";
/** `check`: a sign-in is asked for first. */
type ConnectEnd = "connected" | "check";

export class SshRuntime extends RemoteShellRuntime implements Runtime {
	readonly id: MachineId;
	readonly names: MachineNames;

	readonly #host: string;
	readonly #controlDirectory: string;
	readonly #ssh: SshProgram;
	readonly #openTimeoutMs: number;
	readonly #ptyFactory: PtyFactory;
	readonly #givenEnvironment:
		| Readonly<Record<string, string | undefined>>
		| undefined;
	readonly #secrets: SshRuntimeSecrets | undefined;
	readonly #config: SshHostConfig;
	readonly #deliveries: Partial<ToolDeliveries>;

	readonly #roundTrips = new RoundTrips();
	readonly #standing: MachineStanding;
	readonly #master: ControlMaster;
	readonly #controlForward: ControlSocketForward;
	readonly #launcher: HostLauncher;
	readonly #sessions = new MuxSessions();
	#muxFallbacks = 0;
	readonly #hub: HostHub;
	#prepared: Promise<void> | undefined;
	/**
	 * Every command waits on it. `abandoned` once something wiser than it started
	 * over (`resumed`): its waiters move to the next one rather than fail with it.
	 */
	#opening: Opening | undefined;
	/** For good (`letGo`): from then `#client` names no ssh. */
	readonly #letGo = new CancellationToken();
	/** A second `dispose` waits on the first. */
	#gone: Promise<void> | undefined;
	readonly #former: Promise<void> | undefined;
	readonly #running = new Set<Promise<ExecResult>>();
	/**
	 * The person's Cancel, for the whole opening: the hold and the connection
	 * after it alike.
	 */
	#personCancel: CancellationToken | undefined;
	readonly #wakeAnswerMs: number;
	readonly #online: () => boolean;
	/** Moves each time DevHub drops the connection under what it carries. */
	#drops = 0;
	#connectionSecrets(): SshConnectionSecrets {
		if (this.#secrets === undefined) return { askpass: false, environment: {} };
		const names =
			this.#config.hostName === undefined ||
			this.#config.hostName === this.#host
				? [this.#host]
				: [this.#host, this.#config.hostName];
		return this.#secrets.connection(
			this.#host,
			names,
			this.#config.hostKeys ?? { names, files: [] },
			this.#config.identityAgent,
		);
	}

	/** An opening waits for `childEnvironment` to be made (`#open`). */
	get #localEnvironment(): Readonly<Record<string, string | undefined>> {
		return {
			...(this.#givenEnvironment ?? childEnvironment()),
			...sshHelperEnvironment(this.#ssh.path),
			...this.#connectionSecrets().environment,
		};
	}

	/**
	 * `asking`: the `ssh -G` that reads the person's configuration, which must
	 * print the host's own `IdentityAgent`, not DevHub's.
	 */
	#optionArgv(
		controlDirectory: string | undefined,
		purpose?: SshPurpose,
		asking = false,
	): string[] {
		const secrets = this.#connectionSecrets();
		return sshOptionArgv(
			controlDirectory,
			purpose,
			secrets.askpass,
			asking ? undefined : secrets.identityAgent,
		);
	}

	constructor(options: SshRuntimeOptions) {
		super();
		this.#host = options.host;
		this.id = machineOfHost(options.host);
		this.names = { host: options.host };
		this.#controlDirectory = options.controlDirectory;
		this.#ssh = options.ssh;
		this.#openTimeoutMs = options.openTimeoutMs ?? OPEN_TIMEOUT_MS;
		this.#wakeAnswerMs = options.wakeAnswerMs ?? WAKE_ANSWER_MS;
		this.#online = options.online ?? (() => true);
		this.#ptyFactory = options.ptyFactory ?? openPty;
		this.#givenEnvironment = options.localEnvironment;
		this.#secrets = options.secrets;
		this.#former = options.former;
		this.#deliveries = options;
		const failed = (said: string): void => {
			this.lastFailure = said;
		};
		this.#config = new SshHostConfig(this.#host, {
			id: this.id,
			ask: (on, args) =>
				this.#runSsh(
					[
						...this.#optionArgv(
							on === "master" ? this.#controlDirectory : undefined,
							"command",
							true,
						),
						...args,
					],
					OperationDeadline.in(PROBE_TIMEOUT_MS),
					new CancellationToken(),
					PROBE_LIMITS,
				),
			failed,
		});
		this.#master = new ControlMaster({
			id: this.id,
			host: this.#host,
			controlDirectory: this.#controlDirectory,
			socket: () => this.#config.controlSocket,
			optionArgv: () => this.#optionArgv(this.#controlDirectory),
			run: (args, deadline) =>
				this.#runSsh(args, deadline, new CancellationToken(), PROBE_LIMITS),
			environment: () => this.#localEnvironment,
			failed,
		});
		this.#controlForward = new ControlSocketForward({
			host: this.#host,
			masterPid: () => this.#master.readPid(),
			mux: (operation, spec) => this.#master.mux(operation, "-R", spec),
			sh: (script, extra) => this.sh(script, extra),
			failed,
		});
		this.#launcher = new HostLauncher({
			id: this.id,
			home: () => this.home(),
			sh: (script, extra) => this.sh(script, extra),
			devhub: async () => (await this.tools.installed("devhub")).path,
			publish: (of) => this.#controlForward.publish(of),
		});
		this.#standing = new MachineStanding({
			id: this.id,
			host: this.#host,
			askAgainMs: options.askAgainMs ?? MACHINE_ASK_AGAIN_MS,
			online: () => this.#online(),
			opening: () => this.#opening !== undefined,
			ask: () =>
				this.run({
					argv: ["true"],
					...briefly(this.#wakeAnswerMs),
				}),
		});
		this.#hub = new HostHub(options.hub === true, {
			id: this.id,
			key: `${this.id} ${this.#controlDirectory}`,
			launch: (script) => this.#scriptClient(script, "-T"),
			program: () => this.devhubProgram(),
			session: () => this.#sessions.take(),
		});
		if (!fitsControlPath(this.#controlDirectory)) {
			throw new Error(
				`the ssh control socket ${controlPathOf(this.#controlDirectory)} is ` +
					`longer than the ${String(socketPathMost(process.platform))} bytes a unix socket ` +
					`path may be`,
			);
		}
	}

	protected override get machineName(): string {
		return this.#host;
	}

	get cadence(): RuntimeCadence {
		return {
			reconcileIntervalMs: remoteReconcileIntervalMs(
				this.#roundTrips.medianMs(),
			),
			repositoryPollMs: REREAD_EVERY_MS,
			repositoryFocusRefreshMinIntervalMs:
				REMOTE_REPOSITORY_FOCUS_REFRESH_MIN_INTERVAL_MS,
			headWatchPollMs: HEAD_WATCH_POLL_MS,
		};
	}

	protected override delivery(tool: HostTool): ToolDelivery {
		const delivery = this.#deliveries[tool];
		if (delivery === undefined) {
			throw new Error(
				`the runtime for ${this.#host} was built without a ${tool} delivery, ` +
					`which is a bug in DevHub and not a fact about that host`,
			);
		}
		return delivery;
	}

	#send(
		controlDirectory: string | undefined,
		script: string,
		request: ExecRequest,
		hub?: HubRoute,
	): Promise<ExecResult> {
		return this.#runSsh(
			[...this.#optionArgv(controlDirectory), this.#host, "--", script],
			request.deadline,
			request.cancel,
			request.limits,
			request.stdin,
			request.onOutput,
			hub,
		);
	}

	protected override async run(request: ExecRequest): Promise<ExecResult> {
		const script = remoteScript(request);
		// The remote fork is invisible to `getAppMetrics`: this count is the only
		// place it exists.
		activityCounters.record(
			COUNTER.process(`${this.id}/${baseName(request.argv[0] ?? "")}`),
		);
		await this.#gate(request.cancel, request.deadline);
		const ended = this.#roundTrips.begun();
		const drops = this.#drops;
		const answers = this.#standing.answers;
		let result: ExecResult;
		const route = this.#hub.route(script);
		if (route !== undefined) {
			try {
				result = await this.#send(
					this.#controlDirectory,
					script,
					request,
					route,
				);
			} catch (failure: unknown) {
				ended();
				const code = hubFailureCode(failure);
				if (code === HUB_UNAVAILABLE && drops === this.#drops) {
					// It never ran. When the connection was dropped under it, that is not
					// known.
					this.#hub.failed(failure);
					return this.run(request);
				}
				this.#failed(
					failure,
					code === undefined
						? { kind: "unanswered", answers }
						: { kind: "lost" },
				);
				// The reason names the build's missing client, not the host.
				if (CLIENT_GONE.has(failure as object)) throw failure;
				// A hub that went away is the connection to the host gone, which its
				// sign-in may be holding: never a bare code from the hub's own child.
				throw this.#signInRefusal ?? this.#lost(failure);
			}
			ended();
			this.#standing.answered();
			const missing = scriptRefusal(result, this.names);
			if (missing !== undefined) throw missing;
			return result;
		}
		let release: () => void;
		try {
			release = await this.#abandonable(request.cancel, (own) =>
				this.#sessions.acquire(request.deadline, own),
			);
		} catch (failure: unknown) {
			// Never sent, so it says nothing of the host or its connection.
			ended();
			throw failure;
		}
		try {
			result = await this.#send(this.#controlDirectory, script, request);
		} catch (failure: unknown) {
			ended();
			this.#failed(failure, { kind: "unanswered", answers });
			throw failure;
		} finally {
			release();
		}
		// The connection went under it, with nothing said: an ssh whose master
		// goes exits 255 without a word, which is no answer of the command's.
		// Whether the command ran is not known, so it is never run again here.
		if (
			result.code === SSH_FAILED &&
			(drops !== this.#drops || this.#wentQuiet(result))
		) {
			ended();
			const lost = this.#lost();
			this.#failed(lost, { kind: "lost" });
			throw lost;
		}
		// The master refused, not the host: a limit DevHub cannot see from here costs
		// a slower command. Once: a second failure is a fact about the connection and
		// belongs to the caller.
		if (isMuxFailure(result)) {
			this.#muxFallbacks += 1;
			activityCounters.record(COUNTER.sshMuxFallback);
			console.warn(muxFallbackWarning(this.id, result.stderr.toString("utf8")));
			try {
				result = await this.#aside(script, request);
			} catch (failure: unknown) {
				ended();
				if (failure instanceof AsideChecked) {
					// The master is up, so a connection of its own that Tailscale held says
					// nothing about it.
					this.lastFailure = failureText(failure.said);
					throw failure.said;
				}
				this.#failed(failure, { kind: "unanswered", answers });
				throw failure;
			}
		}
		ended();
		const refused = clientFailure(this.#host, result);
		if (refused) {
			this.#failed(refused, { kind: "lost" });
			throw refused;
		}
		this.#standing.answered();
		const missing = scriptRefusal(result, this.names);
		if (missing !== undefined) throw missing;
		this.#master.learnPid();
		return result;
	}

	#failed(failure: unknown, how: SilentHow): void {
		this.lastFailure = failureText(failure);
		if (how.kind === "lost") this.#standing.silent("connecting");
		else this.#standing.unanswered(failure, how.answers);
	}

	get #signInRefusal(): NamedFailure | undefined {
		return this.#standing.signIn === undefined
			? undefined
			: this.#standing.refusal;
	}

	#lost(cause?: unknown): NamedFailure {
		return portFailure("unavailable", {
			reason: this.#connectionReason(
				`${this.#host} でコマンドを実行中に、DevHub の接続が切れました。`,
			),
			...(cause === undefined ? {} : { cause }),
		});
	}

	#wentQuiet(result: ExecResult): boolean {
		return (
			result.stdout.byteLength === 0 &&
			result.stderr.byteLength === 0 &&
			this.#master.gone()
		);
	}

	spawnPty(request: PtyLaunch): Pty {
		const plan = this.ptyPlan(request);
		const pty = this.#ptyFactory(plan.launch);
		const unheld = this.#letGo.onCancelled(() => pty.kill());
		pty.onExit(() => {
			unheld();
			plan.ended();
		});
		return pty;
	}

	/**
	 * `-tt` forces a tty on the remote side even though ssh's own stdin is already
	 * one: without it a non-interactive remote command gets no pty and tmux
	 * refuses to attach.
	 */
	ptyPlan(request: PtyLaunch): PtyPlan {
		this.#ptyGate();
		if (this.login === undefined) {
			throw new Error(
				`a pseudo-terminal was asked for on ${this.#host} before DevHub had ` +
					`read that machine's login environment, so the program in it would ` +
					`run without the PATH the person's own shell has`,
			);
		}
		const script = remoteScript({
			argv: [request.file, ...request.args],
			cwd: request.cwd,
			env: request.env,
		});
		// The pty host's hub: one session for all of this host's terminals.
		const hub = request.pipes === true ? this.#hub.route(script) : undefined;
		const client = this.#scriptClient(
			script,
			request.pipes === true ? "-T" : "-tt",
		);
		const release = hub === undefined ? this.#sessions.take() : () => undefined;
		return {
			launch: {
				file: client.file,
				args: client.args,
				// The ssh client runs here; the remote `cd` is in the script.
				cwd: homedir(),
				cols: request.cols,
				rows: request.rows,
				pixelWidth: request.pixelWidth,
				pixelHeight: request.pixelHeight,
				env: client.env,
				...(request.pipes === true ? { pipes: true } : {}),
				...(hub === undefined ? {} : { hub }),
				ownSsh: client.ownSsh,
			},
			ended: release,
		};
	}

	/**
	 * The address it listens on is said, so it answers this machine only whatever
	 * the person's `GatewayPorts` gives their own forwards.
	 *
	 * Cancel-first: a master outlives the DevHub that started it, and answers a
	 * second forward of a pair it holds with success while binding nothing. Not
	 * probed afterwards as the control socket's is (`controlForward.ts`): nothing
	 * listens on the far end until the command does, and a probe that connected
	 * would be taken by the command for the browser.
	 */
	async forwardLoopbackPort(port: number): Promise<LoopbackForward> {
		await this.#prepare();
		const spec = `localhost:${String(port)}:localhost:${String(port)}`;
		await this.#master.mux("cancel", "-L", spec);
		const forwarded = await this.#master.mux("forward", "-L", spec);
		if (!succeeded(forwarded)) {
			const said = programWhy(forwarded.stderr);
			this.lastFailure = said;
			throw new Refusal(
				`DevHub could not forward localhost:${String(port)} to ${this.#host}: ${said}`,
				`localhost:${String(port)} を ${this.#host} に転送できませんでした: ${said}`,
			);
		}
		return {
			to: this.#host,
			close: async () => {
				const cancelled = await this.#master.mux("cancel", "-L", spec);
				if (!succeeded(cancelled)) {
					const said = programWhy(cancelled.stderr);
					this.lastFailure = said;
					throw new Error(
						`DevHub could not take away the forward of localhost:${String(port)} to ${this.#host}: ${said}`,
					);
				}
			},
		};
	}

	/** `-T`: no tty on the far side, so the bytes arrive as they were written. */
	protected override async streamLaunch(script: string): Promise<StreamLaunch> {
		await this.#gate();
		activityCounters.record(COUNTER.process(`${this.id}/stream`));
		const client = this.#scriptClient(script, "-T");
		const cut = (end: StreamEnd): Error | undefined =>
			this.#standing.ended !== undefined && !succeeded(end)
				? this.#letGoFailure()
				: undefined;
		const hub = this.#hub.route(script);
		// The hub's session carries it.
		if (hub !== undefined)
			return { ...client, hub, letGo: this.#letGo, refusal: cut };
		return {
			...client,
			letGo: this.#letGo,
			release: this.#sessions.take(),
			refusal: (end) =>
				cut(end) ??
				clientFailure(this.#host, { ...end, stdout: Buffer.alloc(0) }),
		};
	}

	terminalLauncher(spec: TerminalLauncherSpec): Promise<TerminalLauncher> {
		return this.#launcher.install(spec);
	}

	/**
	 * The one way onto this host: everything that would start an ssh that
	 * authenticates asks here first.
	 *
	 * A master that went away while the runtime still reads connected must not be
	 * found by the commands themselves: each, with `ControlMaster=auto`, would
	 * authenticate on its own, and after a check period ran out every command in
	 * flight would meet its own Tailscale check, a URL each, read by nobody, and
	 * hang to its deadline. So the master's socket is looked at before each one (a
	 * `stat`, on this computer).
	 */
	async #gate(
		cancel?: CancellationToken,
		deadline?: OperationDeadline,
	): Promise<void> {
		await this.#prepare();
		await this.#config.asked();
		if (this.#config.refused !== undefined) throw this.#config.refused;
		this.#noticeMasterGone();
		await this.#opened(cancel, deadline);
		// Its socket is there to be seen, and from now its going is a master lost.
		this.#master.gone();
	}

	/** While a Tailscale sign-in waits, that: it is what the person can act on. */
	#connectionReason(otherwise: string): Reason {
		return bothRead(
			this.#standing.signIn?.kind === "waiting"
				? silenceRefusal(
						this.#host,
						"sign_in",
						"終われば DevHub が接続します。",
					)
				: otherwise,
		);
	}

	/**
	 * `#gate` for a pty, which cannot wait.
	 *
	 * It goes through on what is true now: a runtime that is connected, or a
	 * master's socket that is there to be seen. Not "not known to be gone": a
	 * socket never seen is no master, and a pty let through there authenticates on
	 * its own and prints its own check into the terminal.
	 */
	#ptyGate(): void {
		this.#refuseLetGo();
		const { refusal, signIn } = this.#standing;
		if (refusal !== undefined) throw refusal;
		this.#noticeMasterGone();
		const opening = this.#opening !== undefined || signIn !== undefined;
		// A master this computer slept on is asked first, by the opening.
		if (
			!opening &&
			(this.#standing.up ||
				(!this.#standing.slept && this.#master.socketThere()))
		)
			return;
		// The terminal is asked again when the opening settles, not only when the
		// runtime goes from not connected to connected, which an opening that finds a
		// master up, or one another command connected first, or one that fails, never
		// says. Nor when the gate settles: a runtime another command has just read
		// connected lets the gate through at once while the opening still runs, and a
		// terminal asked again then is refused again.
		const running = this.#opening?.done;
		const asked =
			signIn === undefined
				? this.#gate()
						.then(() => this.#opening?.done)
						.catch((failure: unknown) => {
							console.warn(
								`[devhub] ${this.id}: opening the host for a terminal failed: ${failureWithoutLinks(failure)}`,
							);
						})
				: undefined;
		const waits = [running, asked].filter(
			(each): each is Promise<void> => each !== undefined,
		);
		const settled = waits.length === 0 ? undefined : Promise.allSettled(waits);
		throw portFailure("unavailable", {
			reason: this.#connectionReason(
				silenceRefusal(
					this.#host,
					"connecting",
					"つながればターミナルが接続します。",
				),
			),
			...(settled === undefined ? {} : { settled }),
		});
	}

	/** True when this is what found it. */
	#noticeMasterGone(): boolean {
		if (!this.#standing.up || !this.#master.gone()) return false;
		console.warn(
			`[devhub] ${this.id}: the ssh master is gone; DevHub opens the host ` +
				`again before anything else goes there`,
		);
		this.#master.forget();
		this.#standing.inDoubt();
		return true;
	}

	/**
	 * On a connection of its own, beside a master that had no room for it
	 * (`isMuxFailure`). Such a connection authenticates, so a host whose check
	 * period has run out holds it for a check. Then it is let go of at once: the
	 * master is approved and up, and a second sign-in for one command is not the
	 * person's to answer.
	 */
	async #aside(script: string, request: ExecRequest): Promise<ExecResult> {
		const own = request.cancel.child();
		const decoder = new StringDecoder("utf8");
		let text = "";
		let checked = false;
		try {
			return await this.#runSsh(
				[...this.#optionArgv(undefined, "open"), this.#host, "--", script],
				request.deadline,
				own,
				request.limits,
				request.stdin,
				(chunk, stream) => {
					request.onOutput?.(chunk);
					// The banner is ssh's, on stderr, and comes before anything the command
					// prints; the command's own stdout is never read as one, whatever it says.
					if (stream !== "stderr" || checked || text.length > KEPT_CHARS)
						return;
					text += decoder.write(chunk);
					if (readTailscaleCheck(text) === undefined) return;
					checked = true;
					own.cancel();
				},
			);
		} catch (failure: unknown) {
			if (!checked || request.cancel.isCancelled) throw failure;
			console.warn(
				`[devhub] ${this.id}: a command the master had no room for met a ` +
					`Tailscale check on a connection of its own; not asking the ` +
					`person for it`,
			);
			const said = failureSaying(
				"workspace_unavailable",
				`${this.#host} への DevHub の接続にはもうコマンドを追加する余地がなく、` +
					`専用の接続を作るには再度 Tailscale のサインインが必要です。` +
					`次回は共有の接続で実行します。`,
			);
			throw new AsideChecked(said);
		}
	}

	/**
	 * One ssh per host, however many asked at once. A waiter's own cancellation
	 * still lets it go; its deadline starts again once the connection is there,
	 * because the wait was for the host, not for its command.
	 */
	async #opened(
		cancel?: CancellationToken,
		deadline?: OperationDeadline,
	): Promise<void> {
		for (;;) {
			if (this.#standing.up) break;
			const { refusal } = this.#standing;
			if (refusal !== undefined) throw refusal;
			const opening = this.#opening ?? this.#startOpening();
			opening.quiet = false;
			try {
				await (cancel === undefined
					? opening.done
					: untilCancelled(opening.done, cancel));
				break;
			} catch (failure: unknown) {
				// One started over under it (`resumed`) has a new one to wait for. A quiet
				// one that let its check go before this joined it asked nobody, and whoever
				// waits here is somebody.
				if (
					(!opening.abandoned && !(failure instanceof QuietlyChecked)) ||
					cancel?.isCancelled === true
				) {
					throw failure;
				}
			}
		}
		deadline?.answered();
	}

	#startOpening(quiet = false): Opening {
		const opening: Opening = {
			cancel: this.#letGo.child(),
			abandoned: false,
			quiet,
			done: Promise.resolve(),
		};
		// What is drawn from a machine that has answered before is no longer current.
		const late = setTimeout(() => {
			if (this.#opening === opening && this.#standing.known)
				this.#standing.late();
		}, SILENT_AFTER_MS);
		opening.done = this.#open(opening.cancel, () => opening.quiet).finally(
			() => {
				clearTimeout(late);
				if (this.#opening === opening) this.#opening = undefined;
				this.#standing.tell();
			},
		);
		// Waiters may all have gone; the failure is recorded regardless.
		opening.done.catch(() => undefined);
		this.#opening = opening;
		this.#standing.reaches("connecting");
		return opening;
	}

	/**
	 * When Tailscale holds the master for a check, a connection that can wait takes
	 * its place (`docs/remote-ssh.md`, "Opening a host, and Tailscale SSH's check mode"). If
	 * the master's own connection is held after that (a rule that checks every
	 * connection), it is left to finish by itself, and what ends it is said.
	 */
	async #open(
		cancel: CancellationToken,
		/** Read at the check: somebody may have joined it. */
		quiet: () => boolean,
	): Promise<void> {
		if (this.#givenEnvironment === undefined) await childEnvironmentMade();
		// Under the opening's own token, so letting the machine go (`letGo`) or
		// starting over (`resumed`) ends it too, and is told apart from the person's
		// Cancel by which of the two is cancelled.
		const person = cancel.child();
		this.#personCancel = person;
		try {
			// A master already there is not proof the host answers: that is left to the
			// command to show, except after a sleep, when it is asked.
			const master = await this.#master.readPid();
			if (master !== undefined) {
				if (!this.#standing.slept) return;
				if (await this.#answersAfterWake(cancel)) {
					// Another machine's DevHub may have taken the socket there
					// while this one could not answer.
					this.#controlForward.askAgain();
					this.#standing.wakeOver();
					this.#standing.answered();
					return;
				}
				await this.#dropMaster(cancel, master);
			}
			this.#standing.wakeOver();
			if ((await this.#connect("open", cancel, person, quiet)) === "check") {
				if (quiet()) {
					throw new QuietlyChecked(
						`${this.#host} asks for a Tailscale sign-in; not asked for DevHub's own errand`,
					);
				}
				await this.#holdForSignIn(cancel, person);
				await this.#connect("after-sign-in", cancel, person, quiet);
			}
			this.#standing.answered();
		} finally {
			if (this.#personCancel === person) this.#personCancel = undefined;
			// However it ended: a prompt left standing would offer a dead link and a
			// Cancel that cancels nothing. An opening started in this one's place says
			// its own.
			if (this.#opening === undefined || this.#opening.cancel === cancel) {
				this.#standing.signInOver();
			}
		}
	}

	/**
	 * Whatever comes back from the far side is an answer, its sshd refusing one
	 * more session among them.
	 *
	 * Without a network the question waits, and one the network went from is asked
	 * again: no answer says something about the machine only when an answer could
	 * have come.
	 */
	async #answersAfterWake(cancel: CancellationToken): Promise<boolean> {
		// What waits on this opening is not kept waiting on a network that does not
		// come: the next opening asks.
		const until = Date.now() + this.#openTimeoutMs;
		for (;;) {
			this.#standing.reaches("asking");
			while (!this.#online()) {
				cancel.check();
				this.#standing.silent("asking");
				if (Date.now() >= until)
					throw this.#openFailed(
						portFailure("unavailable", {
							reason: bothRead(
								`このマシンがネットワークにつながっていないため、` +
									`${this.#host} に問い合わせていません。つながれば DevHub が確かめます。`,
							),
						}),
					);
				await later(LOOK_MS);
			}
			this.#standing.tell();
			const { answers } = this.#standing;
			let steady = true;
			const look = setInterval(() => {
				steady &&= this.#online();
			}, LOOK_MS);
			const release = this.#sessions.take();
			try {
				const result = await this.#runSsh(
					[
						...this.#optionArgv(this.#controlDirectory),
						this.#host,
						"--",
						"exit 0",
					],
					OperationDeadline.in(this.#wakeAnswerMs),
					cancel,
					PROBE_LIMITS,
				);
				return succeeded(result) || isSessionRefused(result.stderr);
			} catch (failure: unknown) {
				if (!isTimedOut(failure)) throw failure;
				// Something else this machine was asked meanwhile came back.
				if (this.#standing.answers !== answers) return true;
				if (steady && this.#online()) return false;
			} finally {
				clearInterval(look);
				release();
			}
		}
	}

	async #dropMaster(cancel: CancellationToken, pid: number): Promise<void> {
		console.warn(
			`[devhub] ${this.id}: no answer within ${limitLength(this.#wakeAnswerMs, "en")} ` +
				`of waking; the connection (${String(this.#sessions.held)} sessions) is ` +
				`dropped and opened again`,
		);
		this.#drops += 1;
		this.#master.forget();
		this.#standing.silent("connecting");
		await this.#master.exit(pid);
		cancel.check();
	}

	async #connect(
		stage: ConnectStage,
		cancel: CancellationToken,
		person: CancellationToken,
		quiet: () => boolean,
	): Promise<ConnectEnd> {
		this.#standing.reaches("connecting");
		const asked = this.#secrets?.opening?.(
			this.#host,
			() => !quiet() && this.#standing.attended,
		);
		try {
			try {
				return await this.#connectOnce(stage, cancel, person, asked);
			} catch (failure: unknown) {
				if (asked?.again() !== true || cancel.isCancelled) throw failure;
			}
			return await this.#connectOnce(stage, cancel, person, asked);
		} catch (failure: unknown) {
			if (
				(!this.#standing.attended || !quiet()) &&
				asked?.unasked() === true &&
				!isTransportFailure(failure) &&
				!isCancellation(failure)
			) {
				// Asked again by every round, it would go unanswered every
				// round: a failed login a second on the host, for nothing,
				// and 1Password's prompt with each when a key is there.
				const needs = needsPersonFailure(this.#host);
				this.#standing.needsPerson(needs);
				throw this.#openFailed(needs);
			}
			throw failure;
		} finally {
			asked?.end();
		}
	}

	async #connectOnce(
		stage: ConnectStage,
		cancel: CancellationToken,
		person: CancellationToken,
		asked: SshOpening | undefined,
	): Promise<ConnectEnd> {
		const own = person.child();
		const banners = new TailscaleBanners();
		// A character cut between two pieces is one character, not two.
		const decoder = new StringDecoder("utf8");
		let timedOut = false;
		// No budget runs while Tailscale holds the connection for the person, which only
		// Tailscale bounds, nor while a question of this ssh (a password, a new
		// host's key) stands before them: those waits are theirs, and the budget
		// starts over after.
		const expire = () => {
			if (banners.check !== undefined && !banners.accepted) return;
			if (asked?.standing() === true) {
				timer = setTimeout(expire, this.#openTimeoutMs);
				return;
			}
			timedOut = true;
			own.cancel();
		};
		let timer = setTimeout(expire, this.#openTimeoutMs);
		let result: ExecResult;
		try {
			result = await this.#runSsh(
				[
					...this.#optionArgv(this.#controlDirectory, "open"),
					this.#host,
					"--",
					"exit 0",
				],
				OperationDeadline.in(SIGN_IN_LIMIT_MS),
				own,
				PROBE_LIMITS,
				undefined,
				(chunk, stream) => {
					if (stream !== "stderr") return;
					const said = banners.heard(decoder.write(chunk));
					if (said === "accepted") {
						clearTimeout(timer);
						timer = setTimeout(expire, this.#openTimeoutMs);
					}
					if (stage === "open") {
						if (said === "check") own.cancel();
						return;
					}
					this.#heard(banners, said, AUTHENTICATION_READ_SECONDS);
				},
			);
		} catch (failure: unknown) {
			const check = banners.check;
			this.#sayNearCheck(banners.text, check);
			// What ended the connection after a check already passed (its budget, above
			// all) is what it says.
			if (
				stage === "open" &&
				check !== undefined &&
				!banners.accepted &&
				!cancel.isCancelled
			) {
				return "check";
			}
			const ended = timedOut ? this.#openTimedOut() : failure;
			if (check !== undefined) {
				throw this.#heldEnded(
					"after-sign-in",
					cancel,
					person,
					{ kind: "failed", failure: ended },
					check,
					banners.accepted,
				);
			}
			throw this.#openFailed(ended);
		} finally {
			clearTimeout(timer);
		}
		const check = banners.check;
		this.#sayNearCheck(banners.text, check);
		// A master that refused one more session is a master that is up.
		if (succeeded(result) || isMuxFailure(result)) return "connected";
		if (check !== undefined) {
			if (stage === "open" && !banners.accepted && !cancel.isCancelled) {
				return "check";
			}
			throw this.#heldEnded(
				"after-sign-in",
				cancel,
				person,
				{ kind: "exited", result, said: banners.text },
				check,
				banners.accepted,
			);
		}
		throw this.#openFailed(this.#refused(result, banners.text));
	}

	#openTimedOut(): NamedFailure {
		return portFailure("timed_out", {
			reason: {
				message: `ssh to ${this.#host} did not connect within ${limitLength(this.#openTimeoutMs, "en")}.`,
				shown: `${this.#host} に ${limitLength(this.#openTimeoutMs)}以内に接続できませんでした。マシンが起動していて、ネットワークから届くことを確かめてから、もう一度試してください。`,
			},
		});
	}

	/**
	 * A failure is shown and logged, and a sign-in link is a credential: any link
	 * in it is cut to its host.
	 */
	#refused(result: ExecResult, said?: string): NamedFailure {
		// `said`, when the caller read the stream; the result's own stderr stops at
		// `ExecLimits.stderrBytes`.
		const stderr = withoutLinks(said ?? result.stderr.toString("utf8"));
		return (
			clientFailure(this.#host, {
				...result,
				stdout: Buffer.alloc(0),
				stderr: Buffer.from(stderr),
			}) ?? unreachableFailure(this.#host, stderr)
		);
	}

	#sayNearCheck(text: string, check: TailscaleCheck | undefined): void {
		if (check !== undefined) return;
		const near = nearTailscaleCheck(text);
		if (near === undefined) return;
		console.warn(
			`[devhub] ${this.id}: ssh printed a banner that names Tailscale and ` +
				`carries a link, and DevHub did not read it as a sign-in check: ${near}`,
		);
	}

	/**
	 * One rule for the hold and for DevHub's own connection, checked again after
	 * it. The failure to throw.
	 *
	 * An end the network gave is not latched: it would hold every command on the
	 * host until a person pressed a button about a sign-in nothing had refused.
	 */
	#heldEnded(
		stage: "hold" | "after-sign-in",
		cancel: CancellationToken,
		person: CancellationToken,
		end:
			| { readonly kind: "failed"; readonly failure: unknown }
			| {
					readonly kind: "exited";
					readonly result: ExecResult;
					readonly said: string;
			  },
		check: TailscaleCheck,
		accepted = false,
	): unknown {
		if (cancel.isCancelled) {
			return end.kind === "failed"
				? end.failure
				: portFailure("cancelled", {
						technical: `the opening of ${this.#host} was let go of`,
					});
		}
		const waiting = `[devhub] ${this.id}: the connection waiting on a Tailscale sign-in`;
		const asked =
			stage === "after-sign-in"
				? "Tailscale asked again for DevHub's own connection: "
				: "";
		if (person.isCancelled) {
			return this.#signInFailed("cancelled");
		} else if (accepted) {
			// Whatever ended the connection after that, it was not the sign-in, and
			// saying it "did not finish" would be untrue.
			const failure =
				end.kind === "failed"
					? end.failure
					: this.#refused(end.result, end.said);
			console.warn(
				`[devhub] ${this.id}: Tailscale let the sign-in through, and then ` +
					`the connection ended (${failureWithoutLinks(failure)}); ${OPENED_AGAIN}`,
			);
			return this.#openFailed(failure);
		} else if (end.kind === "failed") {
			if (!isTimedOut(end.failure)) {
				console.warn(
					`${waiting} failed (${failureWithoutLinks(end.failure)}); ${OPENED_AGAIN}`,
				);
				return this.#openFailed(end.failure);
			}
			return this.#signInFailed(
				`${asked}no answer from Tailscale in ${limitLength(SIGN_IN_LIMIT_MS, "en")}`,
			);
		} else {
			const ended = heldConnectionEnd(
				stage === "hold"
					? { stage }
					: { stage, readSeconds: AUTHENTICATION_READ_SECONDS },
				end.said,
				check,
			);
			if (ended.kind === "lost") {
				console.warn(`${waiting} was lost (${ended.reason}); ${OPENED_AGAIN}`);
				return this.#openFailed(this.#refused(end.result, end.said));
			}
			return this.#signInFailed(`${asked}${ended.reason}`);
		}
	}

	/**
	 * Its banners are read for as long as the connection lasts, because Tailscale
	 * may say more than once (a second check, the URL in a later banner).
	 */
	async #holdForSignIn(
		cancel: CancellationToken,
		person: CancellationToken,
	): Promise<void> {
		const hold = person.child();
		const banners = new TailscaleBanners();
		const decoder = new StringDecoder("utf8");
		let timedOut = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let result: ExecResult;
		try {
			result = await this.#runSsh(
				[...this.#optionArgv(undefined, "hold"), this.#host, "--", "exit 0"],
				OperationDeadline.in(SIGN_IN_LIMIT_MS),
				hold,
				PROBE_LIMITS,
				undefined,
				(chunk, stream) => {
					if (stream !== "stderr") return;
					const said = banners.heard(decoder.write(chunk));
					// Armed by an accept, from then; a new check takes it off.
					if (said !== undefined) clearTimeout(timer);
					if (said === "accepted") {
						timer = setTimeout(() => {
							timedOut = true;
							hold.cancel();
						}, this.#openTimeoutMs);
					}
					this.#heard(banners, said);
				},
			);
		} catch (failure: unknown) {
			const check = banners.check;
			if (check === undefined && !person.isCancelled) {
				if (cancel.isCancelled) throw failure;
				throw this.#openFailed(failure);
			}
			throw this.#heldEnded(
				"hold",
				cancel,
				person,
				{ kind: "failed", failure: timedOut ? this.#openTimedOut() : failure },
				check ?? { said: "" },
				banners.accepted,
			);
		} finally {
			clearTimeout(timer);
		}
		switch (holdExit(result.code, person.isCancelled, cancel.isCancelled)) {
			case "through":
				// The prompt's link is spent, whatever was said.
				this.#standing.signInOver();
				return;
			case "cancelled":
				throw this.#signInFailed("cancelled");
			case "ended":
				break;
		}
		const check = banners.check;
		// Never held: a connection that failed.
		if (check === undefined) {
			throw this.#openFailed(this.#refused(result, banners.text));
		}
		throw this.#heldEnded(
			"hold",
			cancel,
			person,
			{ kind: "exited", result, said: banners.text },
			check,
			banners.accepted,
		);
	}

	#heard(
		banners: TailscaleBanners,
		said: ReturnType<TailscaleBanners["heard"]>,
		withinSeconds?: number,
	): void {
		const check = banners.check;
		if (said === "check" && check !== undefined) {
			this.#standing.signInWaits({
				kind: "waiting",
				host: this.#host,
				...check,
				...(withinSeconds === undefined ? {} : { withinSeconds }),
			});
		} else if (said === "accepted") {
			this.#standing.signInOver();
		}
	}

	#signInFailed(said: string): NamedFailure {
		const reason = withoutLinks(said);
		console.warn(
			`[devhub] ${this.id}: the Tailscale sign-in did not finish: ${reason}`,
		);
		this.#standing.signInFailed(reason);
		return signInFailure(this.#host, reason);
	}

	#openFailed(failure: unknown): unknown {
		this.#failed(failure, { kind: "lost" });
		return this.#standing.refusal ?? failure;
	}

	silence(): MachineSilence | undefined {
		return this.#standing.silence();
	}

	/**
	 * No hold, no notice, nothing latched. A sign-in already standing, or an
	 * opening somebody else started, is not this errand's to wait on.
	 */
	async openQuietly(): Promise<boolean> {
		const waited = (): boolean =>
			this.#standing.refusal !== undefined ||
			this.#standing.signIn !== undefined ||
			this.#opening !== undefined;
		if (this.#standing.up) return true;
		if (waited()) return false;
		await this.#prepare();
		await this.#config.asked();
		if (this.#standing.up) return true;
		if (waited()) return false;
		try {
			await this.#startOpening(true).done;
			return true;
		} catch (failure: unknown) {
			console.info(
				`[devhub] ${this.id}: not opened for DevHub's own errand: ` +
					failureWithoutLinks(failure),
			);
			return false;
		}
	}

	cancelTailscaleSignIn(): void {
		const person = this.#personCancel;
		if (person === undefined) {
			console.warn(
				`[devhub] ${this.id}: Cancel on a Tailscale sign-in, and no ` +
					`opening is in flight to cancel`,
			);
			return;
		}
		person.cancel();
	}

	retryTailscaleSignIn(): Promise<void> {
		if (!this.#standing.signInAgain()) {
			console.warn(
				`[devhub] ${this.id}: Sign In Again, and no Tailscale sign-in had ` +
					`failed`,
			);
			return Promise.resolve();
		}
		return this.#opened().then(undefined, (failure: unknown) => {
			if (this.#standing.signIn !== undefined) return;
			if (isCancellation(failure)) {
				console.warn(
					`[devhub] ${this.id}: Sign In Again's opening was let go of; ` +
						`nothing latched and nothing to say`,
				);
				return;
			}
			if (isTransportFailure(failure)) {
				console.warn(
					`[devhub] ${this.id}: Sign In Again could not reach the host ` +
						`(${failureWithoutLinks(failure)}); ${OPENED_AGAIN}`,
				);
				throw failure;
			}
			this.#signInFailed(
				`the connection after signing in: ${failureText(failure)}`,
			);
		});
	}

	tailscaleSignIn(): TailscaleSignIn | undefined {
		return this.#standing.signIn;
	}

	reading(): RuntimeReading {
		const { signIn } = this.#standing;
		return {
			id: this.id,
			connected: this.#standing.up,
			masterPid: this.#master.pid,
			medianRoundTripMs: this.#roundTrips.medianMs(),
			reconcileIntervalMs: this.cadence.reconcileIntervalMs,
			execsLastMinute: this.#roundTrips.lastMinute(),
			muxSessionsHeld: this.#sessions.held,
			muxSessionsWaiting: this.#sessions.waiting,
			muxFallbacks: this.#muxFallbacks,
			loginEnvironmentNames: Object.keys(this.login ?? {}).sort(),
			lastFailure: this.lastFailure,
			// A reading goes into `devhub --metrics`, logs and pasted issues.
			...(signIn === undefined
				? {}
				: { tailscaleSignIn: withoutSignInLinks(signIn) }),
		};
	}

	/**
	 * The connection is asked before it is used (`docs/remote-ssh.md`, "When this
	 * computer wakes"): every command given to a dead one hangs until ssh gives it
	 * up (`AUTHENTICATION_READ_SECONDS`).
	 */
	resumed(): void {
		this.#openAgain();
		if (!this.#standing.woke()) return;
		this.#master.forgetPid();
		this.#startOpening(true);
	}

	async reach(): Promise<void> {
		this.#secrets?.askAgain?.(this.#host);
		this.#standing.personAsks();
		if (this.#standing.signIn?.kind === "failed")
			return this.retryTailscaleSignIn();
		await this.#gate();
	}

	#openAgain(): void {
		const opening = this.#opening;
		if (opening === undefined) return;
		console.warn(
			`[devhub] ${this.id}: the machine woke while DevHub was still opening ` +
				`this host; starting the opening again`,
		);
		opening.abandoned = true;
		this.#opening = undefined;
		opening.cancel.cancel();
		this.#standing.signInOver();
	}

	/**
	 * What runs is ended and waited for, an opening waiting on a sign-in among it,
	 * which has no keepalive and would outlive DevHub.
	 *
	 * The master is left to exit by itself (`ControlPersist`): DevHub started
	 * again is on it at once.
	 */
	async letGo(why: LetGoReason): Promise<void> {
		// Before the rest, so whoever asks the machine is told that it was let go of,
		// and not how it was.
		this.#standing.letGo(why);
		this.#letGo.cancel();
		this.#controlForward.letGo();
		await Promise.allSettled([
			...this.#running,
			this.#opening?.done,
			this.#controlForward.checking,
		]);
		this.#master.pid = undefined;
		this.forgetRemote();
	}

	/**
	 * Settled once the master is gone.
	 *
	 * The master goes after what ran, not before: an ssh still authenticating when
	 * it was told to exit would be the next one.
	 *
	 * `ssh -O exit` rather than waiting out `ControlPersist`: a host no Workspace
	 * uses any more should not be holding a socket open for ten minutes.
	 */
	dispose(): Promise<void> {
		this.#gone ??= this.#letGoWithMaster();
		return this.#gone;
	}

	async #letGoWithMaster(): Promise<void> {
		const pid = this.#master.pid;
		await this.letGo("unused");
		try {
			await this.#prepare();
			// The only ssh there is of a machine let go of: it reaches the master here,
			// and no machine.
			await this.#master.exit(pid, (args, deadline) =>
				this.#toItsEnd(
					this.#ownSsh(args),
					deadline,
					new CancellationToken(),
					PROBE_LIMITS,
				),
			);
		} catch (failure: unknown) {
			// `#prepare` failed: already said, and there is no master this client could
			// have made.
			this.lastFailure = failureText(failure);
		}
	}

	/**
	 * What every ssh waits for, done once.
	 *
	 * A control socket is a capability: anyone who can connect to it can run
	 * commands on the host as this user, without a key. So its directory is made
	 * before the first ssh, the owner's and nobody else's (`privateDirectory`),
	 * rather than left to `ssh`, which would refuse with a message about a
	 * listener.
	 */
	#prepare(): Promise<void> {
		if (this.#prepared !== undefined) return this.#prepared;
		const prepared = (async () => {
			// Until then the control socket is the former runtime's.
			await this.#former;
			privateDirectory(this.#controlDirectory);
			await sshClientReady(
				this.#ssh.path,
				this.#ssh.version,
				this.#localEnvironment,
			);
			// One that would not stop is said, and this runtime goes on.
			const refused = await controlDirectorySwept(
				this.#controlDirectory,
				this.#ssh.path,
				controlStamp(this.#ssh.version, this.#ssh.build ?? ""),
				this.#localEnvironment,
			);
			if (refused.length > 0) this.lastFailure = refused.join("; ");
		})();
		this.#prepared = prepared;
		// Only a success is kept.
		prepared.catch((failure: unknown) => {
			if (this.#prepared === prepared) this.#prepared = undefined;
			this.lastFailure = failureText(failure);
		});
		return prepared;
	}

	/**
	 * The one place an ssh of this machine's is named, whoever starts it. None is
	 * once the machine is let go of, so there is nothing for those who ask to
	 * check.
	 */
	#client(args: readonly string[]): OwnSshSpec {
		this.#refuseLetGo();
		return this.#ownSsh(args);
	}

	#scriptClient(script: string, terminal: "-T" | "-tt"): OwnSshSpec {
		return this.#client([
			...this.#optionArgv(this.#controlDirectory),
			terminal,
			this.#host,
			"--",
			script,
		]);
	}

	/** For `#client`, and for the master's end. */
	#ownSsh(args: readonly string[]): OwnSshSpec {
		return {
			file: this.#ssh.path,
			args,
			cwd: undefined,
			env: this.#localEnvironment,
			ownSsh: this.#host,
		};
	}

	#refuseLetGo(): void {
		if (this.#standing.ended !== undefined) throw this.#letGoFailure();
	}

	#letGoFailure(): PortFailure {
		return portFailure("cancelled", {
			reason:
				this.#standing.ended === "quitting"
					? {
							message:
								`DevHub let go of ${this.#host}: DevHub is quitting. ` +
								`What was under way there may not have finished; ask again ` +
								`once DevHub has started.`,
							shown:
								`DevHub を終了するため、${this.#host} での処理を打ち切りました。` +
								`起動してから、もう一度操作してください。`,
						}
					: {
							message:
								`DevHub let go of ${this.#host}: no Workspace is on it any more. ` +
								`Asked for again, it is connected to anew.`,
							shown:
								`${this.#host} を使っているワークスペースがなくなったため、DevHub は接続を閉じました。` +
								`もう一度操作すると、接続し直します。`,
						},
		});
	}

	/** Ended with the machine, whatever token its caller gave it. */
	async #runSsh(
		args: readonly string[],
		deadline: OperationDeadline,
		cancel: CancellationToken,
		limits: ExecLimits,
		stdin?: Uint8Array,
		onOutput?: Parameters<typeof runBounded>[5],
		hub?: HubRoute,
	): Promise<ExecResult> {
		const client = this.#client(args);
		return this.#abandonable(cancel, async (own) => {
			const running = this.#toItsEnd(
				hub === undefined ? client : { ...client, hub },
				deadline,
				own,
				limits,
				stdin,
				onOutput,
			);
			this.#running.add(running);
			try {
				return await running;
			} finally {
				this.#running.delete(running);
			}
		});
	}

	/**
	 * `own` rings for its asker's `cancel` and for the machine let go of, which is
	 * what `work` is then refused with.
	 */
	async #abandonable<T>(
		cancel: CancellationToken,
		work: (own: CancellationToken) => Promise<T>,
	): Promise<T> {
		const own = new CancellationToken();
		const end = (): void => own.cancel();
		const unheld = [cancel.onCancelled(end), this.#letGo.onCancelled(end)];
		try {
			return await work(own);
		} catch (failure: unknown) {
			if (isCancellation(failure)) this.#refuseLetGo();
			throw failure;
		} finally {
			for (const stop of unheld) stop();
		}
	}

	async #toItsEnd(...args: Parameters<typeof runBounded>): Promise<ExecResult> {
		try {
			return await runBounded(...args);
		} catch (failure: unknown) {
			if (!isClientSpawnFailure(failure)) throw failure;
			this.#prepared = undefined;
			const gone = sshClientGone(this.#ssh.path);
			CLIENT_GONE.add(gone);
			this.#failed(gone, {
				kind: "unanswered",
				answers: this.#standing.answers,
			});
			throw gone;
		}
	}
}

/** What `#toItsEnd` raised for DevHub's own ssh gone. */
const CLIENT_GONE = new WeakSet<object>();
