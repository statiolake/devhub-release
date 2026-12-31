/**
 * The tmux server on a socket: whether it is DevHub's and of its version,
 * brought up, and told this DevHub's environment. A server is DevHub's by the
 * marker its startup config sets, never by its socket's name.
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
import {
	LISTED_RECORD,
	lookAtServer,
	SAY_LISTED,
	type ServerLook,
	serverRuns,
} from "./serverLook.js";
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
import { saidLines } from "../../model/cutText.js";
import { joined } from "../../model/japaneseSpacing.js";
import {
	errorWireAt,
	NamedFailure,
	withReason,
	withSummary,
} from "../../model/failure.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import { quoteWord } from "../pty/tmux/tmuxControl.js";
import { RuntimeOperationGate } from "./operationGate.js";

/**
 * The tmux release a version names: DevHub's own build is the release plus the
 * upstream fixes it carries (`3.7c+devhub.3`, `scripts/build_tmux.py`). What a
 * server does with DevHub's commands is the release's, so a server of the same
 * release built without those fixes is still DevHub's to drive.
 */
export function tmuxRelease(version: string): string {
	return version.split("+", 1)[0] ?? version;
}

/**
 * tmux keeps no log unless its server is started with `-v`, which records every
 * byte of every pane, so the server's own last words are not here; the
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

/** As an English sentence opens with it. */
const serverAt = (
	machine: Parameters<typeof machineWhere>[0],
	socket: string,
): string => `The tmux server on socket "${socket}"${machineWhere(machine)}`;

