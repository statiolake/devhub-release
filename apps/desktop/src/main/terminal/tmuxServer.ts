/**
 * The tmux server on a socket: whether it is DevHub's and of its version, up
 * before anything is made on it, told this DevHub's environment, and what is
 * on it. A server is DevHub's by the marker its startup config sets, never by
 * its socket's name: one without it is refused, and never changed.
 *
 * What it remembers it remembers of one running server, and forgets when that
 * server dies (`serverDied`).
 */

import { settingsPath } from "../../model/menuPath.js";
import { TMUX_SOCKET } from "../../model/settingsSections.js";
import type { TmuxTerminalRuntimeOptions } from "./tmux.js";
import { PTY_SESSION_TARGET } from "../pty/tmux/names.js";
import { serverConfig } from "../pty/tmux/serverConfig.js";
import type { Runtime } from "../runtime/runtime.js";
import {
	OperationDeadline,
	parseLines,
	parseRecords,
	definedEnvironment,
	serverReach,
	FIELD_SEPARATOR,
	RECORD_SEPARATOR,
} from "./command.js";
import type { OneShotFiles } from "./oneShotFiles.js";
import {
	type SocketName,
	type PortFailure,
	CancellationToken,
	portFailure,
	type ClientInfo,
	type ReportAnomaly,
} from "./ports.js";
import { lookAtServer, type ServerLook, serverRuns } from "./serverLook.js";
import {
	serverEnvironmentSource,
	listedEnvironmentNames,
	sessionEnvironmentSource,
	historyLimitArgs,
	themeEnvironmentArgs,
} from "./serverEnvironment.js";
import {
	type TmuxClient,
	type TmuxOutput,
	tmuxSubcommand,
} from "./tmuxClient.js";
import {
	type MachineNames,
	machineWhere,
	machinePrefix,
} from "../../model/machineName.js";
import { joined } from "../../model/japaneseSpacing.js";
import {
	errorWireAt,
	NamedFailure,
	withReason,
	withSummary,
} from "../../model/failure.js";
import type { Reason } from "../../model/refusal.js";
import { RuntimeOperationGate } from "./operationGate.js";

/**
 * The tmux release a version names: DevHub's own build is the release plus
 * the upstream fixes it carries (`3.7c+devhub.3`, `scripts/build_tmux.py`).
 * What a server does with DevHub's commands is the release's, so a server of
 * the same release built without those fixes — the one an earlier DevHub
 * started — is still DevHub's to drive. Exported for its test.
 */
export function tmuxRelease(version: string): string {
	return version.split("+", 1)[0] ?? version;
}

/**
 * What a person is told when the terminal server DevHub was using dies: that
 * it ended unexpectedly, what went with it, and what happens next.
 *
 * tmux keeps no log unless its server is started with `-v`, which records
 * every byte of every pane, so the server's own last words are not here; the
 * technical half says which command saw it go.
 */
function serverDied(
	socket: string,
	subcommand: string,
	machine: MachineNames,
): NamedFailure {
	return new NamedFailure(
		withReason(
			withSummary(
				errorWireAt("operation_failed"),
				`${joined(machinePrefix(machine), "ターミナル用の")} tmux サーバーが予期せず終了しました。`,
			),
			{
				message:
					`${serverAt(machine, socket)} ended unexpectedly while DevHub was using it ("server exited unexpectedly", under \`${subcommand}\`). ` +
					"Every terminal and Agent that ran there has ended. DevHub starts a new server for what is opened next.",
				shown:
					"そこで動いていたターミナルとエージェントは、すべて終了しました。次に開いたものは、新しいサーバーで動きます。",
			},
		),
	);
}

/** The tmux server on `socket`, as an English sentence opens with it. */
const serverAt = (
	machine: Parameters<typeof machineWhere>[0],
	socket: string,
): string => `The tmux server on socket "${socket}"${machineWhere(machine)}`;

/** The tmux server on `socket`, as a sentence to the person opens with it. */
const serverOn = (
	machine: Parameters<typeof machinePrefix>[0],
	socket: string,
): string =>
	`${joined(machinePrefix(machine), "ソケット")}「${socket}」で動いている tmux サーバーは`;

/**
 * What a person is told about a running server that is not DevHub's tmux:
 * which socket, both versions, that nothing was stopped, and the one command
 * that clears it (`stop`). Exported for its test.
 */
