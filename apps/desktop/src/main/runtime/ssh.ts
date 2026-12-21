/**
 * A host behind OpenSSH, as a `Runtime`.
 *
 * What is *here* is only the transport and the things that are true of ssh and
 * of nothing else: one client process per operation, multiplexed over one
 * connection per host; the control socket and its 104-byte path arithmetic; the
 * session limit sshd imposes on a multiplexed connection; the forwards added to
 * a master that is already up; and the failures ssh itself has, as opposed to
 * the failures of the command it carried. Everything a machine does when you
 * run POSIX `sh` on it — the login environment, the filesystem operations, the
 * `HEAD` poll, the tmux install, the terminal launcher — is in
 * `remoteShellRuntime.ts`, because none of it knows what carried it.
 *
 * Two consequences of the architecture are worth stating up front, because they
 * are why `RemoteShellRuntime` composes scripts rather than argvs.
 *
 * **`ssh host -- a b c` does not deliver an argv.** OpenSSH joins its remaining
 * words with spaces and hands the string to the remote login shell. So every
 * operation composes a POSIX shell script itself, with `shellQuote`
 * (`quote.ts`) and nothing else, and hands ssh exactly one word.
 *
 * **What is bounded is the local ssh client.** `#send` hands `runBounded` — the
 * same function `LocalRuntime` uses for its children — an ssh command line, so
 * the byte caps, the silence watchdog, the cancellation and the process-group
 * kill are one implementation rather than two that agree for now. Killing the
 * client's process group is also what a deadline *means* across a network: the
 * client dies, the channel closes, and the remote command gets its `SIGHUP`
 * from sshd.
 */

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { childEnvironment } from "../shell/loginEnvironment.js";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import { RollingTally } from "../diagnostics/rollingTally.js";
import {
	errorWireAt,
	failureText,
	NamedFailure,
	withSummary,
} from "../../model/wire.js";
import {
	OperationDeadline,
	runBounded,
	type CommandOutput,
} from "../terminal/command.js";
import {
	CancellationToken,
	PortFailure,
	portFailure,
} from "../terminal/ports.js";
import {
	HUB_LOST,
	HUB_UNAVAILABLE,
	type HubRoute,
} from "../terminal/hubChild.js";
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
import { runtimeConnected } from "./connectivity.js";
import { shellQuote } from "./quote.js";
import {
	describeFailure,
	HEAD_WATCH_POLL_MS,
	lastLine,
	PROBE_LIMITS,
	PROBE_TIMEOUT_MS,
	RemoteShellRuntime,
	remoteScript,
	SCRIPT_MARKER,
	untilCancelled,
} from "./remoteShellRuntime.js";
import type {
	ExecRequest,
	ExecResult,
	LoopbackForward,
	MachineCommand,
	PtyRequest,
	Runtime,
	RuntimeCadence,
	RuntimeId,
	RuntimeReading,
} from "./runtime.js";
import type { HostTool, ToolDelivery } from "./toolDelivery.js";
import { sshHelperEnvironment } from "./bundledSsh.js";
import {
	controlDirectorySwept,
	controlStamp,
	isClientSpawnFailure,
	sshClientGone,
	sayUnsupportedOptions,
	sshClientReady,
} from "./sshClient.js";
import {
	heldConnectionEnd,
	nearTailscaleCheck,
	readTailscaleCheck,
	holdExit,
	TailscaleBanners,
	tailscaleSignInChanged,
	withoutLinks,
	type TailscaleCheck,
	type TailscaleSignIn,
} from "./tailscaleCheck.js";

export {
	errnoFromMessage,
	parseLoginEnvironment,
	remoteScript,
	unsupportedPlatformFailure,
} from "./remoteShellRuntime.js";

/** How many recent round trips a median is taken over. */
const LATENCY_SAMPLES = 16;
const A_MINUTE = 60 * 1000;

/**
 * The longest a control socket's path may be.
 *
 * `sun_path` is 104 bytes on macOS, including the terminating NUL, and OpenSSH
 * fails per-command with `unix_listener: path too long` when the expanded path
 * does not fit. Four bytes of headroom under 104 is the margin, and the check is
 * arithmetic at construction rather than a connection that goes wrong later.
 */
export const CONTROL_PATH_LIMIT = 100;

/**
 * How long OpenSSH expands `%C` to.
 *
 * A SHA-1 of `(local host, remote host, port, user)` in hex. It is a constant
 * because the length of the path is decided before any host is contacted.
 */
const CONTROL_TOKEN_LENGTH = 40;

/**
 * What the master adds to the path while it binds.
 *
 * `ControlMaster` listens on `<path>.<16 random characters>` and renames that
 * into place (OpenSSH's `muxserver_listen`), so the socket that must fit is
 * seventeen bytes longer than the one named.
 */
const CONTROL_BIND_SUFFIX = `.${"X".repeat(16)}`;

/** How long the multiplexed connection outlives the last command on it. */
const CONTROL_PERSIST = "10m";

/**
 * How many commands may be in flight through one ControlMaster at once.
 *
 * sshd's `MaxSessions` is 10 per connection by default, and a multiplexed
 * client that asks for an eleventh does not queue — it fails, with
 * `mux_client_request_session: send fds failed`, and OpenSSH exits 255 with
 * nothing on stdout, which is indistinguishable from the host being down. That
 * is what a packaged run measured: a close that failed twice at the terminal
 * step saying `DevHub cannot reach <host>` while the master was alive and
 * DevHub was running 155 execs a minute through it.
 *
 * Six rather than ten, because the master is shared with things DevHub did not
 * count: the reverse-forwarded control socket's channel, the local forward of
 * the remote extension host, the person's own `ssh` if they reuse it, and the
 * pty of every terminal and Agent, each of which holds a session for as long as
 * it is open. The headroom is the point — a limit that is exactly the server's
 * is a limit that is exceeded whenever anything else uses the connection.
 */
const MUX_SESSION_LIMIT = 6;

/**
 * How long opening a connection may take, Tailscale sign-in aside: today's
 * first command's budget, which is what used to bound it.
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

/** The master's liveness check: a keepalive this often, this many missed. */
const KEEPALIVE_SECONDS = 15;
const KEEPALIVE_MISSES = 3;

/**
 * How long OpenSSH waits on any read during authentication: the keepalive's
 * whole budget. A check held on a connection that keeps its keepalive — the
 * master's own, when a rule checks every connection — is lost after this.
 */
export const AUTHENTICATION_READ_SECONDS = KEEPALIVE_SECONDS * KEEPALIVE_MISSES;

/** How long a host whose hub could not be started goes without one. */
const HUB_RETRY_MS = 5 * 60_000;

/** The `HUB_*` code a failure from a hub child carries, if any. */
function hubFailureCode(failure: unknown): string | undefined {
	for (let at: unknown = failure; at instanceof Error; at = at.cause) {
		const code = (at as { code?: unknown }).code;
		if (code === HUB_UNAVAILABLE || code === HUB_LOST) return code;
	}
	return undefined;
}

/**
 * How many commands always run, however many long-lived sessions (ptys,
 * Agent journals) hold the master's slots. See `MuxSessions#commandMayStart`.
 */
const COMMANDS_ALWAYS_SERVED = 2;

/**
 * The sessions in flight through one host's ControlMaster.
 *
 * A counting semaphore, and it is here rather than in a general utility
 * because the thing it counts is specific: sshd's per-connection session
 * limit. Two ways in, because there are two kinds of caller and only one of
 * them can wait.
 *
 * `acquire` is for `exec`, which is a promise already and is the flood — the
 * reconcile loop, the repository poll, the head watch. It queues, in order,
 * and that queueing is the whole fix: a bounded number of round trips takes
 * marginally longer and always arrives, where an unbounded number fails and
 * reports the host as unreachable.
 *
 * `take` is for `spawnPty`, which is synchronous and must not wait: a person
 * pressed Ctrl+` and a terminal that queues behind a reconcile round is a
 * terminal that appears to hang. So a pty takes a slot whether or not one is
 * free — it may push the count over the limit — and holds it for its whole
 * life. The effect is that terminals and Agents are always served and execs
 * give way to them, which is the right order: one is a person waiting and the
 * other is a poll. Give way, not stop: a few commands always go, however many
 * long-lived sessions there are (`#commandMayStart`), because the messages to
 * an Agent and the reads of its state are commands too.
 */
export class MuxSessions {
	readonly #limit: number;
	readonly #waiting: ((release: () => void) => void)[] = [];
	/** Every session open: the commands and the long-lived ones. */
	#held = 0;
	/** The commands among them (`acquire`). */
	#commands = 0;

	constructor(limit: number = MUX_SESSION_LIMIT) {
		this.#limit = limit;
	}

	/** How many sessions are open through the master right now. */
	get held(): number {
		return this.#held;
	}

	/** How many commands are queued for a slot. */
	get waiting(): number {
		return this.#waiting.length;
	}