/** As a sentence to the person opens with it. */
const serverOn = (
	machine: Parameters<typeof machinePrefix>[0],
	socket: string,
): string =>
	`${joined(machinePrefix(machine), "ソケット")}「${socket}」で動いている tmux サーバーは`;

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
	private readonly serverBootstraps = new Map<
		SocketName,
		Promise<ServerLook>
	>();
	/**
	 * The server (by socket) this DevHub has stated its environment to, by pid: a
	 * server keeps what it was told for its life, so each is told once.
	 */
	private readonly environmentStatedTo = new Map<SocketName, string>();
	/**
	 * The socket whose running server answered `serverVersion`. A server's
	 * version cannot change while it runs, so once is enough; a socket with no
	 * server is asked again next time.
	 */
	private acceptedServerOn: SocketName | undefined;
	/** The sockets whose server's death was said, until one answers there. */
	private readonly deathSaidOn = new Set<SocketName>();
	/** `sayOnce`. */
	private readonly said = new Set<string>();

	constructor(
		private readonly o: {
			readonly client: TmuxClient;
			readonly files: OneShotFiles;
			readonly host: Runtime;
			/** Undefined when the configured name is not one. */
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

	socket(): SocketName {
		if (!this.effective) throw portFailure("failed");
		return this.effective;
	}

	get hasSocket(): boolean {
		return this.effective !== undefined;
	}

	setSocket(socket: SocketName): void {
		this.effective = socket;
	}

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
	 * Hold the permit of an ordinary operation while `work` acts: no socket
	 * change begins until it is done, and it does not begin while one is under
	 * way. `on`: another socket than DevHub's own.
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

	beginTransition(cancel: CancellationToken): Promise<() => void> {
		return this.gate.acquireTransition(cancel);
	}

	hasEnvironment(socket: SocketName, serverPid: string | undefined): boolean {
		return (
			serverPid !== undefined &&
			this.environmentStatedTo.get(socket) === serverPid
		);
	}

	/**
	 * Refuse a running server that is not the tmux this runtime runs
	 * (`docs/terminal-mode.md`, "DevHub's tmux": a server an older DevHub
	 * started). The executable is DevHub's own, so the client needs no `-V`.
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
	 * For a server that does not carry DevHub's mark, or did not answer when
	 * asked for it.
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
		if (seen.kind === "foreign") throw this.foreign(at.socket);
		for (const broke of seen.look.unread) this.unreadPty(broke);
		return seen.look;
	}

	/** Every listing meets it again: said once. */
	private unreadPty(broke: string): void {
		const { names } = this.o.host;
		this.sayOnce(
			new Refusal(
				`One of the PTYs tmux listed${machineWhere(names)} did not read, so it was left out: it had ${broke}. Every other one is listed.`,
				`${joined(machinePrefix(names), "tmux が挙げたターミナル")}の 1 つを読み取れなかったため、それだけを除いて表示しています。ほかのターミナルとエージェントには影響しません。`,
			),
			"一部のターミナルの読み取り",
		);
	}

	/**
	 * tmux gave up on a line of a configuration or a hook, and no client was
	 * waiting to hear it (`%config-error`, or what a `source-file` prints).
	 * DevHub's own startup config is answered for as the server starts
	 * (`startServer`), so this is what was run on the server since. The line is
	 * the person's to read on screen; the technical half goes further than their
	 * window, and says that it was left out.
	 */
	configRefused(line: string): void {
		const { names } = this.o.host;
		this.sayOnce(
			new Refusal(
				`tmux refused a line of a configuration or a hook run on DevHub's tmux server${machineWhere(names)}. The notice in DevHub's window has tmux's own words; they may name a file, so they are not repeated here.`,
				`${joined(machinePrefix(names), "DevHub の tmux サーバー")}で実行された設定かフックの 1 行を、tmux が受け付けませんでした。tmux の表示: ${line.replace(/\p{Cc}/gu, " ")}`,
			),
			"tmux の設定の一部の適用",
		);
	}

	private sayOnce(refusal: Refusal, what: string): void {
		if (this.said.has(refusal.shown)) return;
		this.said.add(refusal.shown);
		this.o.reportAnomaly(refusal, what);
	}

	/**
	 * Every attached client on the socket. No server means none: an app that has
	 * not started a terminal yet is not a failure.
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
	 * Bring the socket up, and do it once at a time: a second caller would see a
	 * server that exists with its marker not yet written, and read it as somebody
	 * else's tmux.
	 *
	 * Concurrent callers therefore share one attempt, which is none of theirs: it
	 * has its own time and its own permit, and goes on when the caller it began
	 * for is abandoned, which leaves at once. The result is not cached, as a
	 * server can be killed underneath the app between two operations.
	 */
	async ensureServer(at: ServerCalls): Promise<ServerLook> {
		const inFlight = this.serverBootstraps.get(at.socket);
		if (inFlight) {
			await unlessAbandoned(at.cancel, inFlight);
			// Its listing was read for another caller, which may since have made a
			// session.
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
	 * Answers with what it read of the server as of after the last thing it did.
	 */
	private async bringServerUp(at: ServerCalls): Promise<ServerLook> {
		let server = await this.look(at);
		const started = !serverRuns(server);
		if (started) {
			await this.startServer(at);
			server = await this.look(at);
		}
		// A server started by an earlier DevHub has that DevHub's environment and
		// theme.
		const pid = server.serverPid;
		if (!this.hasEnvironment(at.socket, pid)) {
			if (!started || pid === undefined) await this.stateServerEnvironment(at);
			if (pid !== undefined) this.environmentStatedTo.set(at.socket, pid);
		}
		return server;
	}

	/**
	 * tmux reads `-f` only while creating a new server; against one another
	 * program has started since the look that found none, `start-server` does
	 * nothing at all, and the look that follows says whose it is. So nothing is
	 * ever changed on a server DevHub does not own.
	 *
	 * tmux tells nobody what it refused of `-f`, and the marker, set last, is then
	 * missing: the server would read as somebody else's. So the one started with
	 * this file, and no other, is given it again by this client, which hears it.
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
				// A new server's global environment is that of the client that started
				// it, so the theme is in the very first pane as well.
				this.serverEnvironment(),
				[
					...["start-server", ";", ...SAY_LISTED, ";"],
					...["if-shell", "-F", `#{==:#{config_files},${config.path}}`],
					// Up until it has answered, whatever of the file was read.
					`set-option -s exit-empty off ; source-file ${quoteWord(config.path)}`,
				],
				at.cancel,
				at.deadline,
			);
			if (output.success) return;
			const [first, ...rest] = output.stdout
				.toString("utf8")
				.split(RECORD_SEPARATOR);
			if (first !== LISTED_RECORD) throw output.refusal();
			// Past the record only that file can fail, so the server is the one just
			// started, with nothing on it. Left up, it would be refused as another
			// program's from now on.
			await at.run(["kill-server"]);
			// What does not parse is said on stdout, what does not run on stderr, and
			// each twice: as the server read it, and as this client did.
			const [line = ""] = saidLines(
				rest.join("") + "\n" + output.stderr.toString("utf8"),
			);
			throw this.ownConfigRefused(
				at.socket,
				line.replaceAll(config.path, "startup config"),
			);
		} finally {
			await this.o.files.discard(config);
		}
	}

	private ownConfigRefused(socket: SocketName, line: string): PortFailure {
		const machine = this.o.host.names;
		return portFailure("failed", {
			reason: {
				message: `${serverAt(machine, socket)} did not start: the tmux DevHub carries refused DevHub's own startup config ("${line}"). This is a fault in DevHub, not in any setting of yours; trying again gives the same. Report it to DevHub's developers with this message.`,
				shown: `${joined(machinePrefix(machine), "ターミナル用の")} tmux サーバーを起動できませんでした。DevHub 自身の設定を、同梱の tmux が受け付けませんでした（${line}）。DevHub の不具合で、お使いの設定が原因ではありません。もう一度試しても同じ結果になるため、この表示を添えて報告してください。`,
			},
		});
	}

	/**
	 * Make the server's global environment this DevHub's, whole: what a server
	 * started now would hold.
	 *
	 * A server outlives the DevHub that started it, and gives every pane made
	 * later that DevHub's environment (all but PATH, which is the client's, and
	 * the session's own `-e` variables): a login environment that was broken then
	 * (a version manager's variables missing, say) stayed broken in every Agent
	 * and terminal started after DevHub was started again to fix it. What runs
	 * already keeps its own.
	 *
	 * A session's own variables shadow the global ones, so the PTY session's are
	 * taken off with it: what `new-session -e` kept there, and the
	 * `update-environment` ones (`SSH_AUTH_SOCK` among them), which tmux sets on
	 * the session again from each client that attaches.
	 */
	private async stateServerEnvironment(at: ServerCalls): Promise<void> {
		const listing = await at.ifUp(["show-environment", "-g"]);
		if (listing === undefined) return;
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
		const read = await at.ifUp(
			["source-file", "-"],
			Buffer.from(source, "utf8"),
		);
		// Whoever sources a file is told what tmux refused before it, too, and
		// nobody after is: here, not on the machine's stream.
		for (const line of saidLines(read?.stdout.toString("utf8") ?? ""))
			this.configRefused(line);
	}

	async stateSettings(at: ServerCalls, historyLines: number): Promise<void> {
		const theme = themeEnvironmentArgs(this.o.themeEnvironment());
		await at.ifUp([
			...historyLimitArgs(historyLines),
			...(theme.length === 0 ? [] : [";", ...theme]),
		]);
	}

	private serverEnvironment(): Record<string, string> {
		return {
			...definedEnvironment(this.o.client.environment()),
			...this.o.themeEnvironment(),
		};
	}

	/**
	 * The machine's PTY stream ended for `reason`. Whether that is the server's
	 * loss, which its panes go with; one DevHub was ending itself is not.
	 */
	streamLost(reason: string): boolean {
		if (serverReach(Buffer.from(reason))?.kind !== "server_lost") return false;
		const socket = this.socket();

		if (this.o.client.mayHaveEnded(socket)) return false;
		this.serverDied(socket, ["attach-session"]);
		return true;
	}

	/**
	 * The server went away under a command, and DevHub was not ending it: every
	 * terminal and Agent on it ended with it. Said, never only survived: the next
	 * thing opened starts a new, empty server, which would otherwise hide the
	 * loss. Once per server, though every command under way and the machine's
	 * stream see it go.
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
