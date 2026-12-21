/**
 * Secrets for SSH (`docs/secrets.md`, "SSH"; `docs/decisions/secrets.md`,
 * records 2 and 3): what DevHub answers when an ssh asks for a password
 * (the askpass), and the signatures its own agent makes with the
 * `[[ssh.keys]]` keys it holds (`sshAgent.ts`): every `key`, and every
 * `file` with a `passphrase`, decrypted inside DevHub, so a passphrase
 * never leaves it — the askpass refuses every passphrase prompt. One place
 * decides, for both, who is asking and how it is approved:
 *
 * - **DevHub's own ssh** (SSH Workspaces: the master, commands, the hub)
 *   uses a matched login, a configured key or `[ssh] agent` (the person's
 *   agent of their choosing, 1Password's say: on a connection bound to the
 *   host only, `upstreamOf`) without a per-use approval:
 *   the person configured them and opened the Workspace. Its ssh runs with
 *   DevHub's own agent socket for that host (when a key is held), which
 *   shows and signs with DevHub's keys only on a connection bound to that
 *   host's key (`withheld`, `docs/decisions/secrets.md`, record 5): the
 *   socket's path, in a directory any process of the person's can list,
 *   proves nothing about who connected. For a host that
 *   needs a password (`needsAskpass`), with
 *   `SSH_ASKPASS_REQUIRE=force` and the askpass program for DevHub's ssh,
 *   instead of `BatchMode=yes` (`connection`, read by `runtime/ssh.ts`). That
 *   program proves it is DevHub's by a token of this run, piped to
 *   `secrets askpass --own`: nothing else gets an answer without an
 *   approval.
 * - **An Agent's ssh** gets `SSH_AUTH_SOCK` (a socket of its own),
 *   `SSH_ASKPASS` and `SSH_ASKPASS_REQUIRE=force` in its environment
 *   (`agentEnvironment`). Each password and signature needs the Agent's
 *   `secrets_for_programs` grant and the person's approval
 *   (`Credentials.approveSsh`). A signature's approval is remembered per
 *   `remember_until_quit`; a password's never is: nothing proves that ssh
 *   is the program asking, so the value goes to whoever asked. Without the
 *   grant, the Agent's socket is never shown DevHub's keys (`withheld`):
 *   its requests go to the person's agent alone and no reference is
 *   resolved for it, so listing keys cannot make 1Password ask.
 * - **A terminal that is no Agent** (someone running `secrets askpass`
 *   by hand) is asked every time, as for `secrets exec`.
 *
 * Every use and every refusal is a line of `credentials-audit.jsonl`. A
 * password goes to the program that asked (the askpass's answer); a key
 * and its passphrase never leave DevHub — the agent signs.
 */

import { randomBytes, createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
	secretsForProgramsRefusal,
	type AgentGrant,
} from "../../../model/browserAccess.js";
import {
	parseSecretRef,
	sourceOf,
	type SecretRef,
} from "../../../model/secretRef.js";
import { expandHomePath, type SshKeyEntry } from "../../../model/sshKeys.js";
import { shellQuote } from "../../runtime/quote.js";
import type { HostKeys } from "../../runtime/ssh.js";
import {
	CredentialRefused,
	candidateWords,
	type ApprovedVia,
	type Credentials,
	type LoginCandidate,
	type SshRequest,
} from "../credentials.js";
import { recordRef } from "../logins.js";
import type { SecretValue } from "../secretValue.js";
import { promptPathIs, readAskpassPrompt } from "./askpassPrompt.js";
import { namesOfHostKey, plainNamesOfHostKey } from "./knownHosts.js";
import {
	SshAgent,
	type AgentKey,
	type AgentOwner,
	type AgentPolicy,
	type Binding,
	type UpstreamChoice,
} from "./sshAgent.js";
import {
	fingerprint,
	parsePrivateKey,
	SshKeyRefused,
	type HeldKey,
} from "./sshKeys.js";

/** Who asks the askpass. */
export type AskpassCaller =
	/** DevHub's own ssh: the token it was given, and its Workspace's host. */
	| {
			readonly kind: "devhub";
			readonly token: string | undefined;
			readonly host: string | undefined;
	  }
	| {
			readonly kind: "agent";
			readonly agentId: string;
			readonly agentName: string;
			readonly workspaceId: string;
	  }
	/** A terminal that is no Agent's. */
	| {
			readonly kind: "terminal";
			readonly name: string;
			readonly workspaceId: string;
	  };

