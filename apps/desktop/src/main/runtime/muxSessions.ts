/**
 * The sessions of one host's ssh ControlMaster: how many may be open, who
 * waits for one and who does not, and how a master that refuses one is told
 * from a host that does not answer.
 */

import { endedAsSshDoes } from "./sshFailures.js";
import type { OperationDeadline } from "../terminal/command.js";
import { type CancellationToken, portFailure } from "../terminal/ports.js";
import type { ExecResult } from "./runtime.js";
import { withoutLinks } from "../../model/withoutLinks.js";
import { programWhy } from "../../model/programSaid.js";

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

	/**
	 * A slot, when there is one. Release exactly once, in a `finally`. One
	 * that is cancelled or out of time while it waits leaves the queue and
	 * rejects then, not when its turn comes.
	 */
	acquire(
		deadline: OperationDeadline,
		cancel: CancellationToken,
	): Promise<() => void> {
		if (this.#waiting.length === 0 && this.#commandMayStart()) {
			return Promise.resolve(this.#command());
		}
		// Counted in by the release that hands it the slot, not when it
		// resumes, so a count read in between is already true.
		return new Promise((resolve, reject) => {
			const stops: (() => void)[] = [];
			const start = (release: () => void): void => {
				for (const stop of stops) stop();
				resolve(release);
			};
			const leave = (failure: unknown): void => {
				for (const stop of stops) stop();
				const at = this.#waiting.indexOf(start);
				if (at !== -1) this.#waiting.splice(at, 1);
				reject(failure);
			};
			this.#waiting.push(start);
			stops.push(
				deadline.onPassed(() => {
					leave(
						portFailure("timed_out", {
							reason: {
								message: `it was not sent: ${String(this.#commands)} other commands on the ssh connection did not end in time for its turn`,
								shown:
									"先に送ったほかのコマンドが終わらず、順番が来る前に時間切れになりました。このコマンドは実行していないので、もう一度試せます。",
							},
						}),
					);
				}),
			);
			stops.push(
				cancel.onCancelled(() => {
					leave(portFailure("cancelled"));
				}),
			);
		});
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

/** Whether the master, itself connected, refused one more session (`stderr`). */
export function isSessionRefused(stderr: Uint8Array): boolean {
	return Buffer.from(stderr)
		.toString("utf8")
		.toLowerCase()
		.includes("session open refused");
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
	if (!endedAsSshDoes(result)) return false;
	const said = result.stderr.toString("utf8").toLowerCase();
	return (
		said.includes("mux_client") ||
		said.includes("control socket connect") ||
		said.includes("multiplexing") ||
		isSessionRefused(result.stderr)
	);
}

/**
 * The log line for a session the master refused, retried on a connection
 * of its own: what ssh said, with any link cut to its host.
 */
export function muxFallbackWarning(id: string, stderr: string): string {
	return (
		`[devhub] ${id}: the ssh ControlMaster refused a session ` +
		`(${withoutLinks(programWhy(stderr))}); retrying without it`
	);
}
