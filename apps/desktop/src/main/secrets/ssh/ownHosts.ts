/**
 * Whether a connection to DevHub's own agent socket for a host is DevHub's ssh
 * to that host, which agent of the person's it passes through to, and, for an
 * Agent's socket too, the names a host key is known under.
 */

import { STARTED_WITH_AGENT } from "../../../model/sshWords.js";
import { RETRY_CHANGES_NOTHING } from "../../../model/refusal.js";
import { grantLabel } from "../../../model/grants.js";
import { FORWARDED_AGENT, UNBOUND_BY } from "./sshAgent.js";
import { isWithin } from "../../../model/pathWithin.js";
import type { HostKeys } from "../../runtime/sshHostConfig.js";
import { knownHostsFiles, namesOfHostKey } from "./knownHosts.js";
import type { SessionBinding } from "./binding.js";
import type { AgentOwner, UpstreamChoice } from "./sshAgent.js";
import { fingerprint } from "./sshKeys.js";
import type { SshSecretsPorts } from "./sshSecrets.js";
import { expandHome } from "../../../model/homePath.js";

export const SIGNED_WHEN_APPROVED = "鍵での署名にはマスターの承認が要ります";

const KEYS_UNUSED = "DevHub の鍵 ([[ssh.keys]]) を見せず、読まず、署名もせず";
export const KEYS_WITHHELD = `${KEYS_UNUSED}、~/.ssh/config の IdentityAgent のエージェントにもつながず、${STARTED_WITH_AGENT} のエージェントの鍵だけを渡しました`;
export const SSH_ON_YOUR_OWN =
	"DevHub が設定した自分の SSH_AUTH_SOCK のまま ssh してください";
export const USE_YOUR_OWN_SOCKET = `エージェントは、${SSH_ON_YOUR_OWN} (「${grantLabel("ssh")}」の許可が要り、${SIGNED_WHEN_APPROVED})。`;

export const NOT_YOUR_SOCKET = `このソケットは DevHub が自分で始めた ssh のためのものです。${USE_YOUR_OWN_SOCKET}`;
export const ownSocketFor = (host: string): string =>
	`DevHub 自身の ssh が ${host} へつなぐためのソケット`;

type OwnHostsPorts = Pick<
	SshSecretsPorts,
	"upstream" | "launchVariable" | "directory" | "home" | "knownHostsFiles"
>;

interface AskedOfHost extends HostKeys {
	readonly identityAgent: string | undefined;
}

export class OwnHosts {
	readonly #ports: OwnHostsPorts;
	/** `host`'s `IdentityAgent` is DevHub's own socket: said, not used. */
	readonly #itself: (host: string, written: string) => void;
	/** By host, as last `asked`. */
	readonly #hosts = new Map<string, AskedOfHost>();

	constructor(
		ports: OwnHostsPorts,
		itself: (host: string, written: string) => void,
	) {
		this.#ports = ports;
		this.#itself = itself;
	}

	asked(host: string, known: AskedOfHost): void {
		this.#hosts.set(host, known);
	}

	/** Whether an `IdentityAgent` names an agent of its own to pass through to. */
	names(written: string | undefined): boolean {
		return this.#identityAgent(written).kind === "path";
	}

	passesOn(host: string): boolean {
		return this.names(this.#hosts.get(host)?.identityAgent);
	}

	#identityAgent(written: string | undefined) {
		return readIdentityAgent(written, (name) =>
			this.#ports.launchVariable?.(name),
		);
	}