	/** A slot, when there is one. Release exactly once, in a `finally`. */
	acquire(): Promise<() => void> {
		if (this.#waiting.length === 0 && this.#commandMayStart()) {
			return Promise.resolve(this.#command());
		}
		// Counted in by the release that hands it the slot, not when it
		// resumes, so a count read in between is already true.
		return new Promise((resolve) => this.#waiting.push(resolve));
	}

	/** A slot now, free or not. See the class comment. */
	take(): () => void {
		return this.#hold(() => undefined);
	}

	/**
	 * Whether one more command may go now.
	 *
	 * Under the limit, always; at or over it, still while fewer than
	 * `COMMANDS_ALWAYS_SERVED` commands are in flight. Long-lived sessions
	 * take their slot without asking and keep it — six of them (three Agents'
	 * journals and three terminals) once filled the limit, and every command
	 * after that waited for one of them to close: six and a half minutes in
	 * which no message reached an Agent and no reply was read. A command over
	 * the limit that sshd does refuse is retried off the master
	 * (`isMuxFailure`), which is slower; one that never starts is a host that
	 * looks dead.
	 */
	#commandMayStart(): boolean {
		return this.#held < this.#limit || this.#commands < COMMANDS_ALWAYS_SERVED;
	}

	#command(): () => void {
		this.#commands += 1;
		return this.#hold(() => {
			this.#commands -= 1;
		});
	}

	#hold(onRelease: () => void): () => void {
		this.#held += 1;
		let released = false;
		return () => {
			// Idempotent because a pty's exit can be reported more than once and
			// a release that ran twice would let two extra sessions through.
			if (released) return;
			released = true;
			this.#held -= 1;
			onRelease();
			// Hand on every slot that is free now, in order.
			while (this.#waiting.length > 0 && this.#commandMayStart()) {
				this.#waiting.shift()?.(this.#command());
			}
		};
	}
}

/**
 * Whether ssh's own multiplexing is what refused, rather than the host.
 *
 * OpenSSH's mux client writes these to stderr and exits 255 with no stdout,
 * which `clientFailure` would otherwise read as "the host is unreachable" —
 * and that sentence sent a person to check a host that was answering fine.
 * The strings are the mux client's own (`mux_client_*`), plus the two the
 * master writes when it is going away underneath a command.
 */
export function isMuxFailure(result: ExecResult): boolean {
	if (result.code !== 255 || result.stdout.byteLength > 0) return false;
	const said = result.stderr.toString("utf8").toLowerCase();
	return (
		said.includes("mux_client") ||
		said.includes("control socket connect") ||
		said.includes("multiplexing") ||
		said.includes("session open refused")
	);
}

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
	 * The build of DevHub's tools that client came in (`bundledSshBuild`:
	 * the tools' key), recorded with the version in a control directory's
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
	/**
	 * DevHub's SSH secrets (`main/secrets/ssh/sshSecrets.ts`): the agent
	 * holding `[[ssh.keys]]`, and the askpass for a host with a password or
	 * passphrase to answer. Asked at every ssh, so a changed setting is
	 * used by the next one. Absent (tests, the PTY program): `BatchMode=yes`
	 * and the person's own environment, as ever.
	 */
	readonly secrets?: SshRuntimeSecrets;
}

/** What `SshRuntime` asks of DevHub's SSH secrets, per ssh it runs. */
export interface SshRuntimeSecrets {
	/**
	 * `names`: the host and the `HostName` ssh resolves it to, as its
	 * password prompt says them. `hostKeys`: where the host keys of this
	 * host's connections are known, its `ProxyJump` hops included
	 * (`HostKeys`); the agent signs for DevHub's own ssh only on a
	 * connection bound to one of those keys.
	 */
	connection(
		host: string,
		names: readonly string[],
		hostKeys: HostKeys,
	): {
		readonly askpass: boolean;
		readonly environment: Readonly<Record<string, string>>;
	};
}

/**
 * Where the host keys of DevHub's own ssh to a host are known: the names
 * known_hosts holds them under and the known_hosts files ssh reads
 * (`hostKeysOf`). DevHub's agent signs for that ssh only on a connection
 * bound to one of those keys (`main/secrets/ssh/sshSecrets.ts`).
 */
export interface HostKeys {
	readonly names: readonly string[];
	/** Empty: the default files. */
	readonly files: readonly string[];
}

/** One `ProxyJump` hop, as `ssh -G` prints it. */
export interface JumpHop {
	readonly host: string;
	readonly port: string | undefined;
}

/**
 * What `ssh -G <host>` printed (`resolved`) says of the host's keys: its
 * `HostKeyAlias` if it has one, else its alias and `HostName` (each also
 * as `[name]:port` off port 22, which a hashed line needs); the files of
 * `UserKnownHostsFile` and `GlobalKnownHostsFile`; and its `ProxyJump`
 * hops, whose ssh binds DevHub's agent to each hop's own key, to be asked
 * `-G` in turn (`hopArgv`).
 */
export function hostKeysOf(
	resolved: string,
	host: string,
): { names: string[]; files: string[]; hops: JumpHop[] } {
	const field = (name: string) =>
		new RegExp(`^${name} (.+)$`, "mu").exec(resolved)?.[1]?.trim();
	const alias = field("hostkeyalias");
	const hostName = field("hostname");
	const port = field("port");
	const plain =
		hostName === undefined || hostName === host ? [host] : [host, hostName];
	const names =
		alias !== undefined && alias !== "none"
			? [alias]
			: port === undefined || port === "22"
				? plain
				: [...plain, ...plain.map((name) => `[${name}]:${port}`)];
	const files = ["userknownhostsfile", "globalknownhostsfile"].flatMap(
		(name) => field(name)?.split(/\s+/u) ?? [],
	);
	const hops: JumpHop[] = [];
	const jump = field("proxyjump");
	if (jump !== undefined && jump !== "none")
		for (const hop of jump.split(",")) {
			const at = hop.lastIndexOf("@");
			const place = at < 0 ? hop : hop.slice(at + 1);
			const parsed =
				/^\[([^\]]+)\](?::(\d+))?$/u.exec(place) ??
				/^([^:]+)(?::(\d+))?$/u.exec(place);
			if (parsed !== null) hops.push({ host: parsed[1]!, port: parsed[2] });
		}
	return { names, files, hops };
}

/** `ssh -G` for a `ProxyJump` hop: its host, with its port when the hop names one. */
export function hopArgv(hop: JumpHop): string[] {
	return [...(hop.port === undefined ? [] : ["-p", hop.port]), "-G", hop.host];
}

/**
 * Where the control socket for a profile lives, or why it cannot.
 *
 * `<userData>/ssh/%C` is the first choice, because every other resource DevHub
 * keys on the profile and a second DevHub must not adopt the first one's
 * connection. On macOS that is well over a hundred characters under
 * `~/Library/Application Support/…` once the master's bind suffix is counted,
 * so `~/.devhub/ssh/<profile>/%C` is the named fallback — short on any
 * machine. If even that does not fit, this throws and says both numbers,
 * because the alternative is `ssh` failing on every command with a message
 * about a listener nobody asked for.
 */
export function chooseControlDirectory(
	userDataDirectory: string,
	home: string,
): string {
	const preferred = join(userDataDirectory, "ssh");
	if (fitsControlPath(preferred)) return preferred;
	const fallback = join(home, ".devhub", "ssh", profileTag(userDataDirectory));
	if (fitsControlPath(fallback)) return fallback;
	throw new Error(
		`no ssh control socket fits: ${controlPathOf(preferred)} and ` +
			`${controlPathOf(fallback)} are both longer than ${String(
				CONTROL_PATH_LIMIT,
			)} bytes`,
	);
}

/**
 * Which DevHub a fallback control directory belongs to.
 *
 * `%C` hashes the *connection* — local host, remote host, port, user — and
 * nothing about DevHub, so two profiles reaching the same host expand to the
 * same socket name. Under `<userData>/ssh` that is harmless, because the
 * directory is already the profile's; under the shared `~/.devhub/ssh` it
 * meant a second DevHub adopting the first one's master, which is the one
 * thing the preferred path exists to prevent. So the fallback carries the
 * profile too — eight hex characters of the user data directory, because the
 * whole reason this branch exists is that the full path was too long.
 */
function profileTag(userDataDirectory: string): string {
	return createHash("sha256")
		.update(userDataDirectory)
		.digest("hex")
		.slice(0, 8);
}

/**
 * The longest path OpenSSH will actually bind: `%C` at its expanded length,
 * plus the temporary suffix the master binds under first.
 */
export function controlPathOf(directory: string): string {
	return join(
		directory,
		"C".repeat(CONTROL_TOKEN_LENGTH) + CONTROL_BIND_SUFFIX,
	);
}

function fitsControlPath(directory: string): boolean {
	return (
		Buffer.byteLength(controlPathOf(directory), "utf8") <= CONTROL_PATH_LIMIT
	);
}

/**
 * The options DevHub sets on every ssh it runs, and why each one is here.
 *
 * `-F` is deliberately absent: the default `~/.ssh/config` is exactly what must
 * be read, because the host is usually an alias and not a hostname.
 * `StrictHostKeyChecking` is deliberately absent too — that is the person's
 * decision, and a runtime that quietly set it to `no` would be answering a
 * security question on their behalf. `ProxyCommand` and `ProxyJump` are left
 * alone because they are how a lot of real hosts are reached.
 *
 * `BatchMode=yes` is not a hardening flag, it is load-bearing: DevHub's own ssh
 * has no pane to prompt in, so it must fail rather than sit at a password
 * prompt no one can see. The one exception is `askpass`: a host DevHub has a
 * password or passphrase for (`docs/secrets.md`, "SSH") runs with
 * `BatchMode=no` and the askpass forced (`SSH_ASKPASS_REQUIRE=force`, in the
 * environment `SshRuntimeSecrets` gives), so every prompt goes to DevHub,
 * which answers it or refuses — never to a terminal. One password prompt:
 * a refused or wrong answer is not asked again.
 */
