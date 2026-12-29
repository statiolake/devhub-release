/**
 * DevHub's control socket on an ssh host: reverse-forwarded over the host's
 * master, looked at every `LOOK_MS`, and forwarded again on a new master.
 * Why it is not reachable now is its state, and whoever asked for it is told
 * of each change.
 *
 * Its name there is by this DevHub's data folder's path, which another
 * machine's DevHub may have too. Beside the socket is who bound it (`.holder`:
 * its owner id and its machine's name), and one another live DevHub holds is
 * not taken: that is said, and looked at again until it is let go of.
 */

import { limitLength } from "../../model/amounts.js";
import type { ForwardOperation } from "./controlMaster.js";
import { reasonOf } from "../../model/failure.js";
import { type Reason, Refusal, sameReason } from "../../model/refusal.js";
import { lineTo } from "../../model/cutText.js";
import { unseenAs } from "../../model/unseenCharacters.js";
import { programWhy } from "../../model/programSaid.js";
import { saidFileError } from "./remoteScript.js";
import type { ExecResult } from "./runtime.js";

/** Told of each change of why the socket is not reachable; `held`: another DevHub holds it. */
export type ForwardStatus = (
	unreachable: Reason | undefined,
	held: boolean,
) => void;

/** What is to be reachable there, and as whose. */
export interface Forwarding {
	readonly remote: string;
	readonly local: string;
	readonly cli: string;
	/** Which DevHub this is, to one another machine's meets there. */
	readonly holder: SocketHolder;
	/** Write what goes with the socket there, once it is known not to be another DevHub's. */
	readonly prepare: () => Promise<void>;
	readonly onStatusChange?: ForwardStatus | undefined;
}

/** The DevHub a socket is of: its owner id (`terminal/owner.ts`) and what its machine calls itself. */
export interface SocketHolder {
	readonly owner: string;
	readonly machine: string;
}

interface ControlForward extends Forwarding {
	pid: number | undefined;
	unreachable: Reason | undefined;
}

/**
 * Prints the machine of the DevHub that holds the socket `$1`, by `$2` beside
 * it, where that is not `$3`'s and it answers the command `$4` there.
 */
const HELD_SCRIPT = [
	'[ -S "$1" ] && [ -r "$2" ] && [ -x "$4" ] || exit 0',
	'{ IFS= read -r owner && IFS= read -r machine; } < "$2" || exit 0',
	'[ "$owner" != "$3" ] || exit 0',
	// One whose machine sleeps takes the connection and says nothing.
	'"$4" --version >/dev/null 2>&1 & asked=$!',
	'( sleep 5; kill "$asked" ) >/dev/null 2>&1 & limit=$!',
	'wait "$asked" && printf "%s\\n" "$machine"',
	'kill "$limit" 2>/dev/null',
	"exit 0",
].join("\n");

/** Makes way for the socket `$1`, held by `$3` of the machine `$4` (`$2`). */
const TAKE_SCRIPT = [
	'rm -f -- "$1" || exit 1',
	`( umask 077; printf '%s\\n' "$3" "$4" > "$2" )`,
].join("\n");

/** How often a forward is looked at. */
const LOOK_MS = 10_000;

/** It is another live DevHub's, and is left to it. */
class HeldByAnother extends Refusal {}

/** What the forward asks of its host. */
interface ControlSocketForwardPorts {
	readonly host: string;
	/** The master's process now; undefined: there is none. */
	masterPid(): Promise<number | undefined>;
	/** The master's own answer to a reverse forward of `spec`. */
	mux(operation: ForwardOperation, spec: string): Promise<ExecResult>;
	sh(
		script: string,
		extra: { readonly args: readonly string[] },
	): Promise<ExecResult>;
	/** The last thing that went wrong there. */
	failed(said: string): void;
}

export class ControlSocketForward {
	readonly #ports: ControlSocketForwardPorts;
	#forward: ControlForward | undefined;
	#timer: ReturnType<typeof setInterval> | undefined;
	#checking: Promise<void> | undefined;

	constructor(ports: ControlSocketForwardPorts) {
		this.#ports = ports;
	}

	/** Let go of with the machine: looked at no more, and nobody is told. */
	letGo(): void {
		clearInterval(this.#timer);
		this.#timer = undefined;
		this.#forward = undefined;
	}

	/** The look under way, if there is one. */
	get checking(): Promise<void> | undefined {
		return this.#checking;
	}

	/** It is forwarded again at the next look: what stood may not any more, as after a sleep. */
	askAgain(): void {
		if (this.#forward !== undefined) this.#forward.pid = undefined;
	}

	async publish(of: Forwarding): Promise<ControlForward> {
		this.letGo();
		const forward: ControlForward = {
			...of,
			pid: undefined,
			unreachable: undefined,
		};
		this.#forward = forward;
		const initial = this.#restore(forward);
		this.#checking = initial;
		await initial;
		this.#checking = undefined;
		if (this.#forward !== forward) return forward;
		// An existing pane can call the shim without causing any new runtime
		// commands, so reconnection must be detected independently of execs.
		this.#timer = setInterval(() => {
			if (this.#checking !== undefined) return;
			const checking = this.#check(forward).finally(() => {
				this.#checking = undefined;
			});
			this.#checking = checking;
		}, LOOK_MS);
		this.#timer.unref();
		return forward;
	}