export function serverVersionMismatch(
	socket: string,
	running: string,
	expected: string,
	machine: MachineNames,
	stop: string,
): Reason {
	const version = running.length > 0 ? `tmux ${running}` : "another tmux";
	return {
		message:
			`${serverAt(machine, socket)} is ${version}, not DevHub's own ${expected}. ` +
			`When its sessions are done, stop it with \`${stop}\` and DevHub starts its own. ` +
			"DevHub leaves it running: an earlier DevHub started it with the tmux on the PATH, most likely, and its Agents are yours to end.",
		shown:
			`${serverOn(machine, socket)} ${running.length > 0 ? `tmux ${running}` : "別の tmux"} で、DevHub の tmux ${expected} ではありません。以前の DevHub が PATH の tmux で起動したものと思われます。` +
			`中のエージェントやターミナルを終えてから \`${stop}\` で止めると、DevHub が自分の tmux を起動します。`,
	};
}

/** One attached client: the tty it draws on and the session it is showing. */
const CLIENT_FIELDS = ["#{client_tty}", "#{client_session}"];
const CLIENT_FORMAT = CLIENT_FIELDS.join(FIELD_SEPARATOR) + RECORD_SEPARATOR;

/** The commands of one operation: on one socket, in one time, for one asker. */
export interface ServerCalls {
	readonly socket: SocketName;
	readonly cancel: CancellationToken;
	readonly deadline: OperationDeadline;
	/** `stdin`: what the client reads (`source-file -`). */
	run(args: readonly string[], stdin?: Uint8Array): Promise<TmuxOutput>;
	/** What it said, its refusal thrown. */
	must(args: readonly string[]): Promise<TmuxOutput>;
	/** `must`, of a server that may not be running: undefined where none is. */
	ifUp(
		args: readonly string[],
		stdin?: Uint8Array,
	): Promise<TmuxOutput | undefined>;
	/** The same with a time of its own, from now. */
	again(): ServerCalls;
}

export class TmuxServer {
	private readonly gate = new RuntimeOperationGate();
	private effective: SocketName | undefined;
	/** One in-flight bring-up per socket, shared by concurrent callers. */
	private readonly serverBootstraps = new Map<
		SocketName,
		Promise<ServerLook>
	>();
	/**
	 * The server (by socket) this DevHub has stated its environment to, by
	 * pid (`stateServerEnvironment`): a server keeps what it was told for its
	 * life, so a bring-up states it to each server once, and
	 * `publishSettings` the theme again on a change.
	 */
	private readonly environmentStatedTo = new Map<SocketName, string>();
	/**
	 * The socket whose running server answered `serverVersion`.
	 *
	 * Every operation begins by checking it, and a server's version cannot
	 * change while it runs, so once is enough; a socket with no server is
	 * asked again next time, since the server DevHub then starts is its own.
	 */
	private acceptedServerOn: SocketName | undefined;
	/** The sockets whose server's death was said, until one answers there. */
	private readonly deathSaidOn = new Set<SocketName>();
	constructor(
		private readonly o: {
			readonly client: TmuxClient;
			readonly files: OneShotFiles;
			/** The machine it is on. */
			readonly host: Runtime;
			/** The configured `runtimes.tmux_socket_name`; undefined when it is not one. */
			readonly socket: SocketName | undefined;
			readonly timeoutMs: number;
			/** `TmuxTerminalRuntimeOptions.serverVersion`. */
			readonly version: string | undefined;
			readonly themeEnvironment: NonNullable<
				TmuxTerminalRuntimeOptions["themeEnvironment"]
			>;
			readonly reportAnomaly: ReportAnomaly;
		},
	) {
		this.effective = o.socket;
	}

	/** The socket this DevHub's PTYs are on (`runtimes.tmux_socket_name`). */
	socket(): SocketName {
		if (!this.effective) throw portFailure("failed");
		return this.effective;
	}

	/** Whether there is a usable socket name at all. */
	get hasSocket(): boolean {
		return this.effective !== undefined;
	}

	setSocket(socket: SocketName): void {
		this.effective = socket;
	}

	/** The commands of one operation on `socket`, from now. */
	calls(
		socket: SocketName,
		cancel: CancellationToken,
		deadline = OperationDeadline.in(this.o.timeoutMs),
	): ServerCalls {
		const run: ServerCalls["run"] = async (args, stdin) => {
			const output = await this.o.client.run(
				socket,
				args,
				cancel,
				deadline,
				stdin,
			);
			if (output.success) this.deathSaidOn.delete(socket);
			if (output.noServer && this.acceptedServerOn === socket)
				this.acceptedServerOn = undefined;
			return output;
		};
		return {
			socket,
			cancel,
			deadline,
			run,
			must: async (args) => {
				const output = await run(args);
				if (!output.success) throw output.refusal();
				return output;
			},
			ifUp: async (args, stdin) => {
				const output = await run(args, stdin);
				if (output.success) return output;
				if (output.noServer) return undefined;
				throw output.refusal();
			},
			again: () => this.calls(socket, cancel),
		};
	}

