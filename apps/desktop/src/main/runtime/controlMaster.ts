/**
 * A host's ssh ControlMaster as it stands on this Mac: its process, its
 * socket, and the questions it answers itself (`-O`), none of which reaches
 * the host. Whether DevHub counts the host as connected is `SshRuntime`'s.
 */

import { isProcessGone } from "../../model/isMissing.js";
import { later } from "../../model/later.js";
import type { MachineId } from "../../model/machineId.js";
import { statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { failureText } from "../../model/failure.js";
import type { ExecResult } from "./runtime.js";
import { OperationDeadline, runBounded } from "../terminal/command.js";
import { CancellationToken, isTimedOut } from "../terminal/ports.js";
import { PROBE_LIMITS, PROBE_TIMEOUT_MS } from "./remoteScript.js";
import { PS } from "../diagnostics/processTable.js";

/**
 * How long a master told to exit has before its process is ended, and how
 * often it is looked at meanwhile. It goes at once or it does not go: it has
 * nothing to finish, and whoever opens its host next waits on it.
 */
const MASTER_EXIT_MS = 500;
const MASTER_LOOK_MS = 50;

/** `pid` ended at once; one that has ended by itself meanwhile is as good. */
function endProcess(pid: number): void {
	try {
		process.kill(pid, "SIGKILL");
	} catch (failure: unknown) {
		if (!isProcessGone(failure)) throw failure;
	}
}

/** One ssh that asks the master here (`-O check`, `-O exit`), run to its end. */
export type AskMaster = (
	args: readonly string[],
	deadline: OperationDeadline,
) => Promise<ExecResult>;

/** What a host's master is asked with. */
interface ControlMasterPorts {
	readonly id: MachineId;
	readonly host: string;
	readonly controlDirectory: string;
	/** Its socket, once ssh has named it (`SshHostConfig.controlSocket`). */
	socket(): string | undefined;
	/** The options of every ssh over it. */
	optionArgv(): readonly string[];
	/** DevHub's ssh, run to its end; refused once the machine is let go of. */
	run: AskMaster;
	/** What a program on this Mac runs with. */
	environment(): Readonly<Record<string, string | undefined>>;
	/** The last thing that went wrong there. */
	failed(said: string): void;
}

/** What a ControlMaster is asked about a forward. */
export type ForwardOperation = "forward" | "cancel";

export class ControlMaster {
	readonly #ports: ControlMasterPorts;
	/** Its process, once it was asked for (`learnPid`). */
	pid: number | undefined;
	#askedForPid = false;
	/** The socket has been there since the master last opened. */
	#seen = false;

	constructor(ports: ControlMasterPorts) {
		this.#ports = ports;
	}

	/** Its process is not known any more: asked for again by the next command. */
	forgetPid(): void {
		this.pid = undefined;
		this.#askedForPid = false;
	}

	/**
	 * It is no more. The next one makes the socket again; until that is seen,
	 * it is not gone.
	 */
	forget(): void {
		this.forgetPid();
		this.#seen = false;
	}

	/** `ask`: how the master is asked, as anything else of the machine is unless said. */
	async readPid(
		ask: AskMaster = this.#ports.run,
		deadline = OperationDeadline.in(PROBE_TIMEOUT_MS),
	): Promise<number | undefined> {
		const result = await ask(this.#argv("check"), deadline);
		const pid = /pid=(\d+)/u.exec(
			result.stdout.toString("utf8") + result.stderr.toString("utf8"),
		)?.[1];
		return result.code === 0 && pid !== undefined ? Number(pid) : undefined;
	}

	#argv(question: "check" | "exit"): readonly string[] {
		return [...this.#ports.optionArgv(), "-O", question, this.#ports.host];
	}

	/**
	 * The master told to exit, and out of the way once this settles: it says it
	 * will exit and then does, and until it has its socket is there, and an ssh
	 * would be handed to it rather than connect. One that is still there after
	 * `MASTER_EXIT_MS`, or does not answer, is ended (`#end`). `pid`: its
	 * process, as far as it is known already.
	 */
	async exit(
		pid: number | undefined,
		ask: AskMaster = this.#ports.run,
	): Promise<void> {
		const until = Date.now() + MASTER_EXIT_MS;
		const left = (): OperationDeadline =>
			OperationDeadline.in(until - Date.now());
		try {
			await ask(this.#argv("exit"), left());
			for (;;) {
				const still = await this.readPid(ask, left());
				if (still === undefined) return;
				pid = still;
				await later(MASTER_LOOK_MS);
			}
		} catch (failure: unknown) {
			if (!isTimedOut(failure)) throw failure;
		}
		await this.#end(pid);
	}

	/**
	 * A master that does not go, ended as the process it is: it was to end, and
	 * what it carries with it. Its pid is one it answered with (`-O check`), and
	 * is signalled only while the process that has it names this control
	 * directory (a master's title is `ssh: <its socket> [mux]`), since a pid is
	 * given to another process once its own has ended.
	 *
	 * Its socket goes first, whoever holds it: the next ssh finds none and
	 * connects, whether or not the process could be told and ended.
	 */
	async #end(pid: number | undefined): Promise<void> {
		const socket = this.#ports.socket();
		// It takes its socket away as it goes.
		if (socket !== undefined && !this.socketThere()) return;
		if (socket !== undefined) {
			await rm(socket, { force: true });
			this.#seen = false;
		}
		const ours = pid !== undefined && (await this.#isMaster(pid));
		if (ours) endProcess(pid);
		const said =
			`the ssh master for ${this.#ports.host} was told to exit and was still there ` +
			`${String(MASTER_EXIT_MS)} ms later; ` +
			(ours
				? `DevHub ended its process (pid ${String(pid)})`
				: "which process it is could not be told, so it is left to end by itself");
		this.#ports.failed(said);
		console.warn(`[devhub] ${this.#ports.id}: ${said}`);
	}

	async #isMaster(pid: number): Promise<boolean> {
		const shown = await runBounded(
			{
				file: PS,
				args: ["-ww", "-o", "args=", "-p", String(pid)],
				cwd: undefined,
				env: this.#ports.environment(),
			},
			OperationDeadline.in(MASTER_EXIT_MS),
			new CancellationToken(),
			PROBE_LIMITS,
		);
		return shown.stdout
			.toString("utf8")
			.includes(join(this.#ports.controlDirectory, "/"));
	}

	/**
	 * One forward request to the ControlMaster: `forward`, or `cancel`.
	 *
	 * The direction and the pair are the forward's *name* to OpenSSH, so a
	 * cancel that named either differently would cancel nothing and report that
	 * it had. One function for both directions and both operations, because
	 * four places that compose this argv are four places for the name to drift.
	 */
	mux(
		operation: ForwardOperation,
		direction: "-R" | "-L",
		spec: string,
	): Promise<ExecResult> {
		return this.#ports.run(
			[
				...this.#ports.optionArgv(),
				"-O",
				operation,
				direction,
				spec,
				this.#ports.host,
			],
			OperationDeadline.in(PROBE_TIMEOUT_MS),
		);
	}

	/**
	 * Whether the master's socket is gone: it was there once, and is not now.
	 * Not known is not gone, and neither is a path that has never been there
	 * — `ssh -G` naming a socket some other way than the connection makes it
	 * (a `%C` it did not expand, an ssh that differs) would otherwise read as
	 * a master lost before every command, and open the host for each.
	 */
	gone(): boolean {
		if (this.#ports.socket() === undefined) return false;
		return !this.socketThere() && this.#seen;
	}

	/** Whether the master's socket can be seen now; seeing it is noted. */
	socketThere(): boolean {
		const socket = this.#ports.socket();
		if (socket === undefined) return false;
		try {
			statSync(socket);
			this.#seen = true;
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * The multiplexed connection's pid, asked once.
	 *
	 * `ssh -O check` answers "Master running (pid=N)" without a round trip to the
	 * host — it talks to the local socket — which is why it can be afforded at
	 * all, and why it is not used to measure latency: it never leaves this Mac.
	 * The round-trip figure comes from the execs themselves, which do.
	 */
	learnPid(): void {
		if (this.#askedForPid) return;
		this.#askedForPid = true;
		void this.readPid()
			.then((pid) => {
				this.pid = pid;
			})
			.catch((failure: unknown) => {
				this.#ports.failed(failureText(failure));
			});
	}
}
