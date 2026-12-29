/**
 * DevHub's control socket on an ssh host: reverse-forwarded over the host's
 * master, looked at every ten seconds, and forwarded again on a new master.
 * Why it is not reachable now is its state, and whoever asked for it is told
 * of each change.
 */

import type { ForwardOperation } from "./controlMaster.js";
import { reasonOf } from "../../model/failure.js";
import { type Reason, Refusal, sameReason } from "../../model/refusal.js";
import { programWhy } from "../../model/programSaid.js";
import { saidFileError } from "./remoteScript.js";
import type { ExecResult } from "./runtime.js";

interface ControlForward {
	readonly remote: string;
	readonly local: string;
	readonly cli: string;
	readonly onStatusChange?: (unreachable: Reason | undefined) => void;
	pid: number | undefined;
	unreachable: Reason | undefined;
}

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

	async publish(
		remote: string,
		local: string,
		cli: string,
		onStatusChange?: (unreachable: Reason | undefined) => void,
	): Promise<ControlForward> {
		const forward: ControlForward = {
			remote,
			local,
			cli,
			onStatusChange,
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
		}, 10_000);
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
			const before = await this.#ports.masterPid();
			if (before === undefined) {
				const { message, shown } = this.#notConnected();
				throw new Refusal(message, shown);
			}
			const spec = `${forward.remote}:${forward.local}`;
			// A master can outlive DevHub, and sshd need not unlink stale
			// socket files. Clear both registrations before rebinding.
			await this.#ports.mux("cancel", spec);
			const removed = await this.#ports.sh('rm -f -- "$1"', {
				args: [forward.remote],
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
			this.#setStatus(forward, reason);
		}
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

	#setStatus(forward: ControlForward, reason: Reason | undefined): void {
		if (sameReason(forward.unreachable, reason)) return;
		forward.unreachable = reason;
		// Let go of with the machine, it is nobody's to hear about.
		if (this.#forward === forward) forward.onStatusChange?.(reason);
	}
}