export interface SshSecretsPorts {
	readonly credentials: Credentials;
	/** `[[ssh.keys]]` as the settings have it now. */
	keys(): readonly SshKeyEntry[];
	/** `[credentials] sources`. */
	sources(): readonly string[];
	/** The Agent's grants now. */
	grants(agentId: string): readonly AgentGrant[];
	/** How the person checks a grant, as the command line labels it. */
	toggle(grant: AgentGrant): string;
	/** An Agent's name and Workspace; undefined: no such Agent now. */
	agent(
		agentId: string,
	): { readonly name: string; readonly workspaceId: string } | undefined;
	/** The person's own agent (`SSH_AUTH_SOCK` as DevHub started); undefined: none. */
	upstream(): string | undefined;
	/**
	 * `[ssh] agent` as the settings have it now (an absolute or `~/` path):
	 * the person's agent DevHub's own ssh passes through to instead of
	 * `upstream`, on a connection bound to its host. Never an Agent's.
	 */
	agentSocket(): string | undefined;
	/** Where the sockets and the askpass programs go: a 0700 directory, short enough for a socket. */
	readonly directory: string;
	/** The `devhub` command on this machine, and the control socket it reaches DevHub by. */
	readonly devhub: string;
	readonly controlSocket: string;
	/** `$HOME`, for a `file` written with `~/`. */
	readonly home: string;
	/** The known_hosts files (tests give their own). */
	knownHostsFiles?(): readonly string[];
}

/** What DevHub's own ssh to one host runs with. */
export interface SshConnectionSecrets {
	/** Whether it answers prompts through the askpass (`BatchMode` off). */
	readonly askpass: boolean;
	/** The variables it runs with, beside its own. */
	readonly environment: Readonly<Record<string, string>>;
}

/**
 * Where DevHub's agent sockets and askpass programs go: `<userData>/ssh-agent`,
 * or, when a socket there would pass the 104 bytes a Unix socket's path may
 * have (macOS's `~/Library/Application Support/…` under a long name),
 * `~/.devhub/ssh-agent/<profile>`, as the control sockets do (`ssh.ts`).
 */
export function chooseAgentDirectory(
	userDataDirectory: string,
	home: string,
): string {
	const fits = (directory: string) =>
		Buffer.byteLength(join(directory, `a-${"0".repeat(36)}.sock`)) < 104;
	const preferred = join(userDataDirectory, "ssh-agent");
	if (fits(preferred)) return preferred;
	return join(
		home,
		".devhub",
		"ssh-agent",
		createHash("sha256").update(userDataDirectory).digest("hex").slice(0, 8),
	);
}

/**
 * An Agent's socket's name: its id (a UUID) as it is, the same path in
 * every run (`resume`); anything else hashed.
 */
function socketName(agentId: string): string {
	return /^[0-9A-Za-z-]{1,40}$/u.test(agentId)
		? agentId
		: createHash("sha256").update(agentId).digest("hex").slice(0, 36);
}

/** The variables DevHub's own ssh reads its token and host from. */
export const SSH_TOKEN_VARIABLE = "DEVHUB_SSH_TOKEN";
export const SSH_HOST_VARIABLE = "DEVHUB_SSH_HOST";

/** The askpass programs, for Agents and for DevHub's own ssh, and DevHub's socket. */
const AGENT_ASKPASS = "askpass";
const OWN_ASKPASS = "askpass-devhub";
/** DevHub's own socket for `host`: one per host, so a binding is checked against that host. */
function ownSocketName(host: string): string {
	return `d-${createHash("sha256").update(host).digest("hex").slice(0, 16)}.sock`;
}

/**
 * `[ssh] agent` did not answer: what the socket said, and what to do. The
 * connection goes on without it (DevHub's keys, a password), and ssh's own
 * failure, if it fails, is said where the Workspace's failure is.
 */
export function agentUnreachable(path: string, why: string): string {
	return `[ssh] agent の ${path} につながりませんでした (${why})。そのエージェントの鍵なしで続けます。1Password の SSH エージェントなら、1Password を開き、設定の「開発者」で SSH エージェントを使うようにしてください。ほかのエージェントなら、動いているか、パスが合っているかを確かめてください。設定を直すか、エージェントが動きだせば、次に開く接続から使います。`;
}

/** What a line of the log is about: a use approved, or what was refused before one. */
type Use = SshRequest["use"];
type Logged = Use | "passphrase" | "prompt" | "listing";

const LOGGED_ACTION: Readonly<Record<Logged, string>> = {
	password: "ssh-password",
	passphrase: "ssh-passphrase",
	signature: "ssh-signature",
	prompt: "ssh-askpass",
	listing: "ssh-identities",
};

/** How an approval was given, as the log says it. */
function viaWords(via: ApprovedVia | "devhub"): string {
	switch (via) {
		case "devhub":
			return "DevHub 自身の接続 (設定どおり、承認なし)";
		case "touch-id":
			return "Touch ID";
		case "dialog":
			return "ダイアログのボタン";
		case "remembered":
			return "DevHub を終えるまで覚えた承認";
	}
}

export class SshSecrets {
	readonly #ports: SshSecretsPorts;
	readonly #token = randomBytes(32).toString("hex");
	readonly agent: SshAgent;
	/** Each `key` reference's public blob, once seen: not secret, kept for the run. */
	readonly #blobs = new Map<string, Buffer>();
	/**
	 * For each host DevHub's own ssh goes to, where its host keys are known
	 * (`connection`'s `hostKeys`), as last asked.
	 */
	readonly #ownHosts = new Map<string, HostKeys>();
	#written = false;

