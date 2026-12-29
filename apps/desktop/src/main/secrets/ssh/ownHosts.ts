/**
 * DevHub's own agent socket for a host is for DevHub's ssh to that host, and
 * nothing else: whether a connection to it is that ssh's (bound to a key
 * known_hosts holds for the host), and which agent of the person's it passes
 * through to. What the host's keys are known under is what `connection` was
 * last told.
 *
 * It is also where a host key's names are looked up for every socket, an
 * Agent's too (`namesOf`, `boundTo`).
 */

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

/** The use of DevHub's own keys that such a connection gets none of. */
const KEYS_UNUSED = "DevHub の鍵 ([[ssh.keys]]) を見せず、読まず、署名もせず";
/** What a connection on DevHub's own socket that is not DevHub's gets: the person's agent alone. */
export const KEYS_WITHHELD = `${KEYS_UNUSED}、~/.ssh/config の IdentityAgent のエージェントにもつながず、DevHub を起動したときの SSH_AUTH_SOCK のエージェントの鍵だけを渡しました`;
/** What an Agent that came to another's socket does instead. */
export const SSH_ON_YOUR_OWN =
	"DevHub が設定した自分の SSH_AUTH_SOCK のまま ssh してください";
/** The same, said to one that came to DevHub's own. */
export const USE_YOUR_OWN_SOCKET = `エージェントは、${SSH_ON_YOUR_OWN} (鍵での署名には「${grantLabel("ssh")}」の許可と、マスターの承認が要ります)。`;

/** Whose socket DevHub's own is, and what an Agent that came to it does instead. */
export const NOT_YOUR_SOCKET = `このソケットは DevHub が自分で始めた ssh のためのものです。${USE_YOUR_OWN_SOCKET}`;
/** DevHub's own socket for `host`, in words. */
export const ownSocketFor = (host: string): string =>
	`DevHub 自身の ssh が ${host} へつなぐためのソケット`;

type OwnHostsPorts = Pick<
	SshSecretsPorts,
	"upstream" | "launchVariable" | "directory" | "home" | "knownHostsFiles"
>;

export class OwnHosts {
	readonly #ports: OwnHostsPorts;
	/** `host`'s `IdentityAgent` (`written`) is DevHub's own socket: said, not used. */
	readonly #itself: (host: string, written: string) => void;
	/**
	 * For each host DevHub's own ssh goes to, where its host keys are known
	 * and its `IdentityAgent` (`connection`'s `hostKeys` and
	 * `identityAgent`), as last asked.
	 */
	readonly #hosts = new Map<
		string,
		HostKeys & { readonly identityAgent: string | undefined }
	>();

	constructor(
		ports: OwnHostsPorts,
		itself: (host: string, written: string) => void,
	) {
		this.#ports = ports;
		this.#itself = itself;
	}

	/** What `connection` was asked with for `host`. */
	asked(
		host: string,
		known: HostKeys & { readonly identityAgent: string | undefined },
	): void {
		this.#hosts.set(host, known);
	}

	/** Whether an `IdentityAgent` names an agent of its own to pass through to. */
	names(written: string | undefined): boolean {
		return this.#identityAgent(written).kind === "path";
	}

	/** Whether `host`'s own `IdentityAgent` is passed through to. */
	passesOn(host: string): boolean {
		return this.names(this.#hosts.get(host)?.identityAgent);
	}

	#identityAgent(written: string | undefined) {
		return readIdentityAgent(written, (name) =>
			this.#ports.launchVariable?.(name),
		);
	}

	/**
	 * The person's agent `owner`'s connection passes through to: the host's
	 * `IdentityAgent` (ssh_config's, as `connection` was told it) for
	 * DevHub's own ssh on a connection bound to its host (the rule that
	 * shows DevHub's keys there, `unattributed`), and otherwise the
	 * `SSH_AUTH_SOCK` DevHub started with, as ever: an Agent's socket (whose
	 * ssh read ssh_config itself), or a program that found DevHub's own.
	 * `IdentityAgent none` is no agent on a bound connection. Never one of
	 * DevHub's own sockets: that would ask itself.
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
	 * The names `hostKey` is known under to `owner`'s ssh (`namesOfHostKey`):
	 * by the files ssh reads for the host (`ssh -G`) on DevHub's own socket,
	 * and by ssh's default ones where none are known, as on an Agent's.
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

	/**
	 * Which of `names` `owner`'s connection is bound to: it is bound
	 * (`session-bind`), not forwarded, to a host key known under them. Empty:
	 * to none.
	 */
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
	 * Why a connection to DevHub's own socket for `host` is not shown
	 * DevHub's keys, or undefined: it is bound to one of the host's names
	 * (`boundTo`). Anything else may be any program of the person's that found the
	 * socket, so it is not signed for without approval, and fails closed:
	 * it gets the person's agent alone, as an Agent without the grant does.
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
 * What a host's `IdentityAgent` (as `ssh -G` printed it; undefined: none
 * set) names: a socket's path, the `SSH_AUTH_SOCK` DevHub started with
 * (`inherit`: none set, or the word `SSH_AUTH_SOCK`), or no agent (`none`,
 * and a `$NAME` DevHub's environment does not have).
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