	/**
	 * The host's `IdentityAgent` only for a connection that is DevHub's ssh to it
	 * (`unattributed`); otherwise the `SSH_AUTH_SOCK` DevHub started with (an
	 * Agent's ssh read ssh_config itself). Never one of DevHub's own sockets:
	 * that would ask itself.
	 */
	upstreamOf(
		owner: AgentOwner,
		binding: SessionBinding | undefined,
	): UpstreamChoice | undefined {
		const own = (path: string | undefined) =>
			path === undefined ||
			path === "" ||
			isWithin(path, this.#ports.directory);
		if (
			owner.kind === "devhub" &&
			this.unattributed(owner.host, binding) === undefined
		) {
			const written = this.#hosts.get(owner.host)?.identityAgent;
			const agent = this.#identityAgent(written);
			if (agent.kind === "none") return undefined;
			if (agent.kind === "path") {
				const path = expandHome(agent.path, this.#ports.home);
				if (!own(path)) return { path, configured: true };
				this.#itself(owner.host, written ?? "");
				return undefined;
			}
		}
		const path = this.#ports.upstream();
		return path === undefined || own(path)
			? undefined
			: { path, configured: false };
	}

	/**
	 * By the files ssh reads for the host (`ssh -G`) on DevHub's own socket, by
	 * ssh's default ones on an Agent's.
	 */
	namesOf(
		owner: AgentOwner,
		hostKey: Buffer,
		among?: readonly string[],
	): readonly string[] {
		const files =
			owner.kind === "devhub" ? this.#hosts.get(owner.host)?.files : undefined;
		return namesOfHostKey(
			hostKey,
			files !== undefined && files.length > 0
				? files
				: (this.#ports.knownHostsFiles?.() ?? knownHostsFiles()),
			among,
		);
	}

	/** Which of `names` the connection is proven to be to. */
	boundTo(
		owner: AgentOwner,
		binding: SessionBinding | undefined,
		names: readonly string[],
	): readonly string[] {
		return binding === undefined || binding.forwarding
			? []
			: this.namesOf(owner, binding.hostKey, names);
	}

	/**
	 * Why a connection to DevHub's own socket for `host` is not shown DevHub's
	 * keys; undefined: it is bound to the host. Any other may be any program of
	 * the person's that found the socket, so it fails closed.
	 */
	unattributed(
		host: string,
		binding: SessionBinding | undefined,
	): string | undefined {
		const names = this.#hosts.get(host)?.names ?? [host];
		if (this.boundTo({ kind: "devhub", host }, binding, names).length > 0)
			return undefined;
		const why =
			binding === undefined
				? `接続先を確かめられない (session-bind がない: ${UNBOUND_BY}。または、ホスト鍵が証明書 (@cert-authority) で、DevHub のエージェントがまだそれを読めない)`
				: binding.forwarding
					? `${FORWARDED_AGENT} だった`
					: `知らせた接続先のホスト鍵 (${fingerprint(binding.hostKey)}) が、known_hosts にある ${names.join(" / ")} の鍵のどれでもない`;
		const withheld = this.passesOn(host)
			? KEYS_WITHHELD
			: `${KEYS_UNUSED}、マスター自身のエージェントの鍵だけを渡しました`;
		return `${ownSocketFor(host)}に、${host} への DevHub の ssh だと確かめられない接続が来た (${why}) ため、${withheld}。${NOT_YOUR_SOCKET}DevHub の SSH ワークスペースの接続でこうなったなら、マスターに、${host} のホスト鍵 (ProxyJump の踏み台なら、その鍵) が ssh の読む known_hosts に載っているか確かめてもらうよう頼んでください (ホスト鍵が証明書のホストには、まだ DevHub の鍵を使えません)。${RETRY_CHANGES_NOTHING}。`;
	}
}

/**
 * What a host's `IdentityAgent` names, as `ssh -G` printed it. `none` too for a
 * `$NAME` DevHub's environment does not have.
 */
export function readIdentityAgent(
	written: string | undefined,
	variable: (name: string) => string | undefined,
):
	| { readonly kind: "inherit" }
	| { readonly kind: "none" }
	| { readonly kind: "path"; readonly path: string } {
	const value = written?.trim() ?? "";
	if (value === "" || value === "SSH_AUTH_SOCK") return { kind: "inherit" };
	if (value === "none") return { kind: "none" };
	const named = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/u.exec(value);
	if (named !== null) {
		const path = variable(named[1]!);
		return path === undefined || path === ""
			? { kind: "none" }
			: { kind: "path", path };
	}
	return { kind: "path", path: value };
}