	constructor(ports: SshSecretsPorts) {
		this.#ports = ports;
		this.agent = new SshAgent(
			this.#policy(),
			(owner, key, why) => {
				this.#log(owner, "signature", key.ref, "", "refused", why);
			},
			(owner, why) => {
				this.#log(owner, "listing", "DevHub の鍵", "", "refused", why);
			},
		);
	}

	// ------------------------------------------------------- environments

	/** The askpass programs, written once: they name this machine's `devhub`. */
	#write(): void {
		if (this.#written) return;
		const directory = this.#ports.directory;
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		chmodSync(directory, 0o700);
		const devhub = shellQuote(this.#ports.devhub);
		const socket = shellQuote(this.#ports.controlSocket);
		const head = [
			"#!/bin/sh",
			"# Generated by DevHub - do not edit. ssh's SSH_ASKPASS: DevHub answers",
			"# a password prompt on stdout, or refuses on stderr (a key's passphrase",
			"# never: DevHub's agent holds the key)",
			'# (docs/secrets.md, "SSH").',
		];
		writeFileSync(
			join(directory, AGENT_ASKPASS),
			[
				...head,
				`DEVHUB_CONTROL_SOCKET=${socket} exec ${devhub} --tell secrets askpass -- "$1"`,
				"",
			].join("\n"),
			{ mode: 0o700 },
		);
		writeFileSync(
			join(directory, OWN_ASKPASS),
			[
				...head,
				"# DevHub's own ssh: its token goes on stdin, never in an argv.",
				`printf '%s' "\${${SSH_TOKEN_VARIABLE}-}" |`,
				`\tDEVHUB_CONTROL_SOCKET=${socket} DEVHUB_MACHINE=local DEVHUB_ORIGIN= \\`,
				`\t${devhub} --tell secrets askpass --own --host "\${${SSH_HOST_VARIABLE}-}" -- "$1"`,
				"",
			].join("\n"),
			{ mode: 0o700 },
		);
		chmodSync(join(directory, AGENT_ASKPASS), 0o700);
		chmodSync(join(directory, OWN_ASKPASS), 0o700);
		this.#written = true;
	}

	/** The socket of `owner`, listening. */
	#socket(owner: AgentOwner): string {
		const path =
			owner.kind === "devhub"
				? join(this.#ports.directory, ownSocketName(owner.host))
				: join(this.#ports.directory, `a-${socketName(owner.agentId)}.sock`);
		this.#write();
		this.agent.listen(path, owner);
		return path;
	}

	/**
	 * What an Agent's processes run with (`agentWiring.ts`): its own agent
	 * socket, and the askpass, forced.
	 */
	agentEnvironment(agentId: string): Readonly<Record<string, string>> {
		return {
			SSH_AUTH_SOCK: this.#socket({ kind: "agent", agentId }),
			SSH_ASKPASS: join(this.#ports.directory, AGENT_ASKPASS),
			SSH_ASKPASS_REQUIRE: "force",
		};
	}

	/**
	 * Whether DevHub's own ssh to a host named `names` (its alias, and the
	 * `HostName` ssh resolves it to) needs the askpass, for a password: a
	 * DevHub login entry for `ssh://<name>`, or a 1Password vault among the
	 * sources (whose logins are not listed for this: that would make
	 * 1Password ask at every opening). A key's passphrase never does: DevHub's
	 * agent holds the key.
	 */
	needsAskpass(names: readonly string[]): boolean {
		const sources = this.#ports.sources();
		if (sources.some((source) => source.startsWith("op://"))) return true;
		const origins = new Set(names.map((name) => `ssh://${name.toLowerCase()}`));
		return this.#ports.credentials.book.list().some((record) => {
			const ref = recordRef(record);
			return (
				ref !== undefined &&
				sources.includes(sourceOf(ref)) &&
				record.origins.some((origin) => origins.has(origin))
			);
		});
	}

	/**
	 * What DevHub's own ssh to `host` runs with (`names`: the host and what
	 * ssh resolves it to; `hostKeys`: where the keys of its connections are
	 * known, `ProxyJump` hops included). Nothing
	 * when nothing is configured: the agent's socket for `host` only with a
	 * key to hold, the askpass only when `needsAskpass`.
	 */
	connection(
		host: string,
		names: readonly string[],
		hostKeys: HostKeys = { names, files: [] },
	): SshConnectionSecrets {
		// DevHub's socket for the host: for a key DevHub holds, or for
		// `[ssh] agent`, which is passed through to only from there.
		const keyed =
			this.#agentKeys().length > 0 || this.#ports.agentSocket() !== undefined;
		const askpass = this.needsAskpass(names);
		this.#ownHosts.set(host, hostKeys);
		return {
			askpass,
			environment: {
				...(keyed
					? { SSH_AUTH_SOCK: this.#socket({ kind: "devhub", host }) }
					: {}),
				...(askpass
					? {
							SSH_ASKPASS:
								(this.#write(), join(this.#ports.directory, OWN_ASKPASS)),
							SSH_ASKPASS_REQUIRE: "force",
							[SSH_TOKEN_VARIABLE]: this.#token,
							[SSH_HOST_VARIABLE]: host,
						}
					: {}),
			},
		};
	}

	/**
	 * DevHub started again: the sockets of `agentIds`, the Agents on this
	 * machine that ran on through the quit (their hosts keep running in
	 * tmux, with `SSH_AUTH_SOCK` and `SSH_ASKPASS` set), listen again at the
	 * paths they were given, and the askpass programs are written again
	 * (this run's `devhub`). Each socket's name is its Agent's id.
	 */
	resume(agentIds: readonly string[]): void {
		for (const agentId of agentIds) this.#socket({ kind: "agent", agentId });
	}

	/** Settings or the store changed: the public halves are learned again. */
	forget(): void {
		this.#blobs.clear();
	}

	/** DevHub quitting: every socket goes. */
	close(): void {
		this.agent.closeAll();
	}

	// ------------------------------------------------------------ askpass

	/**
	 * The answer to `prompt`, a password revealed for the program that asked
	 * (ssh's pipe, as far as anything can tell), or a `CredentialRefused`
	 * that says why not, complete on its own. A passphrase is never an
	 * answer: DevHub's agent holds the keys it has one for.
	 */
	async askpass(
		prompt: string,
		caller: AskpassCaller,
		gone?: AbortSignal,
	): Promise<string> {
		const owner = this.#ownerOf(caller);
		const read = readAskpassPrompt(prompt);
		const firstLine = prompt.split("\n")[0]!.trim();
		const refuse: (
			use: Logged,
			item: string,
			host: string,
			message: string,
		) => never = (use, item, host, message) => {
			this.#log(owner, use, item, host, "refused", message);
			throw new CredentialRefused(message);
		};
		if (caller.kind === "devhub" && caller.token !== this.#token)
			refuse(
				"prompt",
				firstLine,
				caller.host ?? "",
				"DevHub 自身の ssh の印 (--own の token) がこの DevHub のものではないため、ssh の問いに答えませんでした。--own は DevHub が自分の ssh のために書いたプログラムだけが使います。エージェントの ssh には DevHub が SSH_ASKPASS を設定済みなので、それをそのまま使ってください。",
			);
		if (read.kind === "host-key")
			refuse(
				"prompt",
				firstLine,
				read.host,
				`ssh が ${read.host === "" ? "接続先" : `\`${read.host}\``} のホスト鍵を受け入れるか尋ねましたが、ホスト鍵を受け入れるかはマスターが決めることなので答えませんでした。マスターに、一度自分でこのホストに接続してホスト鍵を確かめてもらうよう頼んでください。`,
			);
		if (read.kind === "unknown")
			refuse(
				"prompt",
				firstLine,
				"",
				`ssh が ${JSON.stringify(firstLine)} と尋ねましたが、DevHub が答えるのは OpenSSH のパスワードの問い (<user>@<host>'s password: と (<user>@<host>) Password:) だけなので答えませんでした (鍵のパスフレーズは、DevHub のエージェントが鍵を持って署名するので答えません)。ほかの問い (PIN、確認、サーバー独自の問い) には、マスターが自分のターミナルで答える必要があります。`,
			);
		if (read.kind === "passphrase")
			refuse(
				"passphrase",
				read.path,
				caller.kind === "devhub" ? (caller.host ?? "") : "",
				this.#passphraseRefusal(read.path, caller),
			);
		if (caller.kind === "agent" && !this.#granted(caller.agentId))
			refuse(
				"password",
				`${read.user}@${read.host}`,
				read.host,
				secretsForProgramsRefusal(
					caller.agentName,
					`ssh://${read.host} のユーザー ${read.user} のパスワード`,
					(grant: AgentGrant) => this.#ports.toggle(grant),
					"ssh には何も渡していません",
				),
			);
		const value = await this.#password(
			read.user,
			read.host,
			caller,
			owner,
			gone,
		);
		return value.reveal("ssh");
	}

	/**
	 * Why a key's passphrase prompt is not answered, and what to do: the
	 * passphrase stays in DevHub, whose agent signs with each key it has one
	 * for; ssh asked because it did not use that agent, because the Agent
	 * lacks the grant (its socket is shown none of DevHub's keys), or
	 * because the key is not in `[[ssh.keys]]`.
	 */
	#passphraseRefusal(path: string, caller: AskpassCaller): string {
		const head = `ssh が鍵 \`${path}\` のパスフレーズを求めましたが、DevHub はパスフレーズを誰にも渡さないので答えませんでした (askpass の答えは尋ねてきたプログラムにそのまま渡り、それが ssh だと確かめる方法がないため)。`;
		const held = this.#ports
			.keys()
			.some(
				(one) =>
					one.file !== undefined &&
					one.passphrase !== undefined &&
					promptPathIs(path, expandHomePath(one.file, this.#ports.home)),
			);
		if (!held)
			return `${head}パスフレーズ付きの鍵は、DevHub の SSH エージェントが自分で開いて署名します。マスターに、settings.toml に [[ssh.keys]] file = "${path}" と passphrase = "<パスフレーズを保存した参照>" を書いてもらうよう頼んでください。そのあとは ssh がパスフレーズを聞かず、DevHub のエージェント (SSH_AUTH_SOCK) が署名します。再試行しても結果は変わりません。`;
		if (caller.kind === "agent" && !this.#granted(caller.agentId))
			return `${head}この鍵は DevHub の SSH エージェントが持っていますが、許可がないエージェントの ssh には DevHub の鍵を見せません。${secretsForProgramsRefusal(
				caller.agentName,
				`鍵 ${path} での署名`,
				(grant: AgentGrant) => this.#ports.toggle(grant),
				"ssh には何も渡していません",
			)}`;
		return `${head}この鍵は DevHub の SSH エージェントが持っていて、SSH_AUTH_SOCK が DevHub のエージェントを指していれば、ssh はパスフレーズを聞かずにそれで署名します。ssh がそれを使わなかったのは、SSH_AUTH_SOCK を変えた、~/.ssh/config の IdentityAgent が別のエージェントを指している、IdentitiesOnly で鍵のファイルだけを使おうとした (公開鍵 .pub がなく、ファイルから公開鍵を読めない形の鍵) などのためです。SSH_AUTH_SOCK を DevHub が設定したままにして実行し直してください。ただし、DevHub のエージェントがこの鍵を開けなかったとき (passphrase の参照が違う、鍵の形式や暗号を読めない、ファイルを読めない、1Password が使えない) や、署名がマスターに承認されなかったり断られたりしたときも、ssh は鍵のファイルに戻ってパスフレーズを聞きます。そのときは再試行しても変わらないので、繰り返さず、マスターに devhub --tell secrets log (road ssh) で理由を見てもらうよう頼んでください。SSH_AUTH_SOCK も理由でなければ、マスターに ~/.ssh/config を確かめてもらうよう頼んでください。`;
	}

	#ownerOf(caller: AskpassCaller): AgentOwner | "terminal" {
		if (caller.kind === "devhub")
			return { kind: "devhub", host: caller.host ?? "" };
		if (caller.kind === "agent")
			return { kind: "agent", agentId: caller.agentId };
		return "terminal";
	}

	#granted(agentId: string): boolean {
		return this.#ports.grants(agentId).includes("secrets_for_programs");
	}

	async #password(
		user: string,
		host: string,
		caller: AskpassCaller,
		owner: AgentOwner | "terminal",
		gone: AbortSignal | undefined,
	): Promise<SecretValue> {
		const credentials = this.#ports.credentials;
		const item = `${user}@${host}`;
		const list = await credentials.logins(`ssh://${host}`);
		const matched = list.candidates.filter((one) => one.user === user);
		if (matched.length === 0) {
			const sources =
				list.sources.length === 0 ? "なし" : list.sources.join(", ");
			const unread =
				list.unread.length === 0
					? ""
					: ` 読めなかった出どころがあります: ${list.unread.join(" / ")}。`;
			const message = `ssh が \`${item}\` のパスワードを求めましたが、[credentials] sources (${sources}) に \`ssh://${host}\` のユーザー \`${user}\` のログイン情報がないため答えませんでした。${unread}マスターに、このホストのログイン情報を DevHub か 1Password に登録してもらうよう頼んでください (DevHub なら \`devhub --tell secrets logins add devhub://web/<名前> --origin ssh://${host} --user ${user}\` にパスワードを標準入力から渡す。1Password なら、sources の保管庫のログイン項目のウェブサイトに ssh://${host}、ユーザー名に ${user})。再試行しても結果は変わりません。`;
			this.#log(owner, "password", item, host, "refused", message);
			throw new CredentialRefused(message);
		}
		const chosen: LoginCandidate = matched[0]!;
		const via = await this.#approve(
			caller,
			"password",
			candidateWords(chosen),
			[chosen.password],
			host,
			gone,
			item,
		);
		return this.#resolve(owner, "password", item, host, via, chosen.password);
	}

	#ref(text: string): SecretRef {
		const parsed = parseSecretRef(text);
		if ("problem" in parsed) throw new CredentialRefused(parsed.problem);
		return parsed;
	}

	/** No approval for DevHub's own ssh; the person's for anyone else. */
	async #approve(
		caller:
			| AskpassCaller
			| { readonly kind: "agent-socket"; readonly agentId: string },
		use: Use,
		item: string,
		refs: readonly SecretRef[],
		host: string,
		gone: AbortSignal | undefined,
		logged: string,
		/** Whether the connection is bound to its host (`session-bind`, not forwarded): only then may an approval be remembered. */
		bound = false,
	): Promise<ApprovedVia | "devhub"> {
		if (caller.kind === "devhub") return "devhub";
		const credentials = this.#ports.credentials;
		let agentId: string | undefined;
		let agentName: string;
		let workspaceId: string;
		if (caller.kind === "terminal") {
			agentName = caller.name;
			workspaceId = caller.workspaceId;
		} else {
			agentId = caller.agentId;
			const agent =
				caller.kind === "agent"
					? { name: caller.agentName, workspaceId: caller.workspaceId }
					: this.#ports.agent(caller.agentId);
			if (agent === undefined) {
				const message = `この ssh のソケットのエージェント (${caller.agentId}) はもう DevHub にいないため、${item} を使いませんでした。`;
				this.#log(
					{ kind: "agent", agentId: caller.agentId },
					use,
					logged,
					host,
					"refused",
					message,
				);
				throw new CredentialRefused(message);
			}
			agentName = agent.name;
			workspaceId = agent.workspaceId;
		}
		const owner: AgentOwner | "terminal" =
			agentId === undefined ? "terminal" : { kind: "agent", agentId };
		let via: ApprovedVia;
		try {
			via = await credentials.approveSsh({
				agentId,
				agentName,
				workspaceId,
				use,
				item,
				refs,
				host,
				bound,
				...(gone === undefined ? {} : { gone }),
			});
		} catch (failure: unknown) {
			const message =
				failure instanceof Error ? failure.message : String(failure);
			this.#log(owner, use, logged, host, "refused", message);
			throw failure;
		}
		// The grant may have gone while the person was asked.
		if (agentId !== undefined && !this.#granted(agentId)) {
			const message = secretsForProgramsRefusal(
				agentName,
				item,
				(grant: AgentGrant) => this.#ports.toggle(grant),
				"ssh には何も渡していません",
			);
			this.#log(owner, use, logged, host, "refused", message);
			throw new CredentialRefused(message);
		}
		return via;
	}

