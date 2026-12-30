/** What the person's ssh configuration says of a host, asked of `ssh -G`. */

import { whyFailed } from "./machineScript.js";
import type { MachineId } from "../../model/machineId.js";
import {
	failureText,
	type NamedFailure,
	isCancellation,
} from "../../model/failure.js";
import type { ExecResult } from "./runtime.js";
import { configRejectedFailure } from "./sshFailures.js";
import { sayUnsupportedOptions } from "./sshClient.js";
import { succeeded } from "../../model/endedWords.js";

/**
 * Where the host keys of DevHub's own ssh to a host are known. DevHub's agent
 * signs for that ssh only on a connection bound to one of those keys
 * (`docs/secrets.md`, "SSH").
 */
export interface HostKeys {
	readonly names: readonly string[];
	/** Empty: the default files. */
	readonly files: readonly string[];
}

export interface JumpHop {
	readonly host: string;
	readonly port: string | undefined;
}

/**
 * What `resolved`, an answer of `ssh -G`, says of them, but for its `ProxyJump`
 * hops, each to be asked `-G` in turn (`hopArgv`). `[name]:port` is written
 * beside the bare name off port 22 because a hashed line needs it.
 */
export function hostKeysOf(
	resolved: string,
	host: string,
): HostKeys & { readonly hops: readonly JumpHop[] } {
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

export function hopArgv(hop: JumpHop): string[] {
	return [...(hop.port === undefined ? [] : ["-p", hop.port]), "-G", hop.host];
}

interface SshHostConfigPorts {
	/** For a line in the log. */
	readonly id: MachineId;
	/**
	 * DevHub's ssh with `args`, run to its end within a probe's time. A hop is
	 * asked beside the host's master.
	 */
	ask(on: "master" | "hop", args: readonly string[]): Promise<ExecResult>;
	failed(said: string): void;
}

export class SshHostConfig {
	readonly #host: string;
	readonly #ports: SshHostConfigPorts;
	#asked: Promise<void> | undefined;
	/** Undefined until it was asked, as are the two below. */
	hostName: string | undefined;
	/** Hops included. */
	hostKeys: HostKeys | undefined;
	/** Undefined also where none is set. */
	identityAgent: string | undefined;
	/** As `-G` refused the configuration; asked again until it is not. */
	refused: NamedFailure | undefined;
	/** As ssh itself names it. */
	controlSocket: string | undefined;

	constructor(host: string, ports: SshHostConfigPorts) {
		this.#host = host;
		this.#ports = ports;
	}

	/**
	 * With DevHub's own options, so `%C` is expanded exactly as the connection
	 * will.
	 *
	 * DevHub's own ssh always names the socket (`readconf.c` expands `%C` before
	 * `-G` prints), so an answer without it is an error in DevHub's build, said at
	 * that level.
	 */
	asked(): Promise<void> {
		this.#asked ??= this.#ports.ask("master", ["-G", this.#host]).then(
			async (result) => {
				const stderr = result.stderr.toString("utf8");
				const refused = configRejectedFailure(this.#host, result.code, stderr);
				if (refused !== undefined) {
					this.refused = refused;
					this.#asked = undefined;
					this.#ports.failed(failureText(refused));
					console.error(`[devhub] ${this.#ports.id}: ${failureText(refused)}`);
					return;
				}
				this.refused = undefined;
				sayUnsupportedOptions(stderr);
				const resolved = result.stdout.toString("utf8");
				const socket = /^controlpath (.+)$/mu.exec(resolved)?.[1]?.trim();
				// The name ssh's password prompt says: `<user>@<HostName>'s password:`.
				this.hostName = /^hostname (.+)$/mu.exec(resolved)?.[1]?.trim();
				this.identityAgent = /^identityagent (.+)$/mu
					.exec(resolved)?.[1]
					?.trim();
				this.hostKeys = await this.#askHostKeys(resolved);
				if (succeeded(result) && socket !== undefined && socket !== "none") {
					this.controlSocket = socket;
					return;
				}
				console.error(
					`[devhub] ${this.#ports.id}: DevHub's ssh, asked with -G, did not name the control socket ` +
						`(${whyFailed(result)}), ` +
						`which its own OpenSSH always does; a master that goes away is ` +
						`found by the command that needed it`,
				);
			},
			(failure: unknown) => {
				// No answer is none to keep: the next that needs it asks again.
				this.#asked = undefined;
				if (isCancellation(failure)) return;
				console.error(
					`[devhub] ${this.#ports.id}: asking DevHub's ssh with -G failed (${failureText(failure)}); ` +
						`a master that goes away is found by the command that needed it`,
				);
			},
		);
		return this.#asked;
	}

	/**
	 * One level: a hop's own hops are not followed. A hop `-G` cannot answer is
	 * known by its name as `ProxyJump` writes it.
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
					const result = await this.#ports.ask("hop", hopArgv(hop));
					return succeeded(result)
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
}
