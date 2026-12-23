/**
 * A host behind OpenSSH, as a `Runtime`.
 *
 * What is *here* is the connection: one client process per operation,
 * multiplexed over one connection per host, and the opening of that. Every ssh
 * is named in one place (`#client`), which refuses a machine that was let go
 * of, and everything that would authenticate waits at one gate (`#gate`). What has a state of its
 * own beside that is a part, which asks through the runtime and names no ssh
 * itself: the person's configuration (`sshHostConfig.ts`), the master's process
 * and socket (`controlMaster.ts`) and its sessions (`muxSessions.ts`), the hub
 * (`hostHub.ts`), DevHub's control socket over there (`controlForward.ts`), the
 * `devhub` launcher (`hostLauncher.ts`), and how the machine stands
 * (`machineStanding.ts`). Everything a machine does when you run POSIX `sh` on it
 * is in `remoteShellRuntime.ts`, because none of it knows what carried it.
 *
 * Two consequences of the architecture are worth stating up front, because they
 * are why `RemoteShellRuntime` composes scripts rather than argvs.
 *
 * **`ssh host -- a b c` does not deliver an argv.** OpenSSH joins its remaining
 * words with spaces and hands the string to the remote login shell. So every
 * operation composes a POSIX shell script itself, with `shellQuote`
 * (`model/shellQuote.ts`) and nothing else, and hands ssh exactly one word.
 *
 * **What is bounded is the local ssh client.** `#send` hands `runBounded` — the
 * same function `LocalRuntime` uses for its children — an ssh command line, so
 * the byte caps, the silence watchdog, the cancellation and the process-group
 * kill are one implementation rather than two that agree for now. Killing the
 * client's process group is also what a deadline *means* across a network: the
 * client dies, the channel closes, and the remote command gets its `SIGHUP`
 * from sshd.
 */

import { type MachineId } from "../../model/machineId.js";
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
import {
	errorWireAt,
	failureText,
	NamedFailure,
	withSummary,
} from "../../model/failure.js";
import type { CommandSpec } from "../terminal/childRun.js";
import { OperationDeadline, runBounded } from "../terminal/command.js";
import {
	CancellationToken,
	PortFailure,
	portFailure,
} from "../terminal/ports.js";
import { HUB_UNAVAILABLE, type HubRoute } from "../terminal/hubChild.js";
import {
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
	untilCancelled,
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
	PtyRequest,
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
import type { HostTool, ToolDelivery } from "./toolDelivery.js";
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
} from "./tailscaleCheck.js";
import { withoutLinks } from "../../model/withoutLinks.js";

import { bothRead, type Reason, Refusal } from "../../model/refusal.js";
import { programWhy } from "../../model/programSaid.js";
import type { MachineNames } from "../../model/machineName.js";
import {
	AUTHENTICATION_READ_SECONDS,
	controlPathOf,
	fitsControlPath,
	sshOptionArgv,
} from "./sshOptions.js";
import { socketPathMost } from "./socketDirectory.js";
import {
	clientFailure,
	isLetGo,
	isTimedOut,
	isTransportFailure,
	needsPersonFailure,
	signInFailure,
	unreachableFailure,
} from "./sshFailures.js";
import {
	isMuxFailure,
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
import { machineOfHost } from "../../model/machineId.js";

/**
 * How long opening a connection may take, Tailscale sign-in aside: what a
 * probe on a machine is given.
 */
const OPEN_TIMEOUT_MS = PROBE_TIMEOUT_MS;

/**
 * How long DevHub waits on a Tailscale sign-in before saying it gave up.
 *
 * Above Tailscale's own bound — the server long-polls the check for thirty
 * minutes (`delegateFetchTimeout`) and closes the connection five after that
 * (`holdDelegateGrace`), saying why — so it is Tailscale's reason a person
 * reads, and this is only the backstop that keeps a wait from being endless.
 */
const SIGN_IN_LIMIT_MS = 40 * 60_000;

/**
 * How long a machine has to answer the question asked of it after this
 * computer wakes (`SshRuntime.resumed`), counted only while the system says
 * there is a network.
 *
 * Not less than what a connection that survived the sleep needs to be heard
 * from. A network is still being joined, addressed and routed for some seconds
 * after the system says it is there, and TCP sends again what was lost on a
 * timer that doubles (about 0.2, 0.6, 1.4, 3, 6 and 13 s), so a link that is
 * back after 7 s says so at 13. A shorter limit drops connections that were
 * about to answer. A longer one only leaves a dead one standing: ssh itself
 * gives it up after `AUTHENTICATION_READ_SECONDS`.
 */
const WAKE_ANSWER_MS = 15_000;

/** How often the network is looked at. */
const LOOK_MS = 250;

const later = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

/** A minute between repository polls, remote or not: the number is the same. */
const REPOSITORY_POLL_MS = 60 * 1000;

export interface SshRuntimeOptions {
	/** The host as a person wrote it: usually an alias from `~/.ssh/config`. */
	readonly host: string;
	/**
	 * Run commands and streams through the host's hub (`terminal/hubChild.ts`):
	 * one ssh session for all of them. Off, or until the hub is up, each is an
	 * ssh session of its own.
	 */
	readonly hub?: boolean;
	/**
	 * The directory the control socket is created under, already length-checked.
	 *
	 * Passed in rather than derived here because it is a property of the DevHub
	 * profile, not of the host, and because a test must be able to name a
	 * directory without one existing.
	 */
	readonly controlDirectory: string;
	/**
	 * The ssh client to run, by absolute path: DevHub's own
	 * (`bundledSsh.ts`, given by `registry.ts`), or a test's. Required, and
	 * never a name to look up: no SSH Workspace runs the PATH's ssh.
	 */
	readonly sshPath: string;
	/**
	 * The OpenSSH version that client must report (`product.json`'s
	 * `opensshVersion`), checked once at first use (`sshClientReady`). Told
	 * rather than read here, as the control directory is.
	 */
	readonly sshVersion: string;
	/**
	 * Which build of that client it is (`bundledSshBuild`: its key in
	 * DevHub's tools), recorded with the version in a control directory's
	 * stamp (`controlStamp`). Absent in tests, whose clients are fakes.
	 */
	readonly sshBuild?: string;
	/** For tests: the pty factory, defaulting to the real one. */
	readonly ptyFactory?: PtyFactory;
	/** For tests: the environment the local ssh client starts with. */
	readonly localEnvironment?: Readonly<Record<string, string | undefined>>;
	/**
	 * Where the tmux DevHub installs on this host comes from.
	 *
	 * Injected rather than read from `product.json` here, so that this module
	 * stays importable by things that have no app around them — the PTY test
	 * program among them — for the same reason the control directory is.
	 */
	readonly tmux?: ToolDelivery;
	/**
	 * Where the bash DevHub installs on this host comes from: the shell every
	 * Claude Agent there runs in (`agentShell.ts`). Injected for the same
	 * reason as `tmux`.
	 */
	readonly bash?: ToolDelivery;
	/** Where the `devhub` command DevHub installs on this host comes from. */
	readonly devhub?: ToolDelivery;
	/** Where the ripgrep the Editor's search runs on this host comes from. */
	readonly rg?: ToolDelivery;
	/** Where the Node the extension host runs on this host comes from. */
	readonly node?: ToolDelivery;
	/** How long opening a connection may take, sign-in aside (`OPEN_TIMEOUT_MS`). */
	readonly openTimeoutMs?: number;
	/** How long the machine has to answer after a wake (`WAKE_ANSWER_MS`). */
	readonly wakeAnswerMs?: number;
	/** How soon a machine that does not answer is asked again (`MACHINE_ASK_AGAIN_MS`). */
	readonly askAgainMs?: number;
	/**
	 * Whether this computer has a network now, as the system says it: no is
	 * believed, yes is not proof. Absent (tests, the PTY program): yes.
	 */
	readonly online?: () => boolean;
	/**
	 * DevHub's SSH secrets (`main/secrets/ssh/sshSecrets.ts`): the agent
	 * holding `[[ssh.keys]]`, and the askpass every prompt of DevHub's ssh
	 * goes to. Asked at every ssh, so a changed setting is
	 * used by the next one. Absent (tests, the PTY program): `BatchMode=yes`
	 * and the person's own environment, as ever.
	 */
	readonly secrets?: SshRuntimeSecrets;
	/**
	 * This host's former runtime, while it is still being let go of: settled
	 * once its master is gone (`dispose`), and never a rejection. The two have
	 * one control socket (`%C`), so what runs before that runs on the master
	 * that is about to exit. Absent: there is none (`registry.ts`).
	 */
	readonly former?: Promise<void> | undefined;
}

/** DevHub's own ssh to a host, to be started. */
type OwnSshSpec = CommandSpec & { readonly ownSsh: string };

/** One opening of DevHub's own ssh to a host, as the askpass sees it. */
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
	/** The opening is over. */
	end(): void;
}