	async #resolve(
		owner: AgentOwner | "terminal",
		use: "password",
		item: string,
		host: string,
		via: ApprovedVia | "devhub",
		ref: SecretRef,
	): Promise<SecretValue> {
		try {
			const value = await this.#ports.credentials.resolveRef(
				ref,
				`ssh のパスワード (${item})`,
				"ssh に渡していません",
			);
			this.#log(owner, use, item, host, "ok", `承認: ${viaWords(via)}`);
			return value;
		} catch (failure: unknown) {
			const message =
				failure instanceof Error ? failure.message : String(failure);
			this.#log(
				owner,
				use,
				item,
				host,
				"failed",
				`承認: ${viaWords(via)}、${message}`,
			);
			throw failure;
		}
	}

	// -------------------------------------------------------------- agent

	/**
	 * The entries of `[[ssh.keys]]` DevHub's agent holds: each `key`, and
	 * each `file` with a `passphrase` (DevHub decrypts it, so ssh never asks
	 * for the passphrase). A `file` without one is ssh's to read itself.
	 */
	#agentKeys(): (SshKeyEntry & { readonly ref: string })[] {
		return this.#ports.keys().flatMap((entry) => {
			if (entry.key !== undefined) return [{ ...entry, ref: entry.key }];
			if (entry.file !== undefined && entry.passphrase !== undefined)
				return [{ ...entry, ref: entry.file }];
			return [];
		});
	}

	/** The entry of `[[ssh.keys]]` a held key is. */
	#entry(key: AgentKey): SshKeyEntry | undefined {
		return this.#agentKeys().find((one) => one.ref === key.ref);
	}

	/** The key's text: its reference resolved, or its file read now. */
	async #keyText(entry: SshKeyEntry, why: string): Promise<string> {
		if (entry.key !== undefined)
			return (
				await this.#ports.credentials.resolveRef(
					this.#ref(entry.key),
					why,
					"署名していません",
				)
			).reveal("ssh");
		const file = entry.file ?? "";
		try {
			return readFileSync(expandHomePath(file, this.#ports.home), "utf8");
		} catch (failure: unknown) {
			throw new CredentialRefused(
				`[[ssh.keys]] の鍵のファイル ${file} を読めませんでした (${failure instanceof Error ? failure.message : String(failure)})。署名していません。マスターに、file のパスが今のこのマシンの鍵のファイルを指しているか確かめてもらうよう頼んでください。`,
			);
		}
	}

	/** The key, resolved or read now (its passphrase too); never kept here. */
	async #load(key: AgentKey, why: string): Promise<HeldKey> {
		const entry = this.#entry(key);
		if (entry === undefined)
			throw new CredentialRefused(
				`[[ssh.keys]] に ${key.ref} の項目がもうありません。`,
			);
		const credentials = this.#ports.credentials;
		const text = await this.#keyText(entry, why);
		const passphrase =
			entry.passphrase === undefined
				? undefined
				: await credentials.resolveRef(
						this.#ref(entry.passphrase),
						why,
						"署名していません",
					);
		try {
			const held = parsePrivateKey(text, passphrase?.reveal("ssh"));
			this.#blobs.set(key.ref, held.blob);
			return held;
		} catch (failure: unknown) {
			if (failure instanceof SshKeyRefused)
				throw new CredentialRefused(
					`[[ssh.keys]] の鍵 ${key.ref} を読めませんでした: ${failure.message}`,
				);
			throw failure;
		}
	}

	#policy(): AgentPolicy {
		return {
			keys: () =>
				this.#agentKeys().map((entry) => ({
					ref: entry.ref,
					hosts: entry.hosts ?? [],
				})),
			// Showing a key means reading it, and an op:// reference read
			// makes 1Password ask the person: an Agent without the grant is
			// shown none, asked again at each request (the grant can change).
			withheld: (owner, binding) => {
				// DevHub's own socket withholds `[ssh] agent` by the same rule
				// as its keys (`#upstreamOf`), so with either it is said.
				if (owner.kind === "devhub")
					return this.#agentKeys().length === 0 &&
						this.#ports.agentSocket() === undefined
						? undefined
						: this.#unattributed(owner.host, binding);
				if (this.#agentKeys().length === 0) return undefined;
				if (this.#granted(owner.agentId)) return undefined;
				const name = this.#ports.agent(owner.agentId)?.name ?? owner.agentId;
				return secretsForProgramsRefusal(
					name,
					"DevHub の鍵 ([[ssh.keys]]) の一覧と署名",
					(grant: AgentGrant) => this.#ports.toggle(grant),
					"このエージェントの ssh には DevHub の鍵を見せず、鍵の参照も読まず、マスター自身のエージェントの鍵だけを渡しました",
				);
			},
			publicBlob: async (owner, key) => {
				const kept = this.#blobs.get(key.ref);
				if (kept !== undefined) return kept;
				try {
					return (
						await this.#load(key, `SSH の鍵 ${key.ref} の公開鍵を知るため`)
					).blob;
				} catch (failure: unknown) {
					const message =
						failure instanceof Error ? failure.message : String(failure);
					console.error(
						`[devhub] DevHub's SSH agent could not read ${key.ref}: ${message}`,
					);
					// Not listed, so ssh may ask for its passphrase instead:
					// the log says why the key was not there.
					this.#log(
						owner,
						"listing",
						key.ref,
						"",
						"failed",
						`DevHub のエージェントがこの鍵を開けなかったため、一覧に出していません: ${message}`,
					);
					return undefined;
				}
			},
			comment: (owner, key) => {
				const only =
					key.hosts.length === 0 ? "" : `、${key.hosts.join(" / ")} だけ`;
				if (owner.kind === "devhub") return `${key.ref} (DevHub${only})`;
				return `${key.ref} (DevHub の鍵: 使うたびにマスターの承認が要る${only})`;
			},
			sign: async (request) => {
				const { owner, key } = request;
				const host = this.#hostWords(request.binding, request.hosts);
				const fingerprintOf = this.#blobs.get(key.ref);
				const item = `鍵 ${key.ref}${fingerprintOf === undefined ? "" : ` (${fingerprint(fingerprintOf)})`}`;
				if (owner.kind === "agent" && !this.#granted(owner.agentId)) {
					const name = this.#ports.agent(owner.agentId)?.name ?? owner.agentId;
					const message = secretsForProgramsRefusal(
						name,
						`${item}での署名`,
						(grant: AgentGrant) => this.#ports.toggle(grant),
						"ssh には何も渡していません",
					);
					this.#log(owner, "signature", key.ref, host, "refused", message);
					throw new CredentialRefused(message);
				}
				const refs: SecretRef[] = [];
				const entry = this.#entry(key);
				if (entry?.key !== undefined) refs.push(this.#ref(entry.key));
				// A file's key is approved by its passphrase's source.
				if (entry?.passphrase !== undefined)
					refs.push(this.#ref(entry.passphrase));
				const via = await this.#approve(
					owner.kind === "devhub"
						? { kind: "devhub", token: this.#token, host: owner.host }
						: { kind: "agent-socket", agentId: owner.agentId },
					"signature",
					item,
					refs,
					host,
					undefined,
					key.ref,
					request.binding !== undefined && !request.binding.forwarding,
				);
				try {
					const held = await this.#load(key, `SSH の署名 (${key.ref})`);
					const signature = held.sign(request.data, request.flags);
					this.#log(
						owner,
						"signature",
						key.ref,
						host,
						"ok",
						`承認: ${viaWords(via)}`,
					);
					return signature;
				} catch (failure: unknown) {
					const message =
						failure instanceof Error ? failure.message : String(failure);
					this.#log(
						owner,
						"signature",
						key.ref,
						host,
						"failed",
						`承認: ${viaWords(via)}、${message}`,
					);
					throw failure;
				}
			},
			upstream: (owner, binding) => this.#upstreamOf(owner, binding),
			unreachable: (owner, path, why) => {
				this.#log(
					owner,
					"listing",
					"[ssh] agent",
					owner.kind === "devhub" ? owner.host : "",
					"failed",
					agentUnreachable(path, why),
				);
			},
			...(this.#ports.knownHostsFiles === undefined
				? {}
				: { knownHostsFiles: () => this.#ports.knownHostsFiles!() }),
		};
	}

	/**
	 * The person's agent `owner`'s connection passes through to: `[ssh]
	 * agent` for DevHub's own ssh on a connection bound to its host (the
	 * rule that shows DevHub's keys there, `#unattributed`), and otherwise
	 * the `SSH_AUTH_SOCK` DevHub started with, as ever: an Agent's socket,
	 * or a program that found DevHub's own, never reaches `[ssh] agent`.
	 * Never one of DevHub's own sockets: that would ask itself.
	 */
	#upstreamOf(
		owner: AgentOwner,
		binding: Binding | undefined,
	): UpstreamChoice | undefined {
		const own = (path: string | undefined) =>
			path === undefined ||
			path === "" ||
			path.startsWith(`${this.#ports.directory}/`);
		const configured = this.#ports.agentSocket();
		if (
			owner.kind === "devhub" &&
			configured !== undefined &&
			this.#unattributed(owner.host, binding) === undefined
		) {
			const path = expandHomePath(configured, this.#ports.home);
			if (!own(path)) return { path, configured: true };
			this.#log(
				owner,
				"listing",
				"[ssh] agent",
				owner.host,
				"refused",
				`[ssh] agent の ${configured} は DevHub 自身のエージェントのソケットなので、使いませんでした (DevHub が自分に頼むことになる)。マスター自身の ssh-agent のソケット (1Password なら ~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock) を書いてください。`,
			);
			return undefined;
		}
		const path = this.#ports.upstream();
		return path === undefined || own(path)
			? undefined
			: { path, configured: false };
	}

	/**
	 * Why a connection to DevHub's own socket for `host` is not shown
	 * DevHub's keys, or undefined: it is bound (`session-bind`, not
	 * forwarded) to a host key known_hosts holds under one of the host's
	 * names. Anything else may be any program of the person's that found the
	 * socket, so it is not signed for without approval, and fails closed:
	 * it gets the person's agent alone, as an Agent without the grant does.
	 */
	#unattributed(
		host: string,
		binding: Binding | undefined,
	): string | undefined {
		const keys = this.#ownHosts.get(host) ?? { names: [host], files: [] };
		const names = keys.names;
		// The files ssh reads for this host (`ssh -G`), and the ones given.
		const files = [
			...new Set([...keys.files, ...(this.#ports.knownHostsFiles?.() ?? [])]),
		];
		if (
			binding !== undefined &&
			!binding.forwarding &&
			namesOfHostKey(
				binding.hostKey,
				names,
				files.length === 0 ? undefined : files,
			).length > 0
		)
			return undefined;
		const why =
			binding === undefined
				? "接続先を確かめられない (session-bind がない: OpenSSH 8.9 より前の ssh か、ssh 以外のプログラム。または、ホスト鍵が証明書 (@cert-authority) で、DevHub のエージェントがまだそれを読めない)"
				: binding.forwarding
					? "転送されたエージェントの接続 (ForwardAgent の先のホスト) だった"
					: `知らせた接続先のホスト鍵 (${fingerprint(binding.hostKey)}) が、known_hosts にある ${names.join(" / ")} の鍵のどれでもない`;
		const withheld =
			this.#ports.agentSocket() === undefined
				? "DevHub の鍵 ([[ssh.keys]]) を見せず、読まず、署名もせず、マスター自身のエージェントの鍵だけを渡しました"
				: "DevHub の鍵 ([[ssh.keys]]) を見せず、読まず、署名もせず、[ssh] agent のエージェントにもつながず、DevHub を起動したときの SSH_AUTH_SOCK のエージェントの鍵だけを渡しました";
		return `DevHub 自身の ssh が ${host} へつなぐためのソケットに、${host} への DevHub の ssh だと確かめられない接続が来た (${why}) ため、${withheld}。このソケットは DevHub が自分の ssh のために使うもので、エージェントやほかのプログラムのためのものではありません。エージェントは、DevHub が設定した自分の SSH_AUTH_SOCK のまま ssh してください (DevHub の鍵には「コマンドと SSH にシークレットを渡す」の許可と、使うたびのマスターの承認が要ります)。DevHub の SSH ワークスペースの接続でこうなったなら、マスターに、${host} のホスト鍵 (ProxyJump の踏み台なら、その鍵) が ssh の読む known_hosts に載っているか確かめてもらうよう頼んでください (ホスト鍵が証明書のホストには、まだ DevHub の鍵を使えません)。再試行しても結果は変わりません。`;
	}

	/** The host a signature is for, as far as the binding says. */
	#hostWords(binding: Binding | undefined, hosts: readonly string[]): string {
		if (binding === undefined)
			return "分からない (ssh が接続先を知らせていない: OpenSSH 8.9 より前の ssh か、ssh 以外のプログラム)";
		if (hosts.length > 0) return hosts.join(" / ");
		const names = plainNamesOfHostKey(
			binding.hostKey,
			this.#ports.knownHostsFiles?.(),
		);
		return names.length > 0
			? names.join(" / ")
			: `ホスト鍵 ${fingerprint(binding.hostKey)} のホスト`;
	}

	#log(
		owner: AgentOwner | "terminal",
		use: Logged,
		item: string,
		host: string,
		outcome: "ok" | "refused" | "failed",
		detail: string,
	): void {
		this.#ports.credentials.record({
			agentId:
				owner === "terminal"
					? "(エージェントでない端末)"
					: owner.kind === "devhub"
						? "(DevHub の SSH ワークスペース)"
						: owner.agentId,
			road: "ssh",
			action: LOGGED_ACTION[use],
			...(host === "" ? {} : { url: host }),
			target: item,
			outcome,
			detail,
		});
	}
}