	async #check(forward: ControlForward): Promise<void> {
		try {
			const pid = await this.#ports.masterPid();
			if (pid === undefined) {
				forward.pid = undefined;
				this.#setStatus(forward, this.#notConnected());
				return;
			}
			if (pid !== forward.pid && this.#forward === forward) {
				await this.#restore(forward);
			}
		} catch (failure: unknown) {
			forward.pid = undefined;
			const reason = reasonOf(failure);
			this.#ports.failed(reason.message);
			this.#setStatus(forward, reason);
		}
	}

	async #restore(forward: ControlForward): Promise<void> {
		forward.pid = undefined;
		try {
			const spec = `${forward.remote}:${forward.local}`;
			// A master can outlive DevHub. Its registration goes before anything
			// is asked: over it this very DevHub would answer, and be taken for
			// another where its owner id is a new one.
			if ((await this.#ports.masterPid()) !== undefined)
				await this.#ports.mux("cancel", spec);
			await this.#notAnothers(forward);
			await forward.prepare();
			const before = await this.#ports.masterPid();
			if (before === undefined) {
				const { message, shown } = this.#notConnected();
				throw new Refusal(message, shown);
			}
			// sshd need not unlink a stale socket file: it goes before rebinding.
			const removed = await this.#ports.sh(TAKE_SCRIPT, {
				args: [
					forward.remote,
					holderOf(forward),
					forward.holder.owner,
					said(forward.holder.machine),
				],
			});
			if (removed.code !== 0) throw saidFileError(forward.remote, removed);
			const result = await this.#ports.mux("forward", spec);
			if (result.code !== 0)
				throw this.#notForwarded(programWhy(result.stderr));
			const bound = await this.#ports.sh('test -S "$1"', {
				args: [forward.remote],
			});
			if (bound.code !== 0)
				throw this.#notForwarded("nothing is listening at the remote socket");
			const probe = await this.#ports.sh('"$1" --version', {
				args: [forward.cli],
			});
			if (probe.code !== 0) {
				const said = programWhy(probe.stderr);
				throw new Refusal(
					`DevHub did not answer: ${said}`,
					`${this.#ports.host} の devhub コマンドから DevHub につながりませんでした（devhub: ${said}）。`,
				);
			}
			const after = await this.#ports.masterPid();
			if (before !== after)
				throw new Error("SSH ControlMaster changed during forwarding");
			forward.pid = after;
			this.#setStatus(forward, undefined);
		} catch (failure: unknown) {
			const why = reasonOf(failure);
			const reason: Reason = {
				message: `DevHub's control socket could not be forwarded to ${forward.remote} on ${this.#ports.host}: ${why.message}`,
				shown: why.shown,
			};
			this.#ports.failed(reason.message);
			this.#setStatus(forward, reason, failure instanceof HeldByAnother);
		}
	}

	/** Throws where the socket is another live DevHub's (`HELD_SCRIPT`). */
	async #notAnothers(forward: ControlForward): Promise<void> {
		const asked = await this.#ports.sh(HELD_SCRIPT, {
			args: [
				forward.remote,
				holderOf(forward),
				forward.holder.owner,
				forward.cli,
			],
		});
		const machine = said(asked.stdout.toString("utf8"));
		if (machine === "") return;
		const { host } = this.#ports;
		throw new HeldByAnother(
			`it is held by another live DevHub, on ${machine}`,
			`${host} の devhub コマンドは、別のマシン（${machine}）の DevHub につながっています。${host} のターミナルとエージェントはそのまま使えますが、そこで実行する devhub コマンドはこの DevHub に届きません。このマシンで使うには、${machine} の DevHub を終了してください。終了すると、${limitLength(LOOK_MS)}ほどでこの DevHub につながります。`,
		);
	}

	/** No connection to forward over; the next one is forwarded over as it comes. */
	#notConnected(): Reason {
		return {
			message: `SSH ControlMaster is not running on ${this.#ports.host}`,
			shown: `${this.#ports.host} との ssh の接続が切れています。つながり直すと、また使えるようになります。`,
		};
	}

	/** sshd did not take the forward of the control socket. */
	#notForwarded(said: string): Refusal {
		return new Refusal(
			said,
			`${this.#ports.host} から DevHub への ssh の転送を用意できませんでした（ssh: ${said}）。${this.#ports.host} の sshd の設定で AllowStreamLocalForwarding が no になっているなら、yes にしてください。`,
		);
	}

	#setStatus(
		forward: ControlForward,
		reason: Reason | undefined,
		held = false,
	): void {
		if (sameReason(forward.unreachable, reason)) return;
		forward.unreachable = reason;
		// Let go of with the machine, it is nobody's to hear about.
		if (this.#forward === forward) forward.onStatusChange?.(reason, held);
	}
}

/** Where it says beside the socket whose it is. */
const holderOf = ({ remote }: Forwarding): string => `${remote}.holder`;

/** A machine's name on one line and short: another machine wrote it. */
const said = (machine: string): string =>
	lineTo(
		unseenAs(machine, () => " "),
		100,
	);
