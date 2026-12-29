/**
 * An ssh host's hub (`terminal/hubChild.ts`): one ssh session its commands,
 * streams and terminals are routed through, made ready by the first that asks
 * and gone without for a while when it could not be started.
 */

import { limitLength } from "../../model/amounts.js";
import type { MachineId } from "../../model/machineId.js";
import { failureText } from "../../model/failure.js";
import { shellQuote } from "../../model/shellQuote.js";
import type { CommandSpec } from "../terminal/childRun.js";
import {
	HUB_COMMAND,
	HUB_LOST,
	HUB_UNAVAILABLE,
	type HubRoute,
} from "../terminal/hubChild.js";
import { causesOf } from "../../model/causesOf.js";
import { isRecord } from "../../model/record.js";
import type { ToolProgram } from "./runtime.js";

/** How long a host whose hub could not be started goes without one. */
const HUB_RETRY_MS = 5 * 60_000;

/** The `HUB_*` code a failure from a hub child carries, if any. */
export function hubFailureCode(failure: unknown): string | undefined {
	for (const at of causesOf(failure)) {
		const code = isRecord(at) ? at["code"] : undefined;
		if (code === HUB_UNAVAILABLE || code === HUB_LOST) return code;
	}
	return undefined;
}

/** What the hub asks of its host. */
interface HostHubPorts {
	readonly id: MachineId;
	/** One hub per key, in whichever process keeps it. */
	readonly key: string;
	/** The ssh that runs `script` there without a tty. */
	launch(script: string): CommandSpec;
	/** The host's own `devhub`, installed. */
	program(): Promise<ToolProgram>;
	/** A session of the master, held until it is given back. */
	session(): () => void;
}

export class HostHub {
	readonly #ports: HostHubPorts;
	/**
	 * The host's hub: not asked for, being made ready, ready to route through,
	 * or off until a time (it could not be started, and plain ssh is used).
	 */
	#state:
		| { readonly kind: "disabled" }
		| { readonly kind: "idle" }
		| { readonly kind: "preparing" }
		| {
				readonly kind: "ready";
				/** The host's own `devhub`, which is the hub. */
				readonly program: string;
				readonly release: () => void;
		  }
		| { readonly kind: "off"; readonly until: number };

	constructor(asked: boolean, ports: HostHubPorts) {
		this.#ports = ports;
		this.#state = asked ? { kind: "idle" } : { kind: "disabled" };
	}

	/**
	 * The hub route for `script`, when the hub is ready; `undefined` otherwise
	 * — and the first call starts making it ready, without waiting for it:
	 * installing the hub's `devhub` is itself commands on this host, and they
	 * go the plain way meanwhile.
	 */
	route(script: string): HubRoute | undefined {
		const hub = this.#state;
		if (hub.kind === "ready") {
			return {
				key: this.#ports.key,
				launch: this.#ports.launch(
					`exec ${shellQuote(hub.program)} ${HUB_COMMAND}`,
				),
				script,
			};
		}
		if (
			hub.kind === "idle" ||
			(hub.kind === "off" && Date.now() >= hub.until)
		) {
			this.#state = { kind: "preparing" };
			void this.#prepare();
		}
		return undefined;
	}

	async #prepare(): Promise<void> {
		const program = await this.#ports.program();
		if (program.kind !== "resolved") {
			console.warn(
				`[devhub] ${this.#ports.id}: no hub (${program.reason.message}); one ssh session per command`,
			);
			this.#off();
			return;
		}
		this.#state = {
			kind: "ready",
			program: program.path,
			// The hub's own session, held for as long as it is routed through.
			release: this.#ports.session(),
		};
	}

	/** No hub for now: it is tried again in `HUB_RETRY_MS`. */
	#off(): void {
		this.#state = { kind: "off", until: Date.now() + HUB_RETRY_MS };
	}

	/** The hub could not be started: plain ssh, and another try later. */
	failed(failure: unknown): void {
		const hub = this.#state;
		if (hub.kind !== "ready") return;
		hub.release();
		this.#off();
		console.warn(
			`[devhub] ${this.#ports.id}: the hub is not available (${failureText(failure)}); ` +
				`one ssh session per command for ${limitLength(HUB_RETRY_MS, "en")}`,
		);
	}
}
