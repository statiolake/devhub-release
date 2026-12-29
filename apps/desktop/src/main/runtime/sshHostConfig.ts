/**
 * What the person's ssh configuration says of a host, asked of `ssh -G`
 * (`docs/remote-ssh.md`): the names and files its keys are known under, its
 * agent, and where its master's socket is. Asked once, and again only after
 * ssh refused the configuration.
 */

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

/**
 * Where the host keys of DevHub's own ssh to a host are known: the names
 * known_hosts holds them under and the known_hosts files ssh reads
 * (`hostKeysOf`). DevHub's agent signs for that ssh only on a connection
 * bound to one of those keys (`main/secrets/ssh/sshSecrets.ts`).
 */
export interface HostKeys {
	readonly names: readonly string[];
	/** Empty: the default files. */
	readonly files: readonly string[];
}

/** One `ProxyJump` hop, as `ssh -G` prints it. */
export interface JumpHop {
	readonly host: string;
	readonly port: string | undefined;
}

/**
 * What `ssh -G <host>` printed (`resolved`) says of the host's keys: its
 * `HostKeyAlias` if it has one, else its alias and `HostName` (each also
 * as `[name]:port` off port 22, which a hashed line needs); the files of
 * `UserKnownHostsFile` and `GlobalKnownHostsFile`; and its `ProxyJump`
 * hops, whose ssh binds DevHub's agent to each hop's own key, to be asked
 * `-G` in turn (`hopArgv`).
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

/** `ssh -G` for a `ProxyJump` hop: its host, with its port when the hop names one. */
export function hopArgv(hop: JumpHop): string[] {
	return [...(hop.port === undefined ? [] : ["-p", hop.port]), "-G", hop.host];
}

/** What reading the configuration asks of the host's runtime. */
interface SshHostConfigPorts {
	/** The machine's id, for a line in the log. */
	readonly id: MachineId;
	/**
	 * DevHub's ssh with `args`, run to its end within a probe's time, under
	 * the options a command runs with: on the host's master, or beside it for
	 * a hop. Refused once the machine is let go of.
	 */
	ask(on: "master" | "hop", args: readonly string[]): Promise<ExecResult>;
	/** The last thing that went wrong there. */
	failed(said: string): void;
}

export class SshHostConfig {
	readonly #host: string;
	readonly #ports: SshHostConfigPorts;
	#asked: Promise<void> | undefined;
	/** The `HostName` ssh resolves the host to, once asked. */
	hostName: string | undefined;
	/** Where its host keys are known (`hostKeysOf`, hops included), once asked. */
	hostKeys: HostKeys | undefined;
	/** Its `IdentityAgent`, once asked; undefined: none set. */
	identityAgent: string | undefined;
	/** The configuration, as `-G` refused it; asked again until it is not. */
	refused: NamedFailure | undefined;
	/** The master's socket as ssh itself names it. */
	controlSocket: string | undefined;

	constructor(host: string, ports: SshHostConfigPorts) {
		this.#host = host;
		this.#ports = ports;
	}

	/**
	 * The configuration, read: `ssh -G` with DevHub's own options, which
	 * expands `%C` exactly as the connection will. Asked once — again only
	 * after it refused the person's config, so a fixed config is read, or
	 * after no answer came.
	 *
	 * DevHub's own ssh always names it (`readconf.c` expands `%C` before
	 * `-G` prints), so an answer without it is an error in DevHub's build,
	 * said at that level. What `-G` says on stderr is read too: the person's
	 * config refused (`configRejectedFailure`, the runtime's failure), and an
	 * option this build does not support (`Unsupported option`: a fault in
	 * DevHub's build, said once per config line, `sayUnsupportedOptions`).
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
				// The name ssh's password prompt says (`<user>@<HostName>'s
				// password:`), for DevHub's logins (`SshRuntimeSecrets.connection`).
				this.hostName = /^hostname (.+)$/mu.exec(resolved)?.[1]?.trim();
				// The agent ssh_config names for the host, which DevHub's socket
				// for it passes through to (`SshRuntimeSecrets.connection`).
				this.identityAgent = /^identityagent (.+)$/mu
					.exec(resolved)?.[1]
					?.trim();
				// The host keys DevHub's agent signs for its ssh on (`hostKeysOf`),
				// each ProxyJump hop's asked of `-G` too.
				this.hostKeys = await this.#askHostKeys(resolved);
				if (result.code === 0 && socket !== undefined && socket !== "none") {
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
	 * Where the host keys of this host's connections are known: its own, from
	 * `-G`'s answer (`resolved`), and each `ProxyJump` hop's, asked `-G` in
	 * turn (one level: a hop's own hops are not followed). A hop `-G` cannot
	 * answer is known by its name as `ProxyJump` writes it.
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
					return result.code === 0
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