/** What DevHub's own ssh to one host runs with. */
export interface SshConnectionSecrets {
	/** Whether it answers prompts through the askpass (`BatchMode` off). */
	readonly askpass: boolean;
	/** The variables it runs with, beside its own. */
	readonly environment: Readonly<Record<string, string>>;
	/**
	 * DevHub's socket for the host, to name on ssh's command line (`-o
	 * IdentityAgent=`): a host's `IdentityAgent` in ssh_config would
	 * otherwise take ssh past it. Undefined: DevHub has no socket for the
	 * host (no key held, no `IdentityAgent`).
	 */
	readonly identityAgent?: string;
}

/** What `SshRuntime` asks of DevHub's SSH secrets, per ssh it runs. */
export interface SshRuntimeSecrets {
	/**
	 * `names`: the host and the `HostName` ssh resolves it to, as its
	 * password prompt says them. `hostKeys`: where the host keys of this
	 * host's connections are known, its `ProxyJump` hops included
	 * (`HostKeys`); the agent signs for DevHub's own ssh only on a
	 * connection bound to one of those keys. `identityAgent`: the host's
	 * `IdentityAgent` as `ssh -G` printed it (undefined: none set, or not
	 * asked yet), which DevHub's socket for the host passes through to.
	 * Answers `identityAgent` when DevHub has a socket for the host: named
	 * on ssh's command line, since ssh_config's would take ssh past it.
	 */
	connection(
		host: string,
		names: readonly string[],
		hostKeys: HostKeys,
		identityAgent: string | undefined,
	): SshConnectionSecrets;
	/**
	 * The ssh that opens `host`'s connection runs now. `asks`: whether a
	 * person waits on it, read when ssh has something to ask (a password,
	 * a passphrase, a new host's key); only then is the person asked.
	 */
	opening?(host: string, asks: () => boolean): SshOpening;
	/** The person asks for `host`: a question they refused may be asked again. */
	askAgain?(host: string): void;
}

/** A command beside the master was held for a check: see `SshRuntime#aside`. */
class AsideChecked extends Error {
	constructor(readonly said: NamedFailure) {
		super(failureText(said));
	}
}

/** One opening of a host's master: see `SshRuntime#opened`. */
interface Opening {
	done: Promise<void>;
	readonly cancel: CancellationToken;
	abandoned: boolean;
	/**
	 * Asked by DevHub for itself (the startup sweep), not by anything the
	 * person is waiting on: a Tailscale check ends it, with nothing put in
	 * front of the person (`openQuietly`). Until somebody joins it: then it
	 * is theirs, and a check is asked as for any opening — one wait, not a
	 * quiet one and then theirs after it.
	 */
	quiet: boolean;
}

/** A quiet opening met a Tailscale check, and let it go unasked. */
class QuietlyChecked extends Error {}

export class SshRuntime extends RemoteShellRuntime implements Runtime {
	readonly id: MachineId;
	readonly names: MachineNames;

	readonly #host: string;
	readonly #controlDirectory: string;
	readonly #sshPath: string;
	readonly #sshVersion: string;
	readonly #sshBuild: string;
	readonly #openTimeoutMs: number;
	readonly #ptyFactory: PtyFactory;
	/** `SshRuntimeOptions.localEnvironment`. */
	readonly #givenEnvironment:
		| Readonly<Record<string, string | undefined>>
		| undefined;
	readonly #secrets: SshRuntimeSecrets | undefined;
	/** What the person's ssh configuration says of the host (`ssh -G`). */
	readonly #config: SshHostConfig;
	readonly #deliveries: Partial<Record<HostTool, ToolDelivery>>;