export function sshOptionArgv(
	// `undefined` is the one-off connection: no master, and said out loud
	// rather than left out, because a `~/.ssh/config` that sets `ControlMaster`
	// would otherwise put DevHub back on the master this call exists to avoid.
	// See `#run`'s mux retry.
	controlDirectory: string | undefined,
	/**
	 * What the ssh is for. `command`: a command, over the master. `open`: the
	 * one ssh that builds the master (`SshRuntime#open`) — banners on, because
	 * a Tailscale check is one. `hold`: the connection that waits for a
	 * Tailscale sign-in — banners on, and no read timeout, because OpenSSH
	 * bounds every read during authentication by `ServerAliveInterval` ×
	 * `ServerAliveCountMax` (45 s here) and a held authentication reads
	 * nothing until the person has signed in. Options, not appended
	 * overrides: ssh keeps the *first* value of a repeated `-o`.
	 */
	purpose: "command" | "open" | "hold" = "command",
	askpass = false,
): string[] {
	return [
		"-o",
		askpass ? "BatchMode=no" : "BatchMode=yes",
		...(askpass ? ["-o", "NumberOfPasswordPrompts=1"] : []),
		// A person's `LogLevel ERROR` would hide the banner the check is.
		...(purpose === "command" ? [] : ["-o", "LogLevel=INFO"]),
		...(controlDirectory === undefined
			? ["-o", "ControlMaster=no", "-o", "ControlPath=none"]
			: [
					"-o",
					"ControlMaster=auto",
					"-o",
					// Quoted: ssh splits an option's value at whitespace, and the
					// preferred directory is under `~/Library/Application Support`.
					`ControlPath="${join(controlDirectory, "%C")}"`,
					"-o",
					`ControlPersist=${CONTROL_PERSIST}`,
				]),
		...(purpose === "hold"
			? ["-o", "ServerAliveInterval=0"]
			: [
					"-o",
					`ServerAliveInterval=${String(KEEPALIVE_SECONDS)}`,
					"-o",
					`ServerAliveCountMax=${String(KEEPALIVE_MISSES)}`,
				]),
		"-o",
		"ConnectTimeout=10",
	];
}

/**
 * The sentence a host DevHub cannot log into gets, composed once.
 *
 * It is one sentence in one place because the state it describes is a real and
 * confusing one — the editor connects, because the SSH extension has a window
 * to ask for a password in, and git, terminals and Agents do not — and a reader
 * who meets it twice in two wordings will conclude they are two problems.
 */
export function unauthenticatedFailure(
	host: string,
	platform: NodeJS.Platform = process.platform,
): NamedFailure {
	// DevHub's ssh runs with `BatchMode=yes` and has no pane to prompt in, so
	// what changes this is a key, or a password or passphrase given to DevHub
	// (its askpass then answers: `docs/secrets.md`, "SSH"), which is a thing
	// a person does.
	//
	// On a Mac, first the other reason, which is DevHub's own: its ssh is
	// upstream OpenSSH, which cannot read a key's passphrase from the macOS
	// Keychain as Apple's `UseKeychain` does. A key that is on the host and
	// in the Keychain but not in the agent — the usual state after a login,
	// before a Terminal ssh has added it — is refused, and `ssh-copy-id`
	// would be the wrong advice for it. Said on every Mac, since nothing
	// DevHub reads tells which host's key that is.
	const keychain =
		platform === "darwin"
			? `${host} 用の鍵がすでに登録済みで、パスフレーズを macOS のキーチェーンに保存している場合、` +
				"DevHub の ssh はキーチェーンから読めません。" +
				"/usr/bin/ssh-add --apple-use-keychain ~/.ssh/<鍵> (またはログインのたびに " +
				"/usr/bin/ssh-add --apple-load-keychain) で鍵をエージェントに読み込み、" +
				"ワークスペースを開き直してください。そうでなければ、"
			: "";
	return new NamedFailure(
		withSummary(
			errorWireAt("workspace_unavailable"),
			`パスワードなしでは ${host} でコマンドを実行できません。${keychain}` +
				`${host} 用の鍵を登録し（ssh-copy-id ${host}）、ワークスペースを開き直してください。` +
				"パスワードや鍵のパスフレーズで入るホストなら、DevHub に預けることもできます: " +
				`パスワードはオリジン ssh://<HostName> のログイン情報（devhub --tell secrets logins add <参照> --origin ssh://<HostName> --user <ユーザー>）、` +
				"鍵は設定の [[ssh.keys]]、1Password など SSH_AUTH_SOCK と別の ssh-agent にある鍵は設定の [ssh] agent にそのソケットのパスです（docs/secrets.md の「SSH」）。預けたものが使われなかった理由（[ssh] agent に届かなかったなど）は devhub --tell secrets log に出ます。",
		),
	);
}

/**
 * What ssh says when the person's config does not parse for it
 * (`readconf.c`), each line `<file>[:] line N: …`: an unknown keyword (Apple's
 * `UseKeychain` above all), a key type, cipher, MAC or KEX it does not know.
 * Any of them is fatal: ssh ends with `terminating, N bad configuration
 * options` and exit 255.
 */
const CONFIG_REJECTED =
	/^(.+?):? line (\d+): (Bad configuration option: (\S+)|Bad key types '.*'\.?|Bad SSH2 .*)$/u;
const CONFIG_TERMINATING = /terminating, \d+ bad configuration options?/u;

/**
 * The person's ssh config, refused by DevHub's ssh: never "cannot reach".
 *
 * Read across all of stderr, not its last line: through a `ProxyJump` the
 * jump's refusal is followed by `Connection closed by UNKNOWN port 65535`.
 * `UseKeychain` is told its exact fix (`IgnoreUnknown UseKeychain` as the
 * first line of `~/.ssh/config`: the option applies only to what comes after
 * it); anything else is quoted as ssh said it.
 */
export function configRejectedFailure(
	host: string,
	code: number | null,
	stderr: string,
): NamedFailure | undefined {
	if (code !== 255) return undefined;
	const lines = stderr.split("\n").map((line) => line.trim());
	const rejected = lines.filter((line) => CONFIG_REJECTED.test(line));
	if (
		rejected.length === 0 &&
		!lines.some((line) => CONFIG_TERMINATING.test(line))
	) {
		return undefined;
	}
	const keychain = rejected.find(
		(line) => CONFIG_REJECTED.exec(line)?.[4]?.toLowerCase() === "usekeychain",
	);
	const said =
		keychain !== undefined
			? `DevHub の ssh は Apple 独自の ssh オプション UseKeychain を知らないため ` +
				`(${keychain})、${host} に接続しませんでした。` +
				"~/.ssh/config の最初の行に `IgnoreUnknown UseKeychain` を足してください " +
				"(Apple の ssh もこれを受け付けます)。それでも DevHub の ssh はキーチェーンから" +
				"パスフレーズを読めないので、鍵はエージェントに入れておいてください " +
				"(/usr/bin/ssh-add --apple-use-keychain ~/.ssh/<鍵>)。" +
				(rejected.length > 1
					? `ほかにも拒否されました: ${rejected.filter((line) => line !== keychain).join("; ")}。`
					: "")
			: `DevHub の ssh があなたの ssh の設定を受け付けなかったため、` +
				`${host} に接続しませんでした: ${rejected.length > 0 ? rejected.join("; ") : lastLine(stderr)}。` +
				"SSH のワークスペースは PATH の ssh ではなく、DevHub 自身の OpenSSH で動きます。";
	return new NamedFailure(
		withSummary(errorWireAt("workspace_unavailable"), said),
	);
}

export function hostKeyFailure(host: string): NamedFailure {
	// Accepting a host key is something a person does in a terminal.
	return new NamedFailure(
		withSummary(
			errorWireAt("workspace_unavailable"),
			`${host} のホスト鍵を DevHub は知りません。ターミナルで一度 ssh ${host} ` +
				`を実行して受け入れてください。`,
		),
	);
}

/**
 * A Tailscale sign-in that did not finish, and what DevHub does next: nothing,
 * until the person says to — asking again is another prompt, every round.
 */
export function signInFailure(host: string, reason: string): NamedFailure {
	return new NamedFailure(
		withSummary(
			errorWireAt("machine_sign_in_failed"),
			`${host} への接続を中止しました: Tailscale のサインインが完了しませんでした` +
				`（${reason}）。お知らせから再サインインしてください。`,
		),
	);
}

/** A host ssh could not reach: the network's, not a sign-in's. */
class UnreachableFailure extends NamedFailure {}

/**
 * Whether a failure is the way to the host — refused, timed out, unable to
 * answer — and not the sign-in's. An opening let go of is neither: nobody
 * is waiting on what it would say (`isLetGo`).
 */
function isTransportFailure(failure: unknown): boolean {
	return (
		failure instanceof UnreachableFailure ||
		(failure instanceof PortFailure && !isLetGo(failure))
	);
}

/** An opening let go of: DevHub quitting, the machine let go of. */
function isLetGo(failure: unknown): boolean {
	return failure instanceof PortFailure && failure.code === "cancelled";
}

export function unreachableFailure(host: string, stderr: string): NamedFailure {
	// Any link cut to its host: a connection of its own (the mux fallback's)
	// can meet a check, and a sign-in link is a one-time credential.
	const said = withoutLinks(lastLine(stderr));
	// The machine's own failure, by its code: what reads one as the machine
	// out of reach for now (an Agent's link, `machineFailed`) reads this.
	return new UnreachableFailure(
		withSummary(
			errorWireAt("machine_unavailable"),
			`${host} に到達できません${said.length === 0 ? "" : `: ${said}`}。`,
		),
	);
}

/**
 * What ssh itself said went wrong, as opposed to what the command said.
 *
 * ssh exits 255 for its own failures, and a remote command may also exit 255,
 * so the code alone is not the test: the client's failures are the ones that
 * produced no output at all and wrote something recognisable to stderr. Getting
 * this wrong in the safe direction means a strange remote exit status is
 * reported as a strange remote exit status, which is true.
 */
function clientFailure(
	host: string,
	result: ExecResult,
): NamedFailure | undefined {
	if (result.code !== 255 || result.stdout.byteLength > 0) return undefined;
	const stderr = result.stderr.toString("utf8");
	if (stderr.trim().length === 0) return undefined;
	const refused = configRejectedFailure(host, result.code, stderr);
	if (refused !== undefined) return refused;
	const text = stderr.toLowerCase();
	if (
		text.includes("permission denied") ||
		text.includes("no supported authentication") ||
		text.includes("too many authentication failures")
	) {
		return unauthenticatedFailure(host);
	}
	if (
		text.includes("host key verification failed") ||
		text.includes("remote host identification has changed")
	) {
		return hostKeyFailure(host);
	}
	return unreachableFailure(host, stderr);
}

