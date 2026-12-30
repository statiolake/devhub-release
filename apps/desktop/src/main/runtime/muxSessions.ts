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
 * client that asks for an eleventh does not queue: it fails, with
 * `mux_client_request_session: send fds failed`, and OpenSSH exits 255 with
 * nothing on stdout, which is indistinguishable from the host being down.
 * Measured in a packaged run: a close failed twice saying `DevHub cannot reach
 * <host>` while the master was alive and DevHub was running 155 execs a minute
 * through it.
 *
 * Six rather than ten, because the master is shared with what is not counted
 * here (the control socket's forward, a forwarded port, the person's own `ssh`
 * if they reuse it), and a limit that is exactly the server's is exceeded
 * whenever anything else uses the connection.
 */
const MUX_SESSION_LIMIT = 6;

/** How many commands always run (`#commandMayStart`). */
const COMMANDS_ALWAYS_SERVED = 2;

/**
 * The sessions in flight through one host's ControlMaster. Two ways in, because
 * there are two kinds of caller and only one of them can wait.
 *
 * `acquire` is for `exec`, the flood: the reconcile loop, the repository poll,
 * the head watch. It queues, in order: a bounded number of round trips takes
 * marginally longer and always arrives.
 *
 * `take` is for what stays open (a pty, a stream, the hub) and must not wait: a
 * person pressed a key, and a terminal that queues behind a reconcile round
 * appears to hang. It takes a slot whether or not one is free, and holds it for
 * its whole life.
 */
export class MuxSessions {
	readonly #limit: number;
	readonly #waiting: ((release: () => void) => void)[] = [];
	/** The commands and the long-lived ones. */
	#held = 0;
	#commands = 0;

	constructor(limit: number = MUX_SESSION_LIMIT) {
		this.#limit = limit;
	}

	get held(): number {
		return this.#held;
	}

	get waiting(): number {
		return this.#waiting.length;
	}

	/**
	 * Release exactly once, in a `finally`. One that is cancelled or out of time
	 * while it waits leaves the queue and rejects then, not when its turn comes.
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

	take(): () => void {
		return this.#hold(() => undefined);
	}

	/**
	 * Those that stay open once filled the limit, six of them (three Agents'
	 * journals and three terminals), and every command after that waited for one
	 * to close: six and a half minutes in which no message reached an Agent and no
	 * reply was read. A command over the limit that sshd does refuse is retried
	 * off the master (`isMuxFailure`), which is slower; one that never starts is a
	 * host that looks dead.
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
 * Whether ssh's own multiplexing is what refused, rather than the host: taken
 * for an unreachable host, it sent a person to check one that was answering
 * fine. The strings are the mux client's own (`mux_client_*`), plus the two the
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

export function muxFallbackWarning(id: string, stderr: string): string {
	return (
		`[devhub] ${id}: the ssh ControlMaster refused a session ` +
		`(${withoutLinks(programWhy(stderr))}); retrying without it`
	);
}