	readonly #roundTrips = new RoundTrips();
	/** How the machine stands: whether it is connected, silent, waits on the person, was let go of. */
	readonly #standing: MachineStanding;
	readonly #master: ControlMaster;
	readonly #controlForward: ControlSocketForward;
	readonly #launcher: HostLauncher;
	/** Sessions in flight through this host's ControlMaster. */
	readonly #sessions = new MuxSessions();
	/** How many commands the master refused and a one-off connection ran. */
	#muxFallbacks = 0;
	readonly #hub: HostHub;
	/** The client checked and the control directory made and swept: once. */
	#prepared: Promise<void> | undefined;
	/**
	 * The one opening of the master in flight; every command waits on it.
	 * `abandoned` once something wiser than it started over (`resumed`): its
	 * waiters move to the next one rather than fail with it.
	 */
	#opening: Opening | undefined;
	/**
	 * Cancelled once, when DevHub lets go of the machine (`letGo`), and for
	 * good: from then `#client` names no ssh for it, so nothing that was under
	 * way — a command waiting for its turn, a login environment being read, a
	 * question asked after an answer that did not come — connects to it again.
	 * A Workspace opened there later has a runtime of its own (`registry.ts`).
	 */
	readonly #letGo = new CancellationToken();
	/** The master's end, once asked for: a second `dispose` waits on the first. */
	#gone: Promise<void> | undefined;
	readonly #former: Promise<void> | undefined;
	/** Every ssh this runtime runs to its end, while it runs (`#runSsh`). */
	readonly #running = new Set<Promise<ExecResult>>();
	/**
	 * The person's Cancel on the opening in flight — one token for all of
	 * it, the hold and the connection after it alike, because either can be
	 * the one a notice with a Cancel button stands for.
	 */
	#personCancel: CancellationToken | undefined;
	readonly #wakeAnswerMs: number;
	readonly #online: () => boolean;
	/** Moves each time DevHub drops the connection under what it carries. */
	#drops = 0;
	/**
	 * DevHub's SSH secrets for this host now (`SshRuntimeSecrets`): asked at
	 * every ssh, under the alias and the `HostName` it resolves to.
	 */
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