/**
 * A `-L` forward DevHub is holding open on this host's ControlMaster.
 *
 * It is a *held* thing and not a fact that was true once, which is the whole
 * reason there is a registry: the forward dies with the master, `resumed()`
 * exists to kill the master, and VS Code asks for the endpoint again on every
 * reconnect. So each of those three has to be able to see the other two.
 */
interface HeldForward {
	readonly port: number;
	readonly remotePath: string;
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

interface ControlForward {
	readonly remote: string;
	readonly local: string;
	readonly cli: string;
	readonly onStatusChange?: (unreachable: string | undefined) => void;
	pid: number | undefined;
	unreachable: string | undefined;
}

/**
 * The log line for a session the master refused, retried on a connection
 * of its own: what ssh said, with any link cut to its host.
 */
export function muxFallbackWarning(id: string, stderr: string): string {
	return (
		`[devhub] ${id}: the ssh ControlMaster refused a session ` +
		`(${withoutLinks(lastLine(stderr))}); retrying without it`
	);
}

/** A sign-in as a reading may show it: its link, and links in its words, cut. */
function withoutSignInLinks(signIn: TailscaleSignIn): TailscaleSignIn {
	if (signIn.kind === "failed") {
		return { ...signIn, reason: withoutLinks(signIn.reason) };
	}
	const { url, ...rest } = signIn;
	return {
		...rest,
		said: withoutLinks(signIn.said),
		...(url === undefined ? {} : { url: withoutLinks(url) }),
	};
}

export class SshRuntime extends RemoteShellRuntime implements Runtime {
	readonly id: RuntimeId;
	readonly where: string;

	readonly #host: string;
	readonly #controlDirectory: string;
	readonly #sshPath: string;
	readonly #sshVersion: string;
	readonly #sshBuild: string;
	readonly #openTimeoutMs: number;
	readonly #ptyFactory: PtyFactory;
	readonly #baseEnvironment: Readonly<Record<string, string | undefined>>;
	readonly #secrets: SshRuntimeSecrets | undefined;
	/** The `HostName` ssh resolves the host to (`ssh -G`), once asked. */
	#hostName: string | undefined;
	/** Where its host keys are known (`hostKeysOf`, hops included), once asked. */
	#hostKeys: HostKeys | undefined;
	readonly #deliveries: Partial<Record<HostTool, ToolDelivery>>;

	readonly #latencies: number[] = [];
	/**
	 * Execs of the last minute, counted rather than listed: a rate is a count,
	 * and a list of every exec since launch is what this used to be. See
	 * `diagnostics/rollingTally.ts`.
	 */
	readonly #recentExecs = new RollingTally(A_MINUTE);
	#connected = false;
	#masterPid: number | undefined;
	#askedForMasterPid = false;
	#controlForward: ControlForward | undefined;
	#controlForwardTimer: ReturnType<typeof setInterval> | undefined;
	#checkingControlForward: Promise<void> | undefined;
	/** Sessions in flight through this host's ControlMaster. */
	readonly #sessions = new MuxSessions();
	/** How many commands the master refused and a one-off connection ran. */
	#muxFallbacks = 0;
	/** The `-L` forwards this runtime is holding, by their far end's path. */
	readonly #forwards = new Map<string, HeldForward>();
	/**
	 * The host's hub: not asked for, being made ready, ready to route through,
	 * or off until a time (it could not be started, and plain ssh is used).
	 */
	#hub:
		| { readonly kind: "disabled" }
		| { readonly kind: "idle" }
		| { readonly kind: "preparing" }
		| {
				readonly kind: "ready";
				readonly launch: HubRoute["launch"];
				readonly release: () => void;
		  }
		| { readonly kind: "off"; readonly until: number };
	/** The client checked and the control directory made and swept: once. */
	#prepared: Promise<void> | undefined;
	/** The person's ssh config, as `-G` refused it; asked again until it is not. */
	#configRefused: NamedFailure | undefined;
	/** The master's socket as ssh itself names it (`ssh -G`), asked once. */
	#controlSocketAsked: Promise<void> | undefined;
	#controlSocket: string | undefined;
	/** The socket has been there since the master last opened. */
	#controlSocketSeen = false;
	/**
	 * The one opening of the master in flight; every command waits on it.
	 * `abandoned` once something wiser than it started over (`resumed`): its
	 * waiters move to the next one rather than fail with it.
	 */
	#opening: Opening | undefined;
	/** Abandons the opening in flight: the machine is being let go of. */
	#openCancel = new CancellationToken();
	/**
	 * The person's Cancel on the opening in flight — one token for all of
	 * it, the hold and the connection after it alike, because either can be
	 * the one a notice with a Cancel button stands for.
	 */
	#personCancel: CancellationToken | undefined;
	/** Where this host's Tailscale sign-in stands, while there is one. */
	#signIn: TailscaleSignIn | undefined;