	/**
	 * Hold the permit of an ordinary operation while `work` acts on the
	 * socket: no socket change begins until it is done, and it does not begin
	 * while one is under way. `on`: another socket than DevHub's own.
	 */
	async holding<T>(
		cancel: CancellationToken,
		work: (at: ServerCalls) => Promise<T>,
		on?: SocketName,
	): Promise<T> {
		const release = await this.gate.acquireOperation(cancel);
		try {
			return await work(this.calls(on ?? this.socket(), cancel));
		} finally {
			release();
		}
	}

	/** The same, on a server of DevHub's version or none (`ensureVersion`). */
	operation<T>(
		cancel: CancellationToken,
		work: (at: ServerCalls) => Promise<T>,
		on?: SocketName,
	): Promise<T> {
		return this.holding(
			cancel,
			async (at) => {
				await this.ensureVersion(at);
				return work(at);
			},
			on,
		);
	}

	/**
	 * Exclusive access for a socket change.
	 *
	 * The caller holds this across the whole transition — inventory the old
	 * socket, adopt the new one, commit the effective name — so no ordinary
	 * operation can create a session on the socket being left behind.
	 */
	beginTransition(cancel: CancellationToken): Promise<() => void> {
		return this.gate.acquireTransition(cancel);
	}

	/**
	 * Whether the server with this pid has been told this DevHub's
	 * environment, so that a pane can be made on it (`ensureServer`).
	 */
	hasEnvironment(socket: SocketName, serverPid: string): boolean {
		return (
			serverPid !== "" && this.environmentStatedTo.get(socket) === serverPid
		);
	}

	/**
	 * Refuse a running server that is not the tmux this runtime runs.
	 *
	 * The executable is DevHub's own (`bundledTmux.ts`, or the one delivered to
	 * a host), so the client needs no `-V`. The server may not be: one an
	 * older DevHub started with the tmux on the PATH (Homebrew's, Ubuntu's 3.4)
	 * outlives it, and a tmux server keeps its own version whatever client
	 * talks to it — format expansion, control mode and the rest are the
	 * server's, so a 3.7c client of a 3.4 server still gets 3.4's escaped
	 * separators and blank control-mode panes. Such a server is refused with a
	 * sentence naming both versions and what to do, and is never stopped by
	 * DevHub: its sessions may be running Agents, which are the person's to end.
	 *
	 * No server is not a mismatch (DevHub starts its own), and a server that
	 * will not answer is left to the look that follows, which says why.
	 */
	async ensureVersion(at: ServerCalls): Promise<void> {
		const expected = this.o.version;
		if (expected === undefined || this.acceptedServerOn === at.socket) return;
		const output = await at.run(["display-message", "-p", "#{version}"]);
		if (!output.success) return;
		const running = parseLines(output.stdout)[0] ?? "";
		if (tmuxRelease(running) !== tmuxRelease(expected)) {
			throw portFailure("incompatible", {
				reason: serverVersionMismatch(
					at.socket,
					running,
					expected,
					this.o.host.names,
					this.o.client.personCommand(at.socket, ["kill-server"]),
				),
			});
		}
		this.acceptedServerOn = at.socket;
	}

	/**
	 * Refuse the server on `socket` as not known to be DevHub's: one that does not
	 * carry its mark, or did not answer when asked for it.
	 */
	foreign(socket: SocketName): PortFailure {
		const machine = this.o.host.names;
		const stop = this.o.client.personCommand(socket, ["kill-server"]);
		return portFailure("conflict", {
			reason: {
				message:
					`${serverAt(machine, socket)} is not DevHub's: it does not carry DevHub's mark. DevHub leaves it alone and can run nothing there. ` +
					`When what runs on it is done, stop it with \`${stop}\`, or name another tmux socket in DevHub's settings (runtimes.tmux_socket_name).`,
				shown:
					`${serverOn(machine, socket)}、DevHub が起動したものではないため使用しません。` +
					`中のプログラムを終えてから \`${stop}\` で止めるか、${settingsPath("Terminal", TMUX_SOCKET)} で別の名前にしてください。`,
			},
		});
	}

