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
import { succeeded } from "../../model/endedWords.js";

/**
 * It goes at once or it does not go: it has nothing to finish, and whoever
 * opens its host next waits on it.
 */
const MASTER_EXIT_MS = 500;
const MASTER_LOOK_MS = 50;

function endProcess(pid: number): void {
	try {
		process.kill(pid, "SIGKILL");
	} catch (failure: unknown) {
		if (!isProcessGone(failure)) throw failure;
	}
}

export type AskMaster = (
	args: readonly string[],
	deadline: OperationDeadline,
) => Promise<ExecResult>;

interface ControlMasterPorts {
	readonly id: MachineId;
	readonly host: string;
	readonly controlDirectory: string;
	/** Once ssh has named it (`SshHostConfig.controlSocket`). */
	socket(): string | undefined;
	optionArgv(): readonly string[];
	/** Refused once the machine is let go of. */
	run: AskMaster;
	/** For a program on this Mac. */
	environment(): Readonly<Record<string, string | undefined>>;
	failed(said: string): void;
}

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

	/** Asked for again by the next command. */
	forgetPid(): void {
		this.pid = undefined;
		this.#askedForPid = false;
	}

	/** The next one makes the socket again; until that is seen, it is not gone. */
	forget(): void {
		this.forgetPid();
		this.#seen = false;
	}

	async readPid(
		ask: AskMaster = this.#ports.run,
		deadline = OperationDeadline.in(PROBE_TIMEOUT_MS),
	): Promise<number | undefined> {
		const result = await ask(this.#argv("check"), deadline);
		const pid = /pid=(\d+)/u.exec(
			result.stdout.toString("utf8") + result.stderr.toString("utf8"),
		)?.[1];
		return succeeded(result) && pid !== undefined ? Number(pid) : undefined;
	}

	#argv(question: "check" | "exit"): readonly string[] {
		return [...this.#ports.optionArgv(), "-O", question, this.#ports.host];
	}

	/**
	 * Settles once the master is out of the way: it says that it will exit and
	 * then does, and until it has, its socket is there and an ssh would be handed
	 * to it rather than connect. `pid`: its process, as far as it is known
	 * already.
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
	 * Its pid is one it answered with (`-O check`), and is signalled only while
	 * the process that has it names this control directory (a master's title is
	 * `ssh: <its socket> [mux]`), since a pid is given to another process once its
	 * own has ended.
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
	 * The direction and the pair are the forward's name to OpenSSH: a cancel that
	 * named either differently would cancel nothing and report that it had.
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
	 * It was there once, and is not now. Not known is not gone, and neither is a
	 * path that has never been there: `ssh -G` naming a socket some other way than
	 * the connection makes it would otherwise read as a master lost before every
	 * command, and open the host for each.
	 */
	gone(): boolean {
		if (this.#ports.socket() === undefined) return false;
		return !this.socketThere() && this.#seen;
	}

	/** Seeing it is noted. */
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
	 * Asked once. `ssh -O check` talks to the local socket, with no round trip to
	 * the host, which is why it can be afforded and why it is not used to measure
	 * latency.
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