	/**
	 * DevHub's SSH secrets for this host now (`SshRuntimeSecrets`): asked at
	 * every ssh, under the alias and the `HostName` it resolves to.
	 */
	#connectionSecrets(): {
		readonly askpass: boolean;
		readonly environment: Readonly<Record<string, string>>;
	} {
		if (this.#secrets === undefined) return { askpass: false, environment: {} };
		const names =
			this.#hostName === undefined || this.#hostName === this.#host
				? [this.#host]
				: [this.#host, this.#hostName];
		return this.#secrets.connection(
			this.#host,
			names,
			this.#hostKeys ?? { names, files: [] },
		);
	}

	/** The environment every ssh to this host runs with. */
	get #localEnvironment(): Readonly<Record<string, string | undefined>> {
		const secrets = this.#connectionSecrets().environment;
		return Object.keys(secrets).length === 0
			? this.#baseEnvironment
			: { ...this.#baseEnvironment, ...secrets };
	}

	/** `sshOptionArgv`, with `BatchMode` off when this host is answered by the askpass. */
	#optionArgv(
		controlDirectory: string | undefined,
		purpose?: "command" | "open" | "hold",
	): string[] {
		return sshOptionArgv(
			controlDirectory,
			purpose,
			this.#connectionSecrets().askpass,
		);
	}

	constructor(options: SshRuntimeOptions) {
		super();
		this.#host = options.host;
		this.id = `ssh:${options.host}`;
		this.where = ` on ${options.host}`;
		this.#controlDirectory = options.controlDirectory;
		this.#sshPath = options.sshPath;
		this.#sshVersion = options.sshVersion;
		this.#sshBuild = options.sshBuild ?? "";
		this.#openTimeoutMs = options.openTimeoutMs ?? OPEN_TIMEOUT_MS;
		this.#ptyFactory = options.ptyFactory ?? openPty;
		// A copy, once: every command and pty for this host carries it to the
		// process host or the pty host. This machine's child environment
		// (`childEnvironment`), taken when the host is first reached, which is
		// after the login environment was imported (`startRuntimes`).
		// With DevHub's helpers named (`sshHelperEnvironment`) on every ssh,
		// never the compiled-in `/usr/libexec` ones.
		this.#baseEnvironment = {
			...(options.localEnvironment ?? childEnvironment()),
			...sshHelperEnvironment(this.#sshPath),
		};
		this.#secrets = options.secrets;
		this.#deliveries = {
			tmux: options.tmux,
			bash: options.bash,
			devhub: options.devhub,
			rg: options.rg,
			node: options.node,
		};
		this.#hub = options.hub === true ? { kind: "idle" } : { kind: "disabled" };
		if (!fitsControlPath(this.#controlDirectory)) {
			throw new Error(
				`the ssh control socket ${controlPathOf(this.#controlDirectory)} is ` +
					`longer than the ${String(CONTROL_PATH_LIMIT)} bytes a unix socket ` +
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
			reconcileIntervalMs: remoteReconcileIntervalMs(this.#medianRoundTripMs()),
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
			{
				file: this.#sshPath,
				args: [...this.#optionArgv(controlDirectory), this.#host, "--", script],
				// The client's own working directory is nobody's business: the
				// caller's `cwd` is a `cd` in the script, on the other machine.
				cwd: undefined,
				env: this.#localEnvironment,
				...(hub === undefined ? {} : { hub }),
			},
			request.deadline,
			request.cancel,
			request.limits,
			request.stdin,
			request.onOutput,
		);
	}

	protected override async run(request: ExecRequest): Promise<ExecResult> {
		const script = remoteScript(request);
		// The remote fork is invisible to `getAppMetrics`, so the count is the
		// only place it exists. Named with the host, so a reading says where.
		activityCounters.record(
			COUNTER.process(`${this.id}/${basenameOf(request.argv[0] ?? "")}`),
		);
		await this.#gate(request.cancel, request.deadline);
		const startedAt = Date.now();
		this.#recentExecs.record();
		let result: ExecResult;
		const route = this.#hubRoute(script);
		if (route !== undefined) {
			try {
				result = await this.#send(
					this.#controlDirectory,
					script,
					request,
					route,
				);
			} catch (failure: unknown) {
				this.#record(startedAt);
				if (hubFailureCode(failure) === HUB_UNAVAILABLE) {
					// Never ran: the same command, on an ssh session of its own.
					this.#hubFailed(failure);
					return this.run(request);
				}
				this.#connected = false;
				this.lastFailure = describeFailure(failure);
				// DevHub's own ssh gone (`#runSsh`) is said as it is: the
				// reason names the build's missing client, not the host.
				if (CLIENT_GONE.has(failure as object)) throw failure;
				// Said as the machine's: a hub that went away is the
				// connection to the host gone, which its sign-in may be
				// holding — never a bare code from the hub's own child.
				const signIn = this.#signIn;
				if (signIn?.kind === "failed")
					throw signInFailure(this.#host, signIn.reason);
				throw portFailure("unavailable", {
					detail: this.#connectionDetail(
						`${this.#host} でコマンドを実行中に、DevHub の接続が切れました。`,
					),
					cause: failure,
				});
			}
			this.#record(startedAt);
			this.#markConnected();
			if (result.code === 127) {
				const stderr = result.stderr.toString("utf8");
				if (stderr.includes(SCRIPT_MARKER)) {
					throw portFailure("unavailable", { detail: lastLine(stderr) });
				}
			}
			return result;
		}
		// Queued behind the other commands on this master, because sshd counts
		// sessions per connection and refuses the one over its limit. See
		// `MuxSessions`.
		const release = await this.#sessions.acquire();
		try {
			result = await this.#send(this.#controlDirectory, script, request);
		} catch (failure: unknown) {
			this.#record(startedAt);
			this.#connected = false;
			this.lastFailure = describeFailure(failure);
			throw failure;
		} finally {
			release();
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
				this.#record(startedAt);
				// The master is up — it is the one that had no room — so a
				// connection of its own that Tailscale held says nothing
				// about it.
				if (!(failure instanceof AsideChecked)) this.#connected = false;
				this.lastFailure = describeFailure(failure);
				throw failure instanceof AsideChecked ? failure.said : failure;
			}
		}
		this.#record(startedAt);
		const refused = clientFailure(this.#host, result);
		if (refused) {
			this.#connected = false;
			this.lastFailure = failureText(refused);
			throw refused;
		}
		this.#markConnected();
		// A program that is not there is `ENOENT` locally and a marker here; both
		// arrive at the caller as `unavailable`, which is the point of having a
		// contract rather than two runtimes that mostly agree.
		if (result.code === 127) {
			const stderr = result.stderr.toString("utf8");
			if (stderr.includes(SCRIPT_MARKER)) {
				throw portFailure("unavailable", { detail: lastLine(stderr) });
			}
		}
		this.#learnMasterPid();
		return result;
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
		pty.onExit(() => plan.ended());
		return pty;
	}

	/**
	 * The ssh client `spawnPty` opens, said rather than opened, for a PTY
	 * opened in the pty host. Its session slot is taken now and given back by
	 * `ended`, as `spawnPty` gives it back when its PTY exits.
	 */
	ptyPlan(request: PtyRequest): PtyPlan {
		this.#ptyGate();
		const login = this.login;
		if (login === undefined) {
			throw new Error(
				`a pseudo-terminal was asked for on ${this.#host} before DevHub had ` +
					`read that machine's login environment, so the program in it would ` +
					`run without the PATH the person's own shell has`,
			);
		}
		const script = remoteScript({
			argv: [request.file, ...request.args],
			cwd: request.cwd,
			env: { ...login, ...request.env },
		});
		// A control client on pipes goes through the hub when there is one:
		// the pty host's hub, one session for all of this host's terminals.
		const hub = request.pipes === true ? this.#hubRoute(script) : undefined;
		// A pty holds a session for as long as it is open, so it holds a slot
		// for as long as it is open. It takes one without waiting — see
		// `MuxSessions` — because a person pressed a key and an exec did not.
		// Idempotent already (`MuxSessions`), as `PtyPlan.ended` must be.
		const release = hub === undefined ? this.#sessions.take() : () => undefined;
		return {
			launch: {
				file: this.#sshPath,
				args: [
					...this.#optionArgv(this.#controlDirectory),
					request.pipes === true ? "-T" : "-tt",
					this.#host,
					"--",
					script,
				],
				// The ssh client runs here; the remote `cd` is in the script.
				cwd: homedir(),
				cols: request.cols,
				rows: request.rows,
				pixelWidth: request.pixelWidth,
				pixelHeight: request.pixelHeight,
				env: this.#localEnvironment,
				...(request.pipes === true ? { pipes: true } : {}),
				...(hub === undefined ? {} : { hub }),
			},
			ended: release,
		};
	}

	/**
	 * A command for this host, as a pty on this Mac runs it: `ssh -tt` over this
	 * host's master, with the host's login environment exported first. See
	 * `Runtime.commandFromHere`.
	 *
	 * The session it opens is the pty's, held for as long as that terminal is
	 * open, and it is not counted against `MuxSessions`: the process belongs to
	 * the workbench's pty host, not to DevHub, so DevHub never sees it end.
	 */
	async commandFromHere(command: MachineCommand): Promise<MachineCommand> {
		await this.#gate();
		const { login } = await this.describeRemote();
		return {
			file: this.#sshPath,
			args: [
				...this.#optionArgv(this.#controlDirectory),
				"-tt",
				this.#host,
				"--",
				remoteScript({
					argv: [command.file, ...command.args],
					env: { ...login, ...command.env },
				}),
			],
			// DevHub's helpers, as on every ssh it runs (`sshHelperEnvironment`),
			// and its SSH secrets for this host (`#connectionSecrets`).
			env: {
				...sshHelperEnvironment(this.#sshPath),
				...this.#connectionSecrets().environment,
			},
		};
	}

	/**
	 * `localhost:<port>` here reaching `localhost:<port>` on this host:
	 * `ssh -O forward -L <port>:localhost:<port>` on the master that is
	 * already up — a sign-in's command is running through it — and `-O
	 * cancel` of the same pair to close it. See `Runtime.forwardLoopbackPort`.
	 *
	 * Cancel-first, as `#forward` is: a master outlives the DevHub that
	 * started it, and answers a second forward of a pair it holds with
	 * success while binding nothing. Not probed afterwards as `#forward` is:
	 * nothing listens on the far end until the command does, and a probe
	 * that connected would be taken by the command for the browser.
	 */
	async forwardLoopbackPort(port: number): Promise<LoopbackForward> {
		await this.#prepare();
		const spec = `${String(port)}:localhost:${String(port)}`;
		await this.#mux("cancel", "-L", spec);
		const forwarded = await this.#mux("forward", "-L", spec);
		if (forwarded.code !== 0) {
			const said = lastLine(forwarded.stderr.toString("utf8"));
			this.lastFailure = said;
			throw new Error(
				`DevHub could not forward localhost:${String(port)} to ${this.#host}: ${said}`,
			);
		}
		return {
			to: this.#host,
			close: async () => {
				const cancelled = await this.#mux("cancel", "-L", spec);
				if (cancelled.code !== 0) {
					const said = lastLine(cancelled.stderr.toString("utf8"));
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
		const hub = this.#hubRoute(script);
		if (hub !== undefined) {
			// No session of its own: the hub's one carries it.
			return { file: this.#sshPath, args: [], cwd: undefined, env: {}, hub };
		}
		const release = this.#sessions.take();
		return {
			file: this.#sshPath,
			args: [
				...this.#optionArgv(this.#controlDirectory),
				"-T",
				this.#host,
				"--",
				script,
			],
			// The client's own working directory is nobody's business: the
			// caller's `cwd` is a `cd` in the script, on the other machine.
			cwd: undefined,
			env: this.#localEnvironment,
			release,
			refusal: (end) =>
				clientFailure(this.#host, { ...end, stdout: Buffer.alloc(0) }),
		};
	}

	/**
	 * The hub route for `script`, when the hub is ready; `undefined` otherwise
	 * — and the first call starts making it ready, without waiting for it:
	 * installing the hub's `devhub` is itself commands on this host, and they
	 * go the plain way meanwhile.
	 */
	#hubRoute(script: string): HubRoute | undefined {
		const hub = this.#hub;
		if (hub.kind === "ready") {
			return {
				key: `${this.id} ${this.#controlDirectory}`,
				launch: hub.launch,
				script,
			};
		}
		if (
			hub.kind === "idle" ||
			(hub.kind === "off" && Date.now() >= hub.until)
		) {
			this.#hub = { kind: "preparing" };
			void this.#prepareHub();
		}
		return undefined;
	}

	async #prepareHub(): Promise<void> {
		const program = await this.devhubProgram();
		if (program.kind !== "resolved") {
			console.warn(
				`[devhub] ${this.id}: no hub (${program.reason}); one ssh session per command`,
			);
			this.#hub = { kind: "off", until: Date.now() + HUB_RETRY_MS };
			return;
		}
		this.#hub = {
			kind: "ready",
			launch: {
				file: this.#sshPath,
				args: [
					...this.#optionArgv(this.#controlDirectory),
					"-T",
					this.#host,
					"--",
					`exec ${shellQuote(program.path)} __hub`,
				],
				env: this.#localEnvironment,
			},
			// The hub's own session, held for as long as it is routed through.
			release: this.#sessions.take(),
		};
	}

	/** The hub could not be started: plain ssh, and another try later. */
	#hubFailed(failure: unknown): void {
		const hub = this.#hub;
		if (hub.kind !== "ready") return;
		hub.release();
		this.#hub = { kind: "off", until: Date.now() + HUB_RETRY_MS };
		console.warn(
			`[devhub] ${this.id}: the hub is not available (${describeFailure(failure)}); ` +
				`one ssh session per command for ${String(HUB_RETRY_MS / 60_000)} minutes`,
		);
	}

	/** Take away every forward this runtime is holding, and forget them. */
	async #dropForwards(): Promise<void> {
		const held = [...this.#forwards.values()];
		this.#forwards.clear();
		for (const forward of held) {
			await this.#mux(
				"cancel",
				"-L",
				`${String(forward.port)}:${forward.remotePath}`,
			).catch(() => undefined);
		}
	}

	protected override async publishControlSocket(
		remote: string,
		local: string,
		cli: string,
		onStatusChange?: (unreachable: string | undefined) => void,
	): Promise<ControlForward> {
		const forward: ControlForward = {
			remote,
			local,
			cli,
			onStatusChange,
			pid: undefined,
			unreachable: undefined,
		};
		this.#controlForward = forward;
		const initial = this.#restoreControlForward(forward);
		this.#checkingControlForward = initial;
		await initial;
		this.#checkingControlForward = undefined;
		if (this.#controlForward !== forward) return forward;
		// An existing pane can call the shim without causing any new runtime
		// commands, so reconnection must be detected independently of execs.
		this.#controlForwardTimer = setInterval(() => {
			if (this.#checkingControlForward !== undefined) return;
			const checking = this.#checkControlForward(forward).finally(() => {
				this.#checkingControlForward = undefined;
			});
			this.#checkingControlForward = checking;
		}, 10_000);
		this.#controlForwardTimer.unref();
		return forward;
	}

	async #checkControlForward(forward: ControlForward): Promise<void> {
		try {
			const pid = await this.#readMasterPid();
			if (pid === undefined) {
				forward.pid = undefined;
				this.#setControlForwardStatus(
					forward,
					`SSH ControlMaster is not running on ${this.#host}`,
				);
				return;
			}
			if (pid !== forward.pid && this.#controlForward === forward) {
				await this.#restoreControlForward(forward);
			}
		} catch (failure: unknown) {
			forward.pid = undefined;
			this.lastFailure = describeFailure(failure);
			this.#setControlForwardStatus(forward, this.lastFailure);
		}
	}