	/**
	 * The environment every ssh to this host runs with: this machine's child
	 * environment (`childEnvironment`; an opening waits for it, `#open`), with
	 * DevHub's helpers named (`sshHelperEnvironment`), never the compiled-in
	 * `/usr/libexec` ones.
	 */
	get #localEnvironment(): Readonly<Record<string, string | undefined>> {
		return {
			...(this.#givenEnvironment ?? childEnvironment()),
			...sshHelperEnvironment(this.#sshPath),
			...this.#connectionSecrets().environment,
		};
	}

	/**
	 * `sshOptionArgv`, with `BatchMode` off when this host is answered by
	 * the askpass, and DevHub's agent socket for it named. `asking`: the
	 * `ssh -G` that reads the person's configuration, which must print the
	 * host's own `IdentityAgent`, not DevHub's.
	 */
	#optionArgv(
		controlDirectory: string | undefined,
		purpose?: "command" | "open" | "hold",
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
		this.#sshPath = options.sshPath;
		this.#sshVersion = options.sshVersion;
		this.#sshBuild = options.sshBuild ?? "";
		this.#openTimeoutMs = options.openTimeoutMs ?? OPEN_TIMEOUT_MS;
		this.#wakeAnswerMs = options.wakeAnswerMs ?? WAKE_ANSWER_MS;
		this.#online = options.online ?? (() => true);
		this.#ptyFactory = options.ptyFactory ?? openPty;
		this.#givenEnvironment = options.localEnvironment;
		this.#secrets = options.secrets;
		this.#former = options.former;
		this.#deliveries = {
			tmux: options.tmux,
			bash: options.bash,
			devhub: options.devhub,
			rg: options.rg,
			node: options.node,
		};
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
			publish: (...args) => this.#controlForward.publish(...args),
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
					deadline: OperationDeadline.in(this.#wakeAnswerMs),
					cancel: new CancellationToken(),
					limits: PROBE_LIMITS,
				}),
		});
		this.#hub = new HostHub(options.hub === true, {
			id: this.id,
			key: `${this.id} ${this.#controlDirectory}`,
			launch: (script) =>
				this.#client([
					...this.#optionArgv(this.#controlDirectory),
					"-T",
					this.#host,
					"--",
					script,
				]),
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
			// A number rather than a constant, because the constant that is
			// right for a fork on this Mac is an ssh flood on a host across an
			// ocean. The rule itself is `cadence.ts`'s and not this file's: the
			// reconciler's tests assert the bound it states, and two copies of
			// one line of arithmetic is one copy that will drift.
			reconcileIntervalMs: remoteReconcileIntervalMs(
				this.#roundTrips.medianMs(),
			),
			repositoryPollMs: REPOSITORY_POLL_MS,
			repositoryFocusRefreshMinIntervalMs:
				REMOTE_REPOSITORY_FOCUS_REFRESH_MIN_INTERVAL_MS,
			headWatchPollMs: HEAD_WATCH_POLL_MS,
		};
	}

	/**
	 * Where this host's tmux or bash comes from — an invariant, not a case.
	 *
	 * `runtimeFor` is the only thing that builds an `SshRuntime` and it always
	 * passes both, so a runtime without one is a construction bug and nothing a
	 * host did. It throws rather than falling back to the path it *would* have
	 * been given: a guessed `~/.devhub-server/tmux` is a second statement of a
	 * product fact, and the failure it produces would arrive as "that host has
	 * no tmux" — a sentence about the wrong machine entirely.
	 */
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

	/**
	 * One ssh, through the master or beside it.
	 *
	 * The only difference between the two is the option set, which is why they
	 * are one function: a retry that composed its own argv would be a second
	 * place the remote command line is built, and the two would drift.
	 */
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
		// The remote fork is invisible to `getAppMetrics`, so the count is the
		// only place it exists. Named with the host, so a reading says where.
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
					// Never ran: the same command, on an ssh session of its own.
					// Not when the connection was dropped under it: whether it
					// reached the machine is then not known.
					this.#hub.failed(failure);
					return this.run(request);
				}
				this.#failed(failure, code === undefined ? { answers } : "lost");
				// DevHub's own ssh gone (`#runSsh`) is said as it is: the
				// reason names the build's missing client, not the host.
				if (CLIENT_GONE.has(failure as object)) throw failure;
				// Said as the machine's: a hub that went away is the
				// connection to the host gone, which its sign-in may be
				// holding — never a bare code from the hub's own child.
				throw this.#signInRefusal ?? this.#lost(failure);
			}
			ended();
			this.#standing.answered();
			const missing = scriptRefusal(result, this.names);
			if (missing !== undefined) throw missing;
			return result;
		}
		// Queued behind the other commands on this master, because sshd counts
		// sessions per connection and refuses the one over its limit. See
		// `MuxSessions`.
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
			this.#failed(failure, { answers });
			throw failure;
		} finally {
			release();
		}
		// The connection went under it, with nothing said: an ssh whose master
		// goes exits 255 without a word, which is no answer of the command's.
		// Whether the command ran is not known, so it is never run again here.
		if (
			result.code === 255 &&
			(drops !== this.#drops || this.#wentQuiet(result))
		) {
			ended();
			const lost = this.#lost();
			this.#failed(lost, "lost");
			throw lost;
		}
		// The master refused, not the host. One more try, on a connection of its
		// own, so that a limit DevHub cannot see from here costs a slower command
		// rather than a workspace that reports its machine as down. Once: a
		// second failure is a fact about the connection and belongs to the
		// caller.
		if (isMuxFailure(result)) {
			this.#muxFallbacks += 1;
			activityCounters.record(COUNTER.sshMuxFallback);
			console.warn(muxFallbackWarning(this.id, result.stderr.toString("utf8")));
			try {
				result = await this.#aside(script, request);
			} catch (failure: unknown) {
				ended();
				if (failure instanceof AsideChecked) {
					// The master is up — it is the one that had no room — so a
					// connection of its own that Tailscale held says nothing
					// about it.
					this.lastFailure = failureText(failure);
					throw failure.said;
				}
				this.#failed(failure, { answers });
				throw failure;
			}
		}
		ended();
		const refused = clientFailure(this.#host, result);
		if (refused) {
			this.#failed(refused, "lost");
			throw refused;
		}
		this.#standing.answered();
		// A program that is not there is `ENOENT` locally and a marker here; both
		// arrive at the caller as `unavailable`, which is the point of having a
		// contract rather than two runtimes that mostly agree.
		const missing = scriptRefusal(result, this.names);
		if (missing !== undefined) throw missing;
		this.#master.learnPid();
		return result;
	}

	/**
	 * What went there failed, and says something of the connection: it is
	 * gone (`lost`), or there was no answer, which is asked about when nothing
	 * else was heard from the machine since (`MachineStanding.unanswered`).
	 */
	#failed(failure: unknown, how: "lost" | { readonly answers: number }): void {
		this.lastFailure = failureText(failure);
		if (how === "lost") this.#standing.silent("connecting");
		else this.#standing.unanswered(failure, how.answers);
	}

	/** A Tailscale sign-in that did not finish, as what refuses whoever goes there. */
	get #signInRefusal(): NamedFailure | undefined {
		return this.#standing.signIn === undefined
			? undefined
			: this.#standing.refusal;
	}

	/** The connection went while a command was out on it. */
	#lost(cause?: unknown): NamedFailure {
		return portFailure("unavailable", {
			reason: this.#connectionReason(
				`${this.#host} でコマンドを実行中に、DevHub の接続が切れました。`,
			),
			...(cause === undefined ? {} : { cause }),
		});
	}

	/** ssh ended with no word of its own or the command's, and its master is gone. */
	#wentQuiet(result: ExecResult): boolean {
		return (
			result.stdout.byteLength === 0 &&
			result.stderr.byteLength === 0 &&
			this.#master.gone()
		);
	}

	/**
	 * A pseudo-terminal on the other machine.
	 *
	 * The same `node-pty` that runs a local tmux client, running an ssh client
	 * instead — so resize, data and exit are the same three events they were, and
	 * everything above `Pty` neither knows nor needs to know which happened.
	 * `-tt` forces a tty on the remote side even though ssh's own stdin is
	 * already one; without it a non-interactive remote command gets no pty and
	 * tmux refuses to attach.
	 */
	spawnPty(request: PtyRequest): Pty {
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
	 * The ssh client `spawnPty` opens, said rather than opened, for a PTY
	 * opened in the pty host. Its session slot is taken now and given back by
	 * `ended`, as `spawnPty` gives it back when its PTY exits. It is the pty
	 * host's to end; with the machine let go of it ends with the master it is
	 * a session of (`dispose`).
	 */
	ptyPlan(request: PtyRequest): PtyPlan {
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
		// A control client on pipes goes through the hub when there is one:
		// the pty host's hub, one session for all of this host's terminals.
		const hub = request.pipes === true ? this.#hub.route(script) : undefined;
		const client = this.#client([
			...this.#optionArgv(this.#controlDirectory),
			request.pipes === true ? "-T" : "-tt",
			this.#host,
			"--",
			script,
		]);
		// A pty holds a session for as long as it is open, so it holds a slot
		// for as long as it is open. It takes one without waiting — see
		// `MuxSessions` — because a person pressed a key and an exec did not.
		// Idempotent already (`MuxSessions`), as `PtyPlan.ended` must be.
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
	 * `localhost:<port>` here reaching `localhost:<port>` on this host:
	 * `ssh -O forward -L localhost:<port>:localhost:<port>` on the master that is
	 * already up — a sign-in's command is running through it — and `-O
	 * cancel` of the same pair to close it. See `Runtime.forwardLoopbackPort`.
	 * The address it listens on is said, so it answers this machine only
	 * whatever the person's `GatewayPorts` gives their own forwards.
	 *
	 * Cancel-first, as the control socket's forward is (`controlForward.ts`): a master outlives the DevHub that
	 * started it, and answers a second forward of a pair it holds with
	 * success while binding nothing. Not probed afterwards as that one is:
	 * nothing listens on the far end until the command does, and a probe
	 * that connected would be taken by the command for the browser.
	 */
	async forwardLoopbackPort(port: number): Promise<LoopbackForward> {
		await this.#prepare();
		const spec = `localhost:${String(port)}:localhost:${String(port)}`;
		await this.#master.mux("cancel", "-L", spec);
		const forwarded = await this.#master.mux("forward", "-L", spec);
		if (forwarded.code !== 0) {
			const said = programWhy(forwarded.stderr.toString("utf8"));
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
				if (cancelled.code !== 0) {
					const said = programWhy(cancelled.stderr.toString("utf8"));
					this.lastFailure = said;
					throw new Error(
						`DevHub could not take away the forward of localhost:${String(port)} to ${this.#host}: ${said}`,
					);
				}
			},
		};
	}

	/**
	 * A long-lived remote command over a session of this host's master.
	 *
	 * `-T` where `spawnPty` has `-tt`, and that is the whole difference: no
	 * tty on the far side, so the bytes arrive as they were written. The
	 * session holds a slot for its whole life and takes it without waiting,
	 * for the reason a pty does (`MuxSessions`): a stream is somebody reading
	 * an Agent, and a poll can give way to it.
	 *
	 * A refusal is read with `clientFailure`, so a stream that could not reach
	 * the host says the same sentence an `exec` would have.
	 */
	protected override async streamLaunch(script: string): Promise<StreamLaunch> {
		await this.#gate();
		activityCounters.record(COUNTER.process(`${this.id}/stream`));
		const client = this.#client([
			...this.#optionArgv(this.#controlDirectory),
			"-T",
			this.#host,
			"--",
			script,
		]);
		const cut = (end: StreamEnd): Error | undefined =>
			this.#standing.ended !== undefined && end.code !== 0
				? this.#letGoFailure()
				: undefined;
		const hub = this.#hub.route(script);
		// Through the hub, no session of its own: the hub's one carries it.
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

	/** The `devhub` command, its shim and skill on this host (`HostLauncher`). */
	terminalLauncher(spec: TerminalLauncherSpec): Promise<TerminalLauncher> {
		return this.#launcher.install(spec);
	}

	/**
	 * The one way onto this host: everything that would start an ssh that
	 * authenticates — a command, a stream, a pty — asks here first.
	 *
	 * A master that went away while the runtime still reads connected must not
	 * be found by the commands themselves: each, with `ControlMaster=auto`,
	 * would authenticate on its own, and after a check period ran out every
	 * command in flight would meet its own Tailscale check — a URL each, read
	 * by nobody — and hang to its deadline. So the master's socket is looked at before
	 * each one (a `stat`, on this Mac), and a socket that is gone is the
	 * runtime not connected, which is the gate's to open: once, for all of
	 * them.
	 */
	async #gate(
		cancel?: CancellationToken,
		deadline?: OperationDeadline,
	): Promise<void> {
		await this.#prepare();
		await this.#config.asked();
		// The person's config, as DevHub's ssh refused it: said, and nothing
		// opened, until `-G` reads it again without a refusal.
		if (this.#config.refused !== undefined) throw this.#config.refused;
		this.#noticeMasterGone();
		await this.#opened(cancel, deadline);
		// The master is up: its socket is there to be seen, and from now its
		// going is a master lost.
		this.#master.gone();
	}

	/**
	 * What a refusal on this machine says: `otherwise`, or — while one waits —
	 * the Tailscale sign-in it waits on, which is what the person can act on.
	 */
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
	 * `#gate` for a pty, which cannot wait (`spawnPty` is synchronous): a
	 * latched sign-in refuses it with its reason, and no master refuses it
	 * while one is opened — the terminal's failed attach is tried again
	 * when the host connects (`terminal/service.ts`).
	 *
	 * A pty goes through on what is true now: a runtime that is connected,
	 * or a master's socket that is there to be seen. Not "not known to be
	 * gone": a socket never seen — before the first master, after one was
	 * lost — is no master, and a pty let through there authenticates on its
	 * own and prints its own check into the terminal. While an opening runs
	 * or a sign-in waits, nothing goes through at all.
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
		// Joined, when an opening runs (a quiet one is asked again for it);
		// a sign-in that waits is already the opening, held for the person.
		// Either way the terminal is asked again when it settles — not only
		// when the runtime goes from not connected to connected, which an
		// opening that finds a master up, or one another command connected
		// first, or one that fails, never says.
		// And it is the opening's settling that counts, not the gate's: a
		// runtime another command has just read connected lets the gate
		// through at once while the opening still runs, and a terminal asked
		// again then is refused again, for as long as the opening lasts.
		const running = this.#opening?.done;
		const asked =
			signIn === undefined
				? this.#gate()
						// Through at once on a runtime read connected: then an
						// opening started meanwhile is still the one to wait on.
						.then(() => this.#opening?.done)
						.catch((failure: unknown) => {
							console.warn(
								`[devhub] ${this.id}: opening the host for a terminal failed: ${withoutLinks(failureText(failure))}`,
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

	/**
	 * A master that was there is gone: the runtime is not connected. True
	 * when this is what found it.
	 */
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
	 * A command on a connection of its own, beside a master that had no room
	 * for it (`isMuxFailure`). Such a connection authenticates, so a host
	 * whose check period has run out holds it for a check: then it is let
	 * go of at once — the master is approved and up, and a second sign-in for
	 * one command is not the person's to answer — and the command fails, said
	 * as what it is, to be run on the master next time.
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
					// The banner is ssh's, on stderr, and comes before anything the
					// command prints; the command's own stdout is never read as one,
					// whatever it says.
					if (stream !== "stderr" || checked || text.length > 16_384) return;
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
			throw new AsideChecked(
				new NamedFailure(
					withSummary(
						errorWireAt("workspace_unavailable"),
						`${this.#host} への DevHub の接続にはもうコマンドを追加する余地がなく、` +
							`専用の接続を作るには再度 Tailscale のサインインが必要です。` +
							`次回は共有の接続で実行します。`,
					),
				),
			);
		}
	}

	/**
	 * The master is up before anything goes over it, and one ssh puts it up.
	 *
	 * Every command and stream on this host waits here while the runtime is
	 * not connected, so there is exactly one place a connection is opened:
	 * one ssh per host however many Workspaces asked at once — which is what
	 * makes a Tailscale check one prompt rather than one per command, each
	 * with its own URL. A waiter's own cancellation still lets it go; its
	 * deadline starts again once the connection is there, because the wait
	 * was for the host, not for its command.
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
				// Started over under it (`resumed`): wait for the new one. A quiet
				// one that let its check go before this joined it asked nobody,
				// and whoever waits here is somebody: open the host again, asking
				// if it must.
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
		// A machine that has answered, and is being reached again for longer
		// than an answer takes: what is drawn from it is no longer current.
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
	 * Open the master — and when
	 * Tailscale holds it for a check, by way of a connection that can wait.
	 *
	 * The master is the ssh that authenticates, and its keepalive options are
	 * fixed for its life; OpenSSH bounds every read during authentication by
	 * them (45 s), so a master cannot wait out a sign-in without also giving up
	 * its liveness check for good. So a check seen while opening ends that ssh
	 * and starts a `hold`: no master, no read timeout, DevHub's own deadline
	 * set past Tailscale's. A check is approved for the rule's check period,
	 * not for one connection, so once the hold is through the master opens
	 * without one. If it is held again (a rule that checks every connection),
	 * it is left to finish by itself, and what ends it is said.
	 */
	async #open(
		cancel: CancellationToken,
		/** Whether it is still DevHub's own errand: read at the check. */
		quiet: () => boolean,
	): Promise<void> {
		if (this.#givenEnvironment === undefined) await childEnvironmentMade();
		// Under the opening's own token, so letting the machine go (`letGo`)
		// or starting over (`resumed`) ends it too — and is told apart from
		// the person's Cancel by which of the two is cancelled.
		const person = cancel.child();
		this.#personCancel = person;
		try {
			// A master already there is not proof the host answers. It is left
			// to the command to show, and only an ssh that went there and back
			// says connected; except after a sleep, when it is asked.
			const master = await this.#master.readPid();
			if (master !== undefined) {
				if (!this.#standing.slept) return;
				if (await this.#answersAfterWake(cancel)) {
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
			// However it ended, nothing is waiting on a sign-in any more: a
			// prompt left standing would offer a dead link and a Cancel that
			// cancels nothing. A sign-in that did not finish stays, latched —
			// and an opening started in this one's place says its own.
			if (this.#opening === undefined || this.#opening.cancel === cancel) {
				this.#standing.signInOver();
			}
		}
	}

	/**
	 * Whether the machine answers over the connection this computer slept on:
	 * asked once, with nothing for it to do, and given `#wakeAnswerMs` to say
	 * so. Whatever comes back from the far side is an answer, its sshd
	 * refusing one more session among them.
	 *
	 * The time runs only while there is a network. Without one the question
	 * waits, and one the network went from is asked again: no answer says
	 * something about the machine only when an answer could have come.
	 */
	async #answersAfterWake(cancel: CancellationToken): Promise<boolean> {
		// What waits on this opening is not kept waiting on a network that does
		// not come: it is told, and the next opening asks.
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
								`このコンピュータがネットワークにつながっていないため、` +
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
				return (
					result.code === 0 ||
					result.stderr
						.toString("utf8")
						.toLowerCase()
						.includes("session open refused")
				);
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

	/**
	 * The connection did not survive the sleep: it goes, with everything it
	 * carries, and `#open` makes another.
	 *
	 * What it carries is on the machine and is attached to again: a terminal's
	 * program and an Agent run in its tmux, and only DevHub's view of them
	 * was on the connection. A command in flight is lost, and fails saying so
	 * (`run`); whether it arrived is not known, so it is never sent again
	 * from here.
	 */
	async #dropMaster(cancel: CancellationToken, pid: number): Promise<void> {
		console.warn(
			`[devhub] ${this.id}: no answer within ${String(this.#wakeAnswerMs / 1000)} s ` +
				`of waking; the connection (${String(this.#sessions.held)} sessions) is ` +
				`dropped and opened again`,
		);
		this.#drops += 1;
		this.#master.forget();
		this.#standing.silent("connecting");
		await this.#master.exit(pid);
		cancel.check();
	}

	/**
	 * One ssh that leaves a master behind (see `#open`), and that ssh once
	 * more when the person's answer to its question is one only another
	 * ssh can use (a key opened with the passphrase they typed).
	 */
	async #connect(
		stage: "open" | "after-sign-in",
		cancel: CancellationToken,
		person: CancellationToken,
		quiet: () => boolean,
	): Promise<"connected" | "check"> {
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
				!isLetGo(failure)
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
		stage: "open" | "after-sign-in",
		cancel: CancellationToken,
		person: CancellationToken,
		asked: SshOpening | undefined,
	): Promise<"connected" | "check"> {
		const own = person.child();
		const banners = new TailscaleBanners();
		// A character cut between two pieces is one character, not two.
		const decoder = new StringDecoder("utf8");
		let timedOut = false;
		// The connect budget, unless Tailscale is holding the connection for
		// the person: that wait is theirs, and only Tailscale bounds it. A
		// check passed gives the connection after it a budget of its own.
		// Nor while a question of this ssh stands before the person (a
		// password, a new host's key): that wait is theirs too, and the
		// budget starts over once they have answered.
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
					// The banner is ssh's, on stderr; stdout is the command's.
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
			// A check already passed is no check to hold for: what ended the
			// connection after it (its budget, above all) is what it says.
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
					{ failure: ended },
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
		if (result.code === 0 || isMuxFailure(result)) return "connected";
		if (check !== undefined) {
			if (stage === "open" && !banners.accepted && !cancel.isCancelled) {
				return "check";
			}
			// Held again, and ended: by the same rule as the hold's.
			throw this.#heldEnded(
				"after-sign-in",
				cancel,
				person,
				{ result, said: banners.text },
				check,
				banners.accepted,
			);
		}
		throw this.#openFailed(this.#refused(result, banners.text));
	}

	/** A connection that did not open within its budget. */
	#openTimedOut(): NamedFailure {
		return portFailure("timed_out", {
			reason: {
				message: `ssh to ${this.#host} did not connect within ${String(
					this.#openTimeoutMs / 1000,
				)} s.`,
				shown: `${this.#host} に ${String(
					this.#openTimeoutMs / 1000,
				)} 秒以内に接続できませんでした。マシンが起動していて、ネットワークから届くことを確かめてから、もう一度試してください。`,
			},
		});
	}

	/**
	 * What ssh said went wrong, with any link in it cut to its host: a
	 * failure is shown and logged, and a sign-in link is a credential.
	 */
	#refused(result: ExecResult, said?: string): NamedFailure {
		// `said`, when the caller read the stream: its end, where ssh's own
		// copy of stderr is its first 8 KiB.
		const stderr = withoutLinks(said ?? result.stderr.toString("utf8"));
		return (
			clientFailure(this.#host, {
				...result,
				stdout: Buffer.alloc(0),
				stderr: Buffer.from(stderr),
			}) ?? unreachableFailure(this.#host, stderr)
		);
	}

	/** A banner that came close to a check and was not read as one: said. */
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
	 * A connection that met a check ended without being let through: the
	 * hold, or DevHub's own connection, checked again after it. One rule for
	 * both, and the failure to throw.
	 *
	 * Let go of with the machine (`letGo`, `resumed`): nothing to latch.
	 * The person's Cancel, DevHub's backstop, or an end in authentication by
	 * the server's choice (`heldConnectionEnd`): the sign-in did not finish,
	 * latched with why. The transport going under it: a host DevHub could
	 * not reach, said as that and tried again on the next command — latched,
	 * it would hold every command on the host until a person pressed a
	 * button about a sign-in nothing had refused.
	 */
	#heldEnded(
		stage: "hold" | "after-sign-in",
		cancel: CancellationToken,
		person: CancellationToken,
		end:
			| { readonly failure: unknown }
			| { readonly result: ExecResult; readonly said: string },
		check: TailscaleCheck,
		/** Tailscale said the check was passed before the connection ended. */
		accepted = false,
	): unknown {
		if (cancel.isCancelled) {
			return "failure" in end
				? end.failure
				: portFailure("cancelled", {
						technical: `the opening of ${this.#host} was let go of`,
					});
		}
		const asked =
			stage === "after-sign-in"
				? "Tailscale asked again for DevHub's own connection: "
				: "";
		if (person.isCancelled) {
			return this.#signInFailed("cancelled");
		} else if (accepted) {
			// Signed in: whatever ended the connection after that, it was not
			// the sign-in, and saying it "did not finish" would be untrue.
			const failure =
				"failure" in end ? end.failure : this.#refused(end.result, end.said);
			console.warn(
				`[devhub] ${this.id}: Tailscale let the sign-in through, and then ` +
					`the connection ended (${withoutLinks(failureText(failure))}); ` +
					`not latched, and opened again on the next command`,
			);
			return this.#openFailed(failure);
		} else if ("failure" in end) {
			if (
				!(
					end.failure instanceof PortFailure && end.failure.code === "timed_out"
				)
			) {
				console.warn(
					`[devhub] ${this.id}: the connection waiting on a Tailscale sign-in ` +
						`failed (${withoutLinks(failureText(end.failure))}); not ` +
						`latched, and opened again on the next command`,
				);
				return this.#openFailed(end.failure);
			}
			return this.#signInFailed(
				`${asked}no answer from Tailscale in ${String(SIGN_IN_LIMIT_MS / 60_000)} minutes`,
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
				console.warn(
					`[devhub] ${this.id}: the connection waiting on a Tailscale sign-in ` +
						`was lost (${ended.reason}); not latched, and opened again on the ` +
						`next command`,
				);
				return this.#openFailed(this.#refused(end.result, end.said));
			}
			return this.#signInFailed(`${asked}${ended.reason}`);
		}
	}

	/**
	 * Wait for the person to sign in to Tailscale, on a connection that can.
	 *
	 * Its banner is the prompt the person is shown, URL and all; it is read
	 * for as long as the connection lasts, because Tailscale may say more
	 * than once (a second check, the URL in a later banner). Approved, it
	 * exits 0; anything else is `#heldEnded`'s to say.
	 */
	async #holdForSignIn(
		cancel: CancellationToken,
		person: CancellationToken,
	): Promise<void> {
		const hold = person.child();
		const banners = new TailscaleBanners();
		// A character cut between two pieces is one character, not two.
		const decoder = new StringDecoder("utf8");
		// Unbounded while Tailscale holds it for the person; a check passed
		// gives the connection after it the connect budget.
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
				{ failure: timedOut ? this.#openTimedOut() : failure },
				check ?? { said: "" },
				banners.accepted,
			);
		} finally {
			clearTimeout(timer);
		}
		switch (holdExit(result.code, person.isCancelled, cancel.isCancelled)) {
			case "through":
				// Let through: the prompt's link is spent, whatever was said.
				this.#standing.signInOver();
				return;
			case "cancelled":
				throw this.#signInFailed("cancelled");
			case "ended":
				break;
		}
		const check = banners.check;
		// Never held: not a sign-in that ended, a connection that failed.
		if (check === undefined) {
			throw this.#openFailed(this.#refused(result, banners.text));
		}
		throw this.#heldEnded(
			"hold",
			cancel,
			person,
			{ result, said: banners.text },
			check,
			banners.accepted,
		);
	}

	/**
	 * What a waiting connection's banners just said, onto the prompt: a check
	 * (its link, the latest one) puts it up or moves it, and the check
	 * accepted — the person signed in — takes it down then and there, not
	 * when the connection after it is through.
	 */
	#heard(
		banners: TailscaleBanners,
		said: "check" | "accepted" | undefined,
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

	/** The sign-in did not finish, latched with why: what whoever waited is refused with. */
	#signInFailed(said: string): NamedFailure {
		const reason = withoutLinks(said);
		console.warn(
			`[devhub] ${this.id}: the Tailscale sign-in did not finish: ${reason}`,
		);
		this.#standing.signInFailed(reason);
		return signInFailure(this.#host, reason);
	}

	#openFailed(failure: unknown): unknown {
		this.#failed(failure, "lost");
		return this.#standing.refusal ?? failure;
	}

	/** That it does not answer, and what DevHub does about it (`MachineStanding`). */
	silence(): MachineSilence | undefined {
		return this.#standing.silence();
	}

	/**
	 * Open the host for DevHub's own errand (the startup sweep), without
	 * asking anybody: true once it is open. A host that asks for a Tailscale
	 * sign-in is let go of at once — no hold, no notice, nothing latched —
	 * and so is one that does not answer; a sign-in already standing, or an
	 * opening somebody else started, is not this errand's to wait on. False
	 * in each of those: the errand waits for the host to connect for a
	 * reason of the person's own.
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
					withoutLinks(failureText(failure)),
			);
			return false;
		}
	}

	/**
	 * The person's Cancel on a waiting sign-in, at whichever stage it is
	 * waiting. Latched until they retry.
	 */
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

	/**
	 * The person's Sign In Again: the latch goes, and the host is opened. A
	 * sign-in that does not finish latches again, by its own rule. Any other
	 * reason it fails is not latched: one the network gave (the host does not
	 * answer, the wait timed out) is the promise's rejection, the press's own
	 * failure to be said once, and the next command opens the host again; an
	 * opening let go of with the machine (`letGo`) is said to nobody. Anything
	 * else (ssh refusing the key, a host key that changed) goes back onto the
	 * notice, with its button.
	 */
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
			if (isLetGo(failure)) {
				console.warn(
					`[devhub] ${this.id}: Sign In Again's opening was let go of; ` +
						`nothing latched and nothing to say`,
				);
				return;
			}
			if (isTransportFailure(failure)) {
				console.warn(
					`[devhub] ${this.id}: Sign In Again could not reach the host ` +
						`(${withoutLinks(failureText(failure))}); not latched, and ` +
						`opened again on the next command`,
				);
				throw failure;
			}
			this.#signInFailed(
				`the connection after signing in: ${failureText(failure)}`,
			);
		});
	}

	/** The sign-in as it stands, link and all: for the notice and its buttons. */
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
			// Names and never values. A reading is written into a log and pasted
			// into an issue, and a person's login environment is where their
			// tokens are — but "which variables DevHub is putting on every remote
			// command" is exactly the question a wrong `PATH` or a missing
			// `LANG` raises, and it is answerable without reading one of them.
			loginEnvironmentNames: Object.keys(this.login ?? {}).sort(),
			lastFailure: this.lastFailure,
			// The link cut to its host: a reading goes into `devhub --metrics`,
			// logs and pasted issues, and a sign-in link is a one-time
			// credential. The notice reads it whole from `tailscaleSignIn()`.
			...(signIn === undefined
				? {}
				: { tailscaleSignIn: withoutSignInLinks(signIn) }),
		};
	}

	/**
	 * This computer woke, so the connection is asked before it is used.
	 *
	 * A master that slept often has a dead TCP connection under a live local
	 * socket: `ssh` hands new commands to it, and every one of them hangs until
	 * ssh gives the connection up (`AUTHENTICATION_READ_SECONDS`). So the
	 * machine is asked once, and everything for it waits on the answer as on
	 * any opening (`#open`). One that answers loses nothing. One that does not
	 * is dropped and connected again, whatever the connection carries
	 * (`docs/decisions/remote-ssh.md`).
	 *
	 * With nothing connected there is nothing to ask: the next command opens
	 * the machine, and asks a master that still stands.
	 */
	resumed(): void {
		this.#openAgain();
		if (!this.#standing.woke()) return;
		this.#master.forgetPid();
		this.#startOpening(true);
	}

	/**
	 * The person asks for the machine: it is opened now, and what its ssh asks
	 * is asked of them. A Tailscale sign-in that did not finish is begun again.
	 */
	async reach(): Promise<void> {
		this.#secrets?.askAgain?.(this.#host);
		this.#standing.personAsks();
		if (this.#standing.signIn?.kind === "failed")
			return this.retryTailscaleSignIn();
		await this.#gate();
	}

	/**
	 * An opening in flight across a sleep is let go of and started again.
	 *
	 * Its connection is likely dead under it — and a hold, which has no
	 * keepalive by design, would not notice for the forty minutes of its
	 * backstop, while every command on the host waited on it and its notice
	 * offered a link whose approval reached nothing. So it goes, without
	 * latching anything (nothing refused), and its waiters move to a new
	 * opening, which asks afresh — a new link, if Tailscale still wants one.
	 */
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
	 * Let go of the machine, for good.
	 *
	 * Nothing of this runtime's starts an ssh from here (`#letGo`), and what
	 * runs is ended — an opening waiting on a sign-in among it, which has no
	 * keepalive and would outlive DevHub — and waited for. Whoever waited is
	 * told why (`#letGoFailure`); of an opening nothing is latched, and nothing
	 * is said to the person.
	 *
	 * The master is left as it is, to exit by itself (`ControlPersist`):
	 * DevHub started again is on it at once. `dispose` ends it too.
	 */
	async letGo(why: LetGoReason): Promise<void> {
		// Nothing of the machine stands from here — no sign-in, no silence — so
		// whoever asks it is told that it was let go of, and not how it was.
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
	 * Let go of the machine, and of its master: settled once that is gone, which
	 * is where the host's next runtime begins (`SshRuntimeOptions.former`).
	 *
	 * After what ran, not before: an ssh still authenticating when the master
	 * was told to exit would be the next one.
	 *
	 * `ssh -O exit` rather than waiting out `ControlPersist`, because a host no
	 * Workspace uses any more should not be holding a socket open for ten
	 * minutes; what others run over the master (a terminal in the pty host, the
	 * hub) ends with it. No master is not a failure — it is the state this call
	 * exists to reach — so only a master that did not go by itself is reported.
	 */
	dispose(): Promise<void> {
		this.#gone ??= this.#letGoWithMaster();
		return this.#gone;
	}

	async #letGoWithMaster(): Promise<void> {
		const pid = this.#master.pid;
		await this.letGo("unused");
		try {
			// Behind the same check as every other ssh: the pinned client, and a
			// control directory an earlier ssh's masters were swept from.
			await this.#prepare();
			// The only ssh processes there are of a machine let go of: they reach
			// no machine, only the master here.
			await this.#master.exit(pid, (args, deadline) =>
				this.#toItsEnd(
					this.#ownSsh(args),
					deadline,
					new CancellationToken(),
					PROBE_LIMITS,
				),
			);
		} catch (failure: unknown) {
			// The client itself failed (`#prepare`): already said, and there is
			// no master this client could have made.
			this.lastFailure = failureText(failure);
		}
	}

	/**
	 * The directory the control socket is bound in, made once, 0700
	 * (`privateDirectory`).
	 *
	 * A control socket is a capability: anyone who can connect to it can run
	 * commands on the host as this user, without a key. So the directory is the
	 * owner's and nobody else's, and it is created before the first ssh rather
	 * than left to `ssh`, which would refuse with a message about a listener.
	 */
	#prepare(): Promise<void> {
		if (this.#prepared !== undefined) return this.#prepared;
		const prepared = (async () => {
			// Before anything looks at the control socket: until the host's former
			// runtime has ended, it is that one's.
			await this.#former;
			privateDirectory(this.#controlDirectory);
			await sshClientReady(
				this.#sshPath,
				this.#sshVersion,
				this.#localEnvironment,
			);
			// Before any master opens here: masters an earlier ssh made are
			// stopped (`controlDirectorySwept`). One that would not stop is
			// said, and this runtime goes on.
			const refused = await controlDirectorySwept(
				this.#controlDirectory,
				this.#sshPath,
				controlStamp(this.#sshVersion, this.#sshBuild),
				this.#localEnvironment,
			);
			if (refused.length > 0) this.lastFailure = refused.join("; ");
		})();
		this.#prepared = prepared;
		// Only a success is kept: the next operation asks again after a failure.
		prepared.catch((failure: unknown) => {
			if (this.#prepared === prepared) this.#prepared = undefined;
			this.lastFailure = failureText(failure);
		});
		return prepared;
	}

	/**
	 * The one place an ssh of this machine's is named, whoever starts it: a
	 * command run to its end (`#runSsh`), a stream, a terminal, the hub. None is
	 * once the machine is let go of, whatever was under way, so there is
	 * nothing for those who ask to check.
	 *
	 * The client's own working directory is nobody's business: a command's
	 * `cwd` is a `cd` in its script, on the other machine.
	 */
	#client(args: readonly string[]): OwnSshSpec {
		this.#refuseLetGo();
		return this.#ownSsh(args);
	}

	/** DevHub's ssh with `args`, whoever asks: `#client`'s, and the master's end. */
	#ownSsh(args: readonly string[]): OwnSshSpec {
		return {
			file: this.#sshPath,
			args,
			cwd: undefined,
			env: this.#localEnvironment,
			ownSsh: this.#host,
		};
	}

	#refuseLetGo(): void {
		if (this.#standing.ended !== undefined) throw this.#letGoFailure();
	}

	/** What whoever asks a machine that was let go of is told. */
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

	/**
	 * One ssh run to its end, and ended with the machine: `letGo` ends what
	 * runs here and waits for it, whatever token its caller gave it.
	 */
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
	 * `work` under a token that rings for its asker's `cancel` and for the
	 * machine let go of, which is what it is then refused with.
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
			if (isLetGo(failure)) this.#refuseLetGo();
			throw failure;
		} finally {
			for (const stop of unheld) stop();
		}
	}

	/**
	 * `runBounded` of DevHub's own ssh. The spawn itself failing (`ENOENT`,
	 * `EACCES`) is the client gone since it was checked, never a program
	 * missing on the host, which is what `unavailable` says of any other: it
	 * is said as a build without an ssh is (`sshClientGone`), and the next
	 * operation checks the client again.
	 */
	async #toItsEnd(...args: Parameters<typeof runBounded>): Promise<ExecResult> {
		try {
			return await runBounded(...args);
		} catch (failure: unknown) {
			if (!isClientSpawnFailure(failure)) throw failure;
			this.#prepared = undefined;
			const gone = sshClientGone(this.#sshPath);
			CLIENT_GONE.add(gone);
			this.#failed(gone, { answers: this.#standing.answers });
			throw gone;
		}
	}
}

/** The failures `#runSsh` raised for DevHub's own ssh gone (`sshClientGone`). */
const CLIENT_GONE = new WeakSet<object>();