	/** What is on the server (`lookAtServer`); one not DevHub's is refused. */
	async look(at: ServerCalls): Promise<ServerLook> {
		const seen = await lookAtServer(at);
		if (seen === "wrong") throw this.foreign(at.socket);
		return seen;
	}

	/**
	 * Every attached client on the socket, which is every terminal on screen.
	 *
	 * A client is a terminal somebody is looking at, so this number is the one
	 * fact that says whether clients are leaking: it must never exceed the
	 * terminals that are open. A client that outlived its terminal is invisible
	 * everywhere else — it holds no window of its own, and the session it
	 * attached to looks exactly the same with it there — so counting them is
	 * how the leak becomes something a person can see (`devhub --metrics`).
	 *
	 * No server means no clients: an app that has not started a terminal yet is not a failure.
	 */
	async listClients(
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<ClientInfo[]> {
		const output = await this.calls(this.socket(), cancel, deadline).ifUp([
			"list-clients",
			"-F",
			CLIENT_FORMAT,
		]);
		if (output === undefined) return [];
		return parseRecords(output.stdout, CLIENT_FIELDS.length).map((record) => ({
			tty: record[0] ?? "",
			session: record[1] ?? "",
		}));
	}

	/**
	 * Bring the socket up, and do it once at a time.
	 *
	 * Attaching takes a *shared* permit, because two surfaces attaching at once
	 * is normal. Bringing a socket up is not shareable: the second caller sees
	 * a server that exists with its marker not yet written and reads that as
	 * somebody else's tmux — which is how a workspace terminal failed on the
	 * first launch after the socket was empty, while the scratch one succeeded.
	 *
	 * Concurrent callers therefore share one attempt, which is none of
	 * theirs: it has its own time and its own permit, and goes on when the
	 * caller it began for is abandoned, which leaves at once. The result is not cached: a server can be killed underneath
	 * the app between two operations, so the next operation still verifies for
	 * itself.
	 */
	async ensureServer(at: ServerCalls): Promise<ServerLook> {
		const inFlight = this.serverBootstraps.get(at.socket);
		if (inFlight) {
			await unlessAbandoned(at.cancel, inFlight);
			// Its listing was read for another caller, which may since have
			// made a session: this one reads its own.
			return this.look(at);
		}
		at.cancel.check();
		// Granted at once: the caller holds one.
		const attempt = this.holding(
			new CancellationToken(),
			(own) => this.bringServerUp(own),
			at.socket,
		).finally(() => {
			this.serverBootstraps.delete(at.socket);
		});
		this.serverBootstraps.set(at.socket, attempt);
		return unlessAbandoned(at.cancel, attempt);
	}

	/**
	 * The server up and DevHub's, answering what it read of the server
	 * (`look`) as of after the last thing it did.
	 */
	private async bringServerUp(at: ServerCalls): Promise<ServerLook> {
		let server = await this.look(at);
		// A server this DevHub starts is started with its environment
		// (`startServer`).
		const started = !serverRuns(server);
		if (started) {
			await this.startServer(at);
			server = await this.look(at);
		}
		// A server started by an earlier DevHub was started with that DevHub's
		// environment and theme; this one's are stated before any pane it
		// goes on to make — once per server, which keeps them for its life.
		const pid = server.serverPid;
		if (pid === "" || this.environmentStatedTo.get(at.socket) !== pid) {
			if (!started || pid === "") await this.stateServerEnvironment(at);
			if (pid !== "") this.environmentStatedTo.set(at.socket, pid);
		}
		return server;
	}

	/**
	 * Start the server, from DevHub's own configuration.
	 *
	 * tmux reads `-f` only while creating a new server; against one another
	 * program has started since the look that found none, `start-server` does
	 * nothing at all, and the look that follows says whose it is. So nothing
	 * is ever changed on a server DevHub does not own.
	 */
	private async startServer(at: ServerCalls): Promise<void> {
		const config = await this.o.files.create(
			"devhub-tmux-bootstrap",
			serverConfig(),
		);
		try {
			const output = await this.o.client.starting(
				at.socket,
				config.path,
				// A new server's global environment is the environment of
				// the client that started it, so the theme is in the very
				// first pane as well.
				this.serverEnvironment(),
				["start-server"],
				at.cancel,
				at.deadline,
			);
			if (!output.success) throw output.refusal();
		} finally {
			await this.o.files.discard(config);
		}
	}

	/**
	 * Make the server's global environment this DevHub's (`serverEnvironment`),
	 * whole: what a server started now would hold.
	 *
	 * A server outlives the DevHub that started it, and its global environment
	 * is that DevHub's, read when it started. Every pane made later is given
	 * it — everything but PATH, which is the client's (`PaneTools.path`), and the
	 * session's own `-e` variables — so a login environment that was broken
	 * then (`loginEnvironment.ts`: a version manager's variables missing, say)
	 * stayed broken in every Agent and terminal started after DevHub was
	 * started again to fix it. Stated here, before any pane this DevHub makes
	 * on the server, a pane gets this DevHub's environment. What runs already
	 * keeps its own: a terminal the person has open is left as it is.
	 *
	 * A session's own variables shadow the global ones, so the PTY session's
	 * are taken off with it: what `new-session -e` kept there, and the
	 * `update-environment` ones (`SSH_AUTH_SOCK` among them), which tmux sets
	 * on the session again from each client that attaches — this DevHub's.
	 */
	private async stateServerEnvironment(at: ServerCalls): Promise<void> {
		const listing = await at.ifUp(["show-environment", "-g"]);
		if (listing === undefined) return;
		// The PTY session's own variables, which shadow the global ones: an
		// earlier DevHub's, kept by `new-session -e` (`sessionEnvironmentRemoved`).
		// No session yet: nothing to take off.
		const session = await at.run([
			"show-environment",
			"-t",
			PTY_SESSION_TARGET,
		]);
		const source =
			serverEnvironmentSource(
				this.serverEnvironment(),
				listedEnvironmentNames(listing.stdout.toString("utf8")),
			) +
			(session.success
				? sessionEnvironmentSource(
						listedEnvironmentNames(session.stdout.toString("utf8")),
					)
				: "");
		await at.ifUp(["source-file", "-"], Buffer.from(source, "utf8"));
	}

	/** `TmuxTerminalRuntime.publishSettings`. */
	async stateSettings(at: ServerCalls, historyLines: number): Promise<void> {
		const theme = themeEnvironmentArgs(this.o.themeEnvironment());
		await at.ifUp([
			...historyLimitArgs(historyLines),
			...(theme.length === 0 ? [] : [";", ...theme]),
		]);
	}

	/**
	 * What a DevHub server's global environment is: the client's
	 * (`TmuxClient.environment`) with the theme over it. A server DevHub starts is
	 * started with it, and one an earlier DevHub started is told it
	 * (`stateServerEnvironment`).
	 */
	private serverEnvironment(): Record<string, string> {
		return {
			...definedEnvironment(this.o.client.environment()),
			...this.o.themeEnvironment(),
		};
	}

	/**
	 * The machine's PTY stream (its one control client, `machineWatch.ts`)
	 * ended because the server went away under it (`serverReach` read its
	 * reason as `server_lost`). Said as the same one event a command that
	 * saw it says, unless DevHub was ending that server itself. True when it
	 * is the server's loss, which its panes go with.
	 */
	streamLost(reason: string): boolean {
		if (serverReach(Buffer.from(reason))?.kind !== "server_lost") return false;
		const socket = this.socket();

		if (this.o.client.mayHaveEnded(socket)) return false;
		this.serverDied(socket, ["attach-session"]);
		return true;
	}

	/**
	 * The server DevHub was using went away under a command, and DevHub was
	 * not ending it: it died, and every terminal and Agent session on it
	 * ended with it. Said, never only survived: the caller goes on as with no
	 * server, and the next thing opened starts a new, empty one, which is
	 * exactly what would otherwise hide the loss.
	 *
	 * Once per server, though every command under way and the machine's
	 * stream see it go. The next server is version-checked as the new server
	 * it is.
	 */
	serverDied(socket: SocketName, args: readonly string[]): void {
		if (this.acceptedServerOn === socket) this.acceptedServerOn = undefined;
		if (this.deathSaidOn.has(socket)) return;
		this.deathSaidOn.add(socket);
		this.o.reportAnomaly(
			serverDied(socket, tmuxSubcommand(args), this.o.host.names),
			"ターミナル用の tmux サーバーの維持",
		);
	}
}

/**
 * What `work` answers, or the cancellation as soon as the operation is
 * abandoned: `work` is shared, and goes on.
 */
async function unlessAbandoned<T>(
	cancel: CancellationToken,
	work: Promise<T>,
): Promise<T> {
	let unlisten = (): void => undefined;
	const abandoned = new Promise<void>((resolve) => {
		unlisten = cancel.onCancelled(resolve);
	});
	try {
		await Promise.race([work, abandoned]);
		cancel.check();
		return await work;
	} finally {
		unlisten();
	}
}