	async #restoreControlForward(forward: ControlForward): Promise<void> {
		forward.pid = undefined;
		try {
			const before = await this.#readMasterPid();
			if (before === undefined)
				throw new Error("SSH ControlMaster is not running");
			const spec = `${forward.remote}:${forward.local}`;
			// A master can outlive DevHub, and sshd need not unlink stale
			// socket files. Clear both registrations before rebinding.
			await this.#mux("cancel", "-R", spec);
			const removed = await this.sh(`rm -f -- ${shellQuote(forward.remote)}`);
			if (removed.code !== 0)
				throw new Error(lastLine(removed.stderr.toString("utf8")));
			const result = await this.#mux("forward", "-R", spec);
			if (result.code !== 0)
				throw new Error(lastLine(result.stderr.toString("utf8")));
			const bound = await this.sh(`test -S ${shellQuote(forward.remote)}`);
			if (bound.code !== 0)
				throw new Error("nothing is listening at the remote socket");
			const probe = await this.sh(`${shellQuote(forward.cli)} --version`);
			if (probe.code !== 0)
				throw new Error(
					`DevHub did not answer: ${lastLine(probe.stderr.toString("utf8"))}`,
				);
			const after = await this.#readMasterPid();
			if (before !== after)
				throw new Error("SSH ControlMaster changed during forwarding");
			forward.pid = after;
			this.#setControlForwardStatus(forward, undefined);
		} catch (failure: unknown) {
			const reason = `DevHub's control socket could not be forwarded to ${forward.remote} on ${this.#host}: ${describeFailure(failure)}`;
			this.lastFailure = reason;
			this.#setControlForwardStatus(forward, reason);
		}
	}

	#setControlForwardStatus(
		forward: ControlForward,
		reason: string | undefined,
	): void {
		if (forward.unreachable === reason) return;
		forward.unreachable = reason;
		forward.onStatusChange?.(reason);
	}

	async #readMasterPid(): Promise<number | undefined> {
		const result = await this.#runSsh(
			{
				file: this.#sshPath,
				args: [
					...this.#optionArgv(this.#controlDirectory),
					"-O",
					"check",
					this.#host,
				],
				cwd: undefined,
				env: this.#localEnvironment,
			},
			OperationDeadline.in(PROBE_TIMEOUT_MS),
			new CancellationToken(),
			PROBE_LIMITS,
		);
		const pid = /pid=(\d+)/u.exec(
			result.stdout.toString("utf8") + result.stderr.toString("utf8"),
		)?.[1];
		return result.code === 0 && pid !== undefined ? Number(pid) : undefined;
	}

	/**
	 * One forward request to the ControlMaster: `forward`, or `cancel`.
	 *
	 * The direction and the pair are the forward's *name* to OpenSSH, so a
	 * cancel that named either differently would cancel nothing and report that
	 * it had. One function for both directions and both operations, because
	 * four places that compose this argv are four places for the name to drift.
	 */
	#mux(
		operation: "forward" | "cancel",
		direction: "-R" | "-L",
		spec: string,
	): Promise<CommandOutput> {
		return this.#runSsh(
			{
				file: this.#sshPath,
				args: [
					...this.#optionArgv(this.#controlDirectory),
					"-O",
					operation,
					direction,
					spec,
					this.#host,
				],
				cwd: undefined,
				env: this.#localEnvironment,
			},
			OperationDeadline.in(PROBE_TIMEOUT_MS),
			new CancellationToken(),
			PROBE_LIMITS,
		);
	}

	/**
	 * The one way onto this host: everything that would start an ssh that
	 * authenticates — a command, a stream, a pty, a command for the
	 * workbench's pty host — asks here first.
	 *
	 * A master that went away while the runtime still read connected used to
	 * be found by the commands themselves: each, with `ControlMaster=auto`,
	 * authenticated on its own, so after a check period ran out every command
	 * in flight met its own Tailscale check — a URL each, read by nobody —
	 * and hung to its deadline. So the master's socket is looked at before
	 * each one (a `stat`, on this Mac), and a socket that is gone is the
	 * runtime not connected, which is the gate's to open: once, for all of
	 * them.
	 */
	async #gate(
		cancel?: CancellationToken,
		deadline?: OperationDeadline,
	): Promise<void> {
		await this.#prepare();
		await this.#askControlSocket();
		// The person's config, as DevHub's ssh refused it: said, and nothing
		// opened, until `-G` reads it again without a refusal.
		if (this.#configRefused !== undefined) throw this.#configRefused;
		this.#noticeMasterGone();
		await this.#opened(cancel, deadline);
		// The master is up: its socket is there to be seen, and from now its
		// going is a master lost.
		this.#masterGone();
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
	/**
	 * What a refusal on this machine says: `otherwise`, or — while one waits —
	 * the Tailscale sign-in it waits on, which is what the person can act on.
	 */
	#connectionDetail(otherwise: string): string {
		return this.#signIn?.kind === "waiting"
			? `${this.#host} は Tailscale のサインイン待ちです。お知らせからサインインしてください。` +
					`終われば DevHub が接続します。`
			: otherwise;
	}

	#ptyGate(): void {
		const signIn = this.#signIn;
		if (signIn?.kind === "failed") {
			throw signInFailure(this.#host, signIn.reason);
		}
		this.#noticeMasterGone();
		const opening = this.#opening !== undefined || signIn !== undefined;
		if (!opening && (this.#connected || this.#socketThere())) return;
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
								`[devhub] ${this.id}: opening the host for a terminal failed: ${withoutLinks(describeFailure(failure))}`,
							);
						})
				: undefined;
		const waits = [running, asked].filter(
			(each): each is Promise<void> => each !== undefined,
		);
		const settled = waits.length === 0 ? undefined : Promise.allSettled(waits);
		throw portFailure("unavailable", {
			detail: this.#connectionDetail(
				`DevHub が ${this.#host} への接続を開いています。` +
					`つながればターミナルが接続します。`,
			),
			...(settled === undefined ? {} : { settled }),
		});
	}

	/**
	 * A master that was there is gone: the runtime is not connected. True
	 * when this is what found it.
	 */
	#noticeMasterGone(): boolean {
		if (!this.#connected || !this.#masterGone()) return false;
		console.warn(
			`[devhub] ${this.id}: the ssh master is gone; DevHub opens the host ` +
				`again before anything else goes there`,
		);
		this.#connected = false;
		this.#masterPid = undefined;
		this.#askedForMasterPid = false;
		// The next master makes it again; until it is seen, it is not gone.
		this.#controlSocketSeen = false;
		return true;
	}

	/**
	 * Whether the master's socket is gone: it was there once, and is not now.
	 * Not known is not gone, and neither is a path that has never been there
	 * — `ssh -G` naming a socket some other way than the connection makes it
	 * (a `%C` it did not expand, an ssh that differs) would otherwise read as
	 * a master lost before every command, and open the host for each.
	 */
	#masterGone(): boolean {
		if (this.#controlSocket === undefined) return false;
		return !this.#socketThere() && this.#controlSocketSeen;
	}

	/** Whether the master's socket can be seen now; seeing it is noted. */
	#socketThere(): boolean {
		const socket = this.#controlSocket;
		if (socket === undefined) return false;
		try {
			statSync(socket);
			this.#controlSocketSeen = true;
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * Where the master's socket is: `ssh -G` with DevHub's own options, which
	 * expands `%C` exactly as the connection will. Asked once — again only
	 * after it refused the person's config, so a fixed config is read.
	 *
	 * DevHub's own ssh always names it (`readconf.c` expands `%C` before
	 * `-G` prints), so an answer without it is an error in DevHub's build,
	 * said at that level. What `-G` says on stderr is read too: the person's
	 * config refused (`configRejectedFailure`, the runtime's failure), and an
	 * option this build does not support (`Unsupported option`: a fault in
	 * DevHub's build, said once per config line, `sayUnsupportedOptions`).
	 */
	#askControlSocket(): Promise<void> {
		this.#controlSocketAsked ??= this.#runSsh(
			{
				file: this.#sshPath,
				args: [...this.#optionArgv(this.#controlDirectory), "-G", this.#host],
				cwd: undefined,
				env: this.#localEnvironment,
			},
			OperationDeadline.in(PROBE_TIMEOUT_MS),
			new CancellationToken(),
			PROBE_LIMITS,
		).then(
			async (result) => {
				const stderr = result.stderr.toString("utf8");
				const refused = configRejectedFailure(this.#host, result.code, stderr);
				if (refused !== undefined) {
					this.#configRefused = refused;
					this.#controlSocketAsked = undefined;
					this.lastFailure = failureText(refused);
					console.error(`[devhub] ${this.id}: ${failureText(refused)}`);
					return;
				}
				this.#configRefused = undefined;
				sayUnsupportedOptions(stderr);
				const resolved = result.stdout.toString("utf8");
				const socket = /^controlpath (.+)$/mu.exec(resolved)?.[1]?.trim();
				// The name ssh's password prompt says (`<user>@<HostName>'s
				// password:`), for DevHub's logins (`#connectionSecrets`).
				this.#hostName = /^hostname (.+)$/mu.exec(resolved)?.[1]?.trim();
				// The host keys DevHub's agent signs for its ssh on (`hostKeysOf`),
				// each ProxyJump hop's asked of `-G` too.
				this.#hostKeys = await this.#askHostKeys(resolved);
				if (result.code === 0 && socket !== undefined && socket !== "none") {
					this.#controlSocket = socket;
					return;
				}
				console.error(
					`[devhub] ${this.id}: DevHub's ssh, asked with -G, did not name the control socket ` +
						`(${lastLine(stderr) || `exit ${String(result.code)}`}), ` +
						`which its own OpenSSH always does; a master that goes away is ` +
						`found by the command that needed it`,
				);
			},
			(failure: unknown) => {
				console.error(
					`[devhub] ${this.id}: asking DevHub's ssh with -G failed (${describeFailure(failure)}); ` +
						`a master that goes away is found by the command that needed it`,
				);
			},
		);
		return this.#controlSocketAsked;
	}

	/**
	 * Where the host keys of this host's connections are known: its own, from
	 * `-G`'s answer (`resolved`), and each `ProxyJump` hop's, asked `-G` in
	 * turn (one level: a hop's own hops are not followed). A hop `-G` cannot
	 * answer is known by its name as `ProxyJump` writes it.
	 */
	async #askHostKeys(resolved: string): Promise<HostKeys> {
		const own = hostKeysOf(resolved, this.#host);
		const hops = await Promise.all(
			own.hops.map(async (hop) => {
				const written = hostKeysOf(
					hop.port === undefined ? "" : `port ${hop.port}\n`,
					hop.host,
				);
				try {
					const result = await this.#runSsh(
						{
							file: this.#sshPath,
							args: [...this.#optionArgv(undefined), ...hopArgv(hop)],
							cwd: undefined,
							env: this.#localEnvironment,
						},
						OperationDeadline.in(PROBE_TIMEOUT_MS),
						new CancellationToken(),
						PROBE_LIMITS,
					);
					return result.code === 0
						? hostKeysOf(result.stdout.toString("utf8"), hop.host)
						: written;
				} catch {
					return written;
				}
			}),
		);
		return {
			names: [...new Set([own, ...hops].flatMap((one) => one.names))],
			files: [...new Set([own, ...hops].flatMap((one) => one.files))],
		};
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
				{
					file: this.#sshPath,
					args: [
						...this.#optionArgv(undefined, "open"),
						this.#host,
						"--",
						script,
					],
					cwd: undefined,
					env: this.#localEnvironment,
				},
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
			if (this.#connected) break;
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
			cancel: this.#openCancel.child(),
			abandoned: false,
			quiet,
			done: Promise.resolve(),
		};
		opening.done = this.#open(opening.cancel, () => opening.quiet).finally(
			() => {
				if (this.#opening === opening) this.#opening = undefined;
			},
		);
		// Waiters may all have gone; the failure is recorded regardless.
		opening.done.catch(() => undefined);
		this.#opening = opening;
		return opening;
	}

	/**
	 * Open the master: with today's options and today's budget — and when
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
		const latched = this.#signIn;
		if (latched?.kind === "failed") {
			throw signInFailure(this.#host, latched.reason);
		}
		// Under the opening's own token, so letting the machine go (`dispose`)
		// or starting over (`resumed`) ends it too — and is told apart from
		// the person's Cancel by which of the two is cancelled.
		const person = cancel.child();
		this.#personCancel = person;
		try {
			// A master already there is not proof the host answers — one that
			// slept can hold a dead connection — so it is left to the command
			// to show, and only an ssh that went there and back says connected.
			if ((await this.#readMasterPid()) !== undefined) return;
			if ((await this.#connect("open", cancel, person)) === "check") {
				if (quiet()) {
					throw new QuietlyChecked(
						`${this.#host} asks for a Tailscale sign-in; not asked for DevHub's own errand`,
					);
				}
				await this.#holdForSignIn(cancel, person);
				await this.#connect("after-sign-in", cancel, person);
			}
			this.#markConnected();
		} finally {
			if (this.#personCancel === person) this.#personCancel = undefined;
			// However it ended, nothing is waiting on a sign-in any more: a
			// prompt left standing would offer a dead link and a Cancel that
			// cancels nothing. A sign-in that did not finish stays, latched —
			// and an opening started in this one's place says its own.
			if (
				this.#signIn?.kind === "waiting" &&
				(this.#opening === undefined || this.#opening.cancel === cancel)
			) {
				this.#setSignIn(undefined);
			}
		}
	}

	/** One ssh that leaves a master behind. See `#open`. */
	async #connect(
		stage: "open" | "after-sign-in",
		cancel: CancellationToken,
		person: CancellationToken,
	): Promise<"connected" | "check"> {
		const own = person.child();
		const banners = new TailscaleBanners();
		// A character cut between two pieces is one character, not two.
		const decoder = new StringDecoder("utf8");
		let timedOut = false;
		// The connect budget, unless Tailscale is holding the connection for
		// the person: that wait is theirs, and only Tailscale bounds it. A
		// check passed gives the connection after it a budget of its own.
		const expire = () => {
			if (banners.check !== undefined && !banners.accepted) return;
			timedOut = true;
			own.cancel();
		};
		let timer = setTimeout(expire, this.#openTimeoutMs);
		let result: CommandOutput;
		try {
			result = await this.#runSsh(
				{
					file: this.#sshPath,
					args: [
						...this.#optionArgv(this.#controlDirectory, "open"),
						this.#host,
						"--",
						"exit 0",
					],
					cwd: undefined,
					env: this.#localEnvironment,
				},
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
			detail: `ssh to ${this.#host} did not connect within ${String(
				this.#openTimeoutMs / 1000,
			)} s.`,
		});
	}

	/**
	 * What ssh said went wrong, with any link in it cut to its host: a
	 * failure is shown and logged, and a sign-in link is a credential.
	 */
	#refused(result: CommandOutput, said?: string): NamedFailure {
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
	 * Let go of with the machine (`dispose`, `resumed`): nothing to latch.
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
			| { readonly result: CommandOutput; readonly said: string },
		check: TailscaleCheck,
		/** Tailscale said the check was passed before the connection ended. */
		accepted = false,
	): unknown {
		if (cancel.isCancelled) {
			return "failure" in end
				? end.failure
				: portFailure("cancelled", {
						detail: `the opening of ${this.#host} was let go of`,
					});
		}
		const asked =
			stage === "after-sign-in"
				? "Tailscale asked again for DevHub's own connection: "
				: "";
		if (person.isCancelled) {
			this.#signInFailed("cancelled");
		} else if (accepted) {
			// Signed in: whatever ended the connection after that, it was not
			// the sign-in, and saying it "did not finish" would be untrue.
			const failure =
				"failure" in end ? end.failure : this.#refused(end.result, end.said);
			console.warn(
				`[devhub] ${this.id}: Tailscale let the sign-in through, and then ` +
					`the connection ended (${withoutLinks(describeFailure(failure))}); ` +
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
						`failed (${withoutLinks(describeFailure(end.failure))}); not ` +
						`latched, and opened again on the next command`,
				);
				return this.#openFailed(end.failure);
			}
			this.#signInFailed(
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
						`was lost (${ended.said}); not latched, and opened again on the ` +
						`next command`,
				);
				return this.#openFailed(this.#refused(end.result, end.said));
			}
			this.#signInFailed(`${asked}${ended.reason}`);
		}
		return signInFailure(this.#host, this.#latchedReason());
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
		let result: CommandOutput;
		try {
			result = await this.#runSsh(
				{
					file: this.#sshPath,
					args: [
						...this.#optionArgv(undefined, "hold"),
						this.#host,
						"--",
						"exit 0",
					],
					cwd: undefined,
					env: this.#localEnvironment,
				},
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
				if (this.#signIn?.kind === "waiting") this.#setSignIn(undefined);
				return;
			case "cancelled":
				this.#signInFailed("cancelled");
				throw signInFailure(this.#host, this.#latchedReason());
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
			this.#setSignIn({
				kind: "waiting",
				host: this.#host,
				...check,
				...(withinSeconds === undefined ? {} : { withinSeconds }),
			});
		} else if (said === "accepted" && this.#signIn?.kind === "waiting") {
			this.#setSignIn(undefined);
		}
	}

	#latchedReason(): string {
		const signIn = this.#signIn;
		return signIn?.kind === "failed" ? signIn.reason : "unknown";
	}

	#signInFailed(said: string): void {
		const reason = withoutLinks(said);
		console.warn(
			`[devhub] ${this.id}: the Tailscale sign-in did not finish: ${reason}`,
		);
		this.#setSignIn({ kind: "failed", host: this.#host, reason });
	}

	#openFailed(failure: unknown): unknown {
		this.#connected = false;
		this.lastFailure = describeFailure(failure);
		const latched = this.#signIn;
		return latched?.kind === "failed"
			? signInFailure(this.#host, latched.reason)
			: failure;
	}

	#setSignIn(next: TailscaleSignIn | undefined): void {
		if (JSON.stringify(next) === JSON.stringify(this.#signIn)) return;
		this.#signIn = next;
		tailscaleSignInChanged(this.id);
	}

	/**
	 * The person's Cancel on a waiting sign-in, at whichever stage it is
	 * waiting — and DevHub's own on the way out. Latched until they retry.
	 */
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
		if (this.#connected) return true;
		if (this.#signIn !== undefined || this.#opening !== undefined) return false;
		await this.#prepare();
		await this.#askControlSocket();
		if (this.#connected) return true;
		if (this.#signIn !== undefined || this.#opening !== undefined) return false;
		try {
			await this.#startOpening(true).done;
			return true;
		} catch (failure: unknown) {
			console.info(
				`[devhub] ${this.id}: not opened for DevHub's own errand: ` +
					withoutLinks(describeFailure(failure)),
			);
			return false;
		}
	}

	/**
	 * DevHub is going: an opening in flight — a hold above all, which has no
	 * keepalive and would outlive DevHub — is let go of, as a machine let go
	 * of lets it go: nothing latched, nothing said to the person.
	 */
	letGoOfOpening(): void {
		this.#opening?.cancel.cancel();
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

	/**
	 * The person's Sign In Again: the latch goes, and the host is opened. A
	 * sign-in that does not finish latches again, by its own rule. Any other
	 * reason it fails is not latched: one the network gave (the host does not
	 * answer, the wait timed out) is the promise's rejection, the press's own
	 * failure to be said once, and the next command opens the host again; an
	 * opening let go of (DevHub quitting) is said to nobody. Anything else (ssh refusing the key, a host key that
	 * changed) goes back onto the notice, with its button.
	 */
	retryTailscaleSignIn(): Promise<void> {
		if (this.#signIn?.kind !== "failed") {
			console.warn(
				`[devhub] ${this.id}: Sign In Again, and no Tailscale sign-in had ` +
					`failed`,
			);
			return Promise.resolve();
		}
		this.#setSignIn(undefined);
		return this.#opened().then(undefined, (failure: unknown) => {
			if (this.#signIn !== undefined) return;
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
						`(${withoutLinks(describeFailure(failure))}); not latched, and ` +
						`opened again on the next command`,
				);
				throw failure;
			}
			this.#signInFailed(
				`the connection after signing in: ${describeFailure(failure)}`,
			);
		});
	}

	/** The sign-in as it stands, link and all: for the notice and its buttons. */
	tailscaleSignIn(): TailscaleSignIn | undefined {
		return this.#signIn;
	}

	reading(): RuntimeReading {
		return {
			id: this.id,
			connected: this.#connected,
			masterPid: this.#masterPid,
			medianRoundTripMs: this.#medianRoundTripMs(),
			reconcileIntervalMs: this.cadence.reconcileIntervalMs,
			execsLastMinute: this.#recentExecs.count(),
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
			...(this.#signIn === undefined
				? {}
				: { tailscaleSignIn: withoutSignInLinks(this.#signIn) }),
		};
	}

	/**
	 * The Mac woke up, so the ControlMaster is suspect until proven otherwise.
	 *
	 * A master that slept through a suspend usually has a dead TCP connection
	 * under a live local socket: `ssh` happily hands new commands to it and
	 * every one of them hangs and then fails, for as long as `ControlPersist`
	 * keeps the corpse around — which is minutes of rounds that cannot work,
	 * and (before `machineConditions`) minutes of a notice flapping about it.
	 * Nothing DevHub can ask distinguishes that master from a healthy one
	 * without paying a round trip, so it is not asked: the master is dropped,
	 * and the next command builds a new one, which costs one connection on a
	 * machine DevHub is about to talk to anyway.
	 *
	 * Only when nothing is in flight through it, and a held `-L` forward counts.
	 * Killing a master with an attached pty under it would take a person's
	 * terminal down to save a connection — the wrong trade every time — and a
	 * busy master is a master that is demonstrably working. A forward is the
	 * same kind of thing said about a different channel: a workbench is talking
	 * down it, and the ordering is real — a power event delivered *after* the
	 * workbench has already reconnected through a brand-new forward would
	 * otherwise destroy the very thing the reconnection just built. A forward
	 * that has stopped answering is cancelled by its owner, which is what lets
	 * this go back to dropping the master.
	 */
	resumed(): void {
		this.#openAgain();
		if (this.#sessions.held > 0 || this.#sessions.waiting > 0) return;
		if (this.#forwards.size > 0) return;
		this.#connected = false;
		this.#masterPid = undefined;
		this.#askedForMasterPid = false;
		void this.#exitMaster().catch((failure: unknown) => {
			// No master to exit is the state this call wants, not a failure; a
			// master that refused to go is a line in `devhub --metrics`.
			this.lastFailure = describeFailure(failure);
		});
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
			`[devhub] ${this.id}: the Mac woke while DevHub was still opening ` +
				`this host; starting the opening again`,
		);
		opening.abandoned = true;
		this.#opening = undefined;
		opening.cancel.cancel();
		if (this.#signIn?.kind === "waiting") this.#setSignIn(undefined);
	}

	#markConnected(): void {
		const was = this.#connected;
		this.#connected = true;
		if (!was) runtimeConnected(this.id);
	}

	/**
	 * Let go of the connection.
	 *
	 * `ssh -O exit` rather than waiting out `ControlPersist`, because a host no
	 * Workspace uses any more should not be holding a socket open for ten
	 * minutes. No master is not a failure — it is the state this call exists to
	 * reach — so only a master that refused to exit is reported.
	 */
	async dispose(): Promise<void> {
		// An opening in flight — a sign-in waiting among them — goes with it.
		this.#openCancel.cancel();
		this.#openCancel = new CancellationToken();
		this.#setSignIn(undefined);
		if (this.#controlForwardTimer !== undefined)
			clearInterval(this.#controlForwardTimer);
		this.#controlForwardTimer = undefined;
		this.#controlForward = undefined;
		await this.#checkingControlForward;
		this.#connected = false;
		this.#masterPid = undefined;
		// Read again on the next connection rather than remembered across one: a
		// person who fixes their `~/.profile` and reconnects has fixed it.
		this.forgetRemote();
		this.forgetLauncher();
		await this.#dropForwards();
		let result: CommandOutput;
		try {
			result = await this.#exitMaster();
		} catch (failure: unknown) {
			// The client itself failed (`#prepare`): already said, and there is
			// no master this client could have made.
			this.lastFailure = describeFailure(failure);
			return;
		}
		const said = result.stderr.toString("utf8");
		if (result.code !== 0 && !/no such file|no controlpath/iu.test(said)) {
			this.lastFailure = lastLine(said);
		}
	}

	async #exitMaster(): Promise<CommandOutput> {
		// Through the same gate as every other ssh: the pinned client, and a
		// control directory an earlier ssh's masters were swept from.
		await this.#prepare();
		return await this.#runSsh(
			{
				file: this.#sshPath,
				args: [
					...this.#optionArgv(this.#controlDirectory),
					"-O",
					"exit",
					this.#host,
				],
				cwd: undefined,
				env: this.#localEnvironment,
			},
			OperationDeadline.in(PROBE_TIMEOUT_MS),
			new CancellationToken(),
			PROBE_LIMITS,
		);
	}

	/**
	 * The multiplexed connection's pid, asked once.
	 *
	 * `ssh -O check` answers "Master running (pid=N)" without a round trip to the
	 * host — it talks to the local socket — which is why it can be afforded at
	 * all, and why it is not used to measure latency: it never leaves this Mac.
	 * The round-trip figure comes from the execs themselves, which do.
	 */
	#learnMasterPid(): void {
		if (this.#askedForMasterPid) return;
		this.#askedForMasterPid = true;
		void this.#readMasterPid()
			.then((pid) => {
				this.#masterPid = pid;
			})
			.catch((failure: unknown) => {
				this.lastFailure = describeFailure(failure);
			});
	}

	/**
	 * The directory the control socket is bound in, made once, 0700.
	 *
	 * A control socket is a capability: anyone who can connect to it can run
	 * commands on the host as this user, without a key. So the directory is the
	 * owner's and nobody else's, and it is created before the first ssh rather
	 * than left to `ssh`, which would refuse with a message about a listener.
	 */
	#prepare(): Promise<void> {
		if (this.#prepared !== undefined) return this.#prepared;
		const prepared = (async () => {
			await mkdir(this.#controlDirectory, { recursive: true, mode: 0o700 });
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
			this.lastFailure = describeFailure(failure);
		});
		return prepared;
	}

	/**
	 * `runBounded` of DevHub's own ssh. The spawn itself failing (`ENOENT`,
	 * `EACCES`) is the client gone since it was checked, never a program
	 * missing on the host, which is what `unavailable` says of any other: it
	 * is said as a build without an ssh is (`sshClientGone`), and the next
	 * operation checks the client again.
	 */
	async #runSsh(
		...args: Parameters<typeof runBounded>
	): Promise<CommandOutput> {
		try {
			return await runBounded(...args);
		} catch (failure: unknown) {
			if (!isClientSpawnFailure(failure)) throw failure;
			this.#prepared = undefined;
			this.#connected = false;
			const gone = sshClientGone(this.#sshPath);
			CLIENT_GONE.add(gone);
			this.lastFailure = describeFailure(gone);
			throw gone;
		}
	}

	#medianRoundTripMs(): number {
		const sorted = [...this.#latencies].sort((left, right) => left - right);
		return sorted[Math.floor(sorted.length / 2)] ?? 0;
	}

	#record(startedAt: number): void {
		this.#latencies.push(Date.now() - startedAt);
		if (this.#latencies.length > LATENCY_SAMPLES) this.#latencies.shift();
	}
}

/** The failures `#runSsh` raised for DevHub's own ssh gone (`sshClientGone`). */
const CLIENT_GONE = new WeakSet<object>();

function basenameOf(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}
