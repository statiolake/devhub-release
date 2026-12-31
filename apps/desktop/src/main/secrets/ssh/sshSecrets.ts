/**
 * What DevHub answers when an ssh asks its askpass, and what its agent
 * (`sshAgent.ts`) may sign (`docs/secrets.md`, "SSH";
 * `docs/decisions/secrets.md`, records 14 and 15): one place decides, for both,
 * who is asking and how it is approved.
 *
 * A password goes to the program that asked, which nothing proves is ssh: so
 * the approval of one is never remembered. A key and its passphrase never leave
 * DevHub.
 */

import { PASSPHRASE_KEPT, SIGNED_BY_DEVHUB } from "../../../model/sshWords.js";
import { DEVELOPER_SETTINGS } from "../sources/op.js";
import { SSH_PASSPHRASE } from "../../../model/secretUse.js";
import type { AgentId, WorkspaceId } from "../../../model/ids.js";
import type { SecretOutcome } from "../../browser/audit.js";
import { sha256Hex } from "../../../model/sha256.js";
import { CONNECT_LABEL } from "../../../model/noticeWords.js";
import { GENERATED } from "../../../model/shellQuote.js";
import { cutTo, firstSaid, onOneLine, listed } from "../../../model/cutText.js";
import { devhubLine } from "../../cli/devhubLine.js";
import { sshOrigin } from "../../../model/sshLogin.js";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import type { Socket } from "node:net";
import { join } from "node:path";

import { failureText } from "../../../model/failure.js";
import {
	SSH_GRANT_OFF_COMMENT,
	sshRefusal,
	type AgentGrant,
	grantLabel,
} from "../../../model/grants.js";
import {
	parseSecretRef,
	SECRETS_PAGE,
	type SecretRef,
	vaultOf,
	ONE_PASSWORD_AGENT,
} from "../../../model/secretRef.js";
import type { SshKeyEntry } from "../../../model/configTables/ssh.js";
import {
	hostKeyChangedSteps,
	NOT_WAITED_FOR,
	CONNECTS_AGAIN,
	hostKeyChanged,
} from "../../runtime/sshFailures.js";
import { privateDirectory } from "../../runtime/privateDirectory.js";
import type { HostKeys } from "../../runtime/sshHostConfig.js";
import {
	SSH_PURPOSE,
	CredentialRefused,
	howToRegisterLogin,
	candidateWords,
	type UsedVia,
	type CredentialAsking,
	type Credentials,
	type AskingAgent,
	approvedBy,
	chose,
	LOGINS_GO_TO,
	ONCE_LOGGED_IN,
} from "../credentials.js";
import { type HandOutPorts, handOut } from "../handOut.js";
import { keptLoginNamespace } from "../logins.js";
import type { SecretValue } from "../secretValue.js";
import {
	PROMPT_PATH_LIMIT,
	promptPathIs,
	readAskpassPrompt,
	type AskpassPrompt,
} from "./askpassPrompt.js";
import { ASKPASS_FORCED, type AgentSshVariable } from "./agentVariables.js";
import type { SignedFor } from "./binding.js";
import {
	openKeyFile,
	type PassphraseBook,
	type RememberedPassphrase,
} from "./passphrases.js";
import type { PeerAnswer, PeerRoots } from "./sshPeer.js";
import {
	type Admission,
	type AgentKey,
	type AgentOwner,
	type AgentPolicy,
	SshAgent,
	THEIR_AGENT,
	UNBOUND_HOST,
	type SignatureAsk,
	FORWARDED_AGENT,
} from "./sshAgent.js";
import {
	fingerprint,
	parsePrivateKey,
	SshKeyRefused,
	type HeldKey,
} from "./sshKeys.js";
import { RETRY_CHANGES_NOTHING, type Refusal } from "../../../model/refusal.js";
import {
	chooseSocketDirectory,
	type SocketPlace,
} from "../../runtime/socketDirectory.js";
import type { SshConnectionSecrets, SshOpening } from "../../runtime/ssh.js";
import { OwnOpenings } from "./ownOpenings.js";
import {
	OwnHosts,
	ownSocketFor,
	KEYS_WITHHELD,
	NOT_YOUR_SOCKET,
	SSH_ON_YOUR_OWN,
	SIGNED_WHEN_APPROVED,
} from "./ownHosts.js";
import { expandHome } from "../../../model/homePath.js";
import { SETTINGS_SECTION_NAMES } from "../../../model/settingsSections.js";
import { ASKED_FOR } from "../../questions/questions.js";
import { isAbsolutePath } from "../../../model/pathNames.js";
import { unseenAs } from "../../../model/unseenCharacters.js";

const NOT_SIGNED = "署名していません";

const OWN_KEYS = "DevHub の鍵";

/** The row's name in `secrets approve`'s list. */
const TYPED_ROW = "typed";

const NOT_REMEMBERED = "覚えていない";

const DO_NOT_HAND_OVER = {
	label: "渡さない",
	english: "Don't Hand Over",
};

export type AskpassCaller =
	| Extract<AgentOwner, { kind: "devhub" }>
	| ({ readonly kind: "agent" } & AskingAgent)
	| {
			readonly kind: "terminal";
			readonly name: string;
			/** Undefined: no Workspace of DevHub's. */
			readonly workspaceId: WorkspaceId | undefined;
	  };

export interface SshSecretsPorts extends HandOutPorts {
	/**
	 * The processes a peer must be one of, or descend from (`socketRoots.ts`).
	 */
	root(owner: AgentOwner): Promise<PeerRoots>;
	/** `readPeer` (`sshPeer.ts`). */
	peer(socket: Socket, root: () => Promise<PeerRoots>): Promise<PeerAnswer>;
	keys(): readonly SshKeyEntry[];
	readonly sources: Credentials["sources"];
	/** Undefined: no such Agent now. */
	agent(agentId: AgentId): AskingAgent | undefined;
	/** `SSH_AUTH_SOCK` as DevHub started; undefined: none. */
	upstream(): string | undefined;
	/** A variable of the environment DevHub started with (an `IdentityAgent $NAME`). */
	launchVariable?(name: string): string | undefined;
	/** Where the sockets and the askpass program go. */
	readonly directory: string;
	/** Why no socket can be made there; undefined: one can. */
	readonly noSockets: Refusal | undefined;
	/** An Agent was given no socket: the person is told. */
	withheld(why: Refusal): void;
	/**
	 * This machine's `devhub` command, and the control socket it reaches DevHub
	 * by.
	 */
	readonly devhub: string;
	readonly controlSocket: string;
	readonly home: string;
	/** Where a host names none; absent: ssh's default ones. */
	knownHostsFiles?(): readonly string[];
	/**
	 * Remembers a typed password as a login, whose reference it answers. Absent:
	 * remembering is not offered.
	 */
	keepLogin?(
		namespace: string,
		origin: string,
		user: string,
		password: SecretValue,
	): Promise<string>;
	/**
	 * `keep` tells the rest of DevHub too. Absent: remembering is not offered.
	 */
	readonly passphrases?: Pick<PassphraseBook, "look" | "keep">;
}

type AgentEntry = SshKeyEntry &
	Pick<AgentKey, "ref"> & {
		/** The fingerprint of the key a remembered passphrase is for. */
		readonly remembered?: string;
	};

const HANDED_AS_IS = "尋ねたプログラムにそのまま渡ります";
const mayRead = (agentName: string): string =>
	`DevHub は確かめられません: ${agentName} のプロセスが読めるものとして`;

const UNNAMED_HOST = "接続先";

export function hostKeyChangedWords(host: string): string {
	const name = host === "" ? UNNAMED_HOST : quoted(host);
	return `${hostKeyChanged(name)}DevHub はこれをボタンでは受け入れません。マスターに次のことを頼んでください: ${hostKeyChangedSteps("<ホスト>")}${RETRY_CHANGES_NOTHING}。`;
}

/**
 * With no room for a socket anywhere, the askpass program goes to the last
 * place tried all the same: a program's path may be of any length.
 */
export function chooseAgentDirectory(
	userDataDirectory: string,
	home: string,
	platform: NodeJS.Platform = process.platform,
): SocketPlace {
	return chooseSocketDirectory({
		userDataDirectory,
		home,
		folder: "ssh-agent",
		// The longest here: `ownSocketName` is shorter.
		longest: agentSocketNamed("0".repeat(AGENT_NAME_LENGTH)),
		platform,
		use: { message: "ssh agent", shown: "ssh の鍵をエージェントに使わせる" },
	});
}

/** A UUID's. */
const AGENT_NAME_LENGTH = 36;
const agentSocketNamed = (name: string): string => `a-${name}.sock`;

/** The same in every run, which `resume` needs. */
function agentSocketName(agentId: AgentId): string {
	return agentSocketNamed(
		/^[0-9A-Za-z-]+$/u.test(agentId) && agentId.length <= AGENT_NAME_LENGTH
			? agentId
			: sha256Hex(agentId, AGENT_NAME_LENGTH),
	);
}

const ASKPASS = "askpass";
/** One per host, so that a binding is checked against that host. */
function ownSocketName(host: string): string {
	return `d-${sha256Hex(host, 16)}.sock`;
}

export function agentUnreachable(path: string, why: string): string {
	return `~/.ssh/config の IdentityAgent の ${path} につながりませんでした (${why})。そのエージェントの鍵なしで続けます。1Password の SSH エージェントなら、1Password を開き、${DEVELOPER_SETTINGS}で SSH エージェントを使うようにしてください。ほかのエージェントなら、動いているか、パスが合っているかを確かめてください。~/.ssh/config を直すか、エージェントが動きだせば、次に開く接続から使います。`;
}

/**
 * Words that are not DevHub's (an agent's comment for a key, a server's
 * prompt), as DevHub shows them.
 */
export function quoted(text: string, limit = 120): string {
	const plain = unseenAs(onOneLine(text), () => "").trim();
	return `「${cutTo(plain, limit).replaceAll("「", "『").replaceAll("」", "』")}」`;
}

const UNTOLD_HOST: Readonly<
	Record<Extract<SignedFor, { kind: "unknown" }>["why"], string>
> = {
	unbound: UNBOUND_HOST,
	forwarded: `分からない: ${FORWARDED_AGENT}`,
	"not-its-login":
		"分からない (署名を求められたものが、この接続のログインではない)",
};

type Logged =
	| "password"
	| "signature"
	| "passphrase"
	| "prompt"
	| "listing"
	| "connection";

const LOGGED_ACTION: Readonly<Record<Logged, string>> = {
	password: "ssh-password",
	passphrase: "ssh-passphrase",
	signature: "ssh-signature",
	prompt: "ssh-askpass",
	listing: "ssh-identities",
	connection: "ssh-agent-connection",
};

const NOTHING_TO_SSH = "ssh に何も渡していません";

export class SshSecrets {
	readonly #ports: SshSecretsPorts;
	readonly agent: SshAgent;
	/** By `AgentKey.ref`, once seen: not secret. */
	#blobs = new Map<string, Buffer>();
	readonly #ownHosts: OwnHosts;
	#written = false;
	/**
	 * Keys opened with a typed passphrase that was not remembered, by path: held
	 * until DevHub quits, never written anywhere.
	 */
	readonly #opened = new Map<string, HeldKey>();
	readonly #openings = new OwnOpenings();

	constructor(ports: SshSecretsPorts) {
		this.#ports = ports;
		this.#ownHosts = new OwnHosts(ports, (host, written) => {
			this.#log(
				{ kind: "devhub", host },
				"listing",
				THEIR_AGENT,
				host,
				"refused",
				`~/.ssh/config の ${host} の IdentityAgent (${written}) は DevHub 自身のエージェントのソケットなので、使いませんでした (DevHub が自分に頼むことになる)。マスター自身の ssh-agent のソケット (1Password なら ${ONE_PASSWORD_AGENT}) を書いてください。`,
			);
		});
		this.agent = new SshAgent(
			this.#policy(),
			(owner, key, why) => {
				this.#log(owner, "signature", key.ref, "", "refused", why);
			},
			(owner, why) => {
				this.#log(owner, "listing", OWN_KEYS, "", "refused", why);
			},
		);
	}

	#write(): void {
		if (this.#written) return;
		const directory = this.#ports.directory;
		privateDirectory(directory);
		const { devhub, controlSocket } = this.#ports;
		const path = join(directory, ASKPASS);
		const text = [
			"#!/bin/sh",
			`${GENERATED} ssh's SSH_ASKPASS: DevHub answers`,
			"# a password prompt on stdout, or refuses on stderr (a key's passphrase",
			"# never: DevHub's agent holds the key)",
			'# (docs/secrets.md, "SSH").',
			devhubLine({ controlSocket }, devhub, '--tell secrets askpass -- "$1"'),
			"",
		].join("\n");
		writeFileSync(path, text, { mode: 0o700 });
		chmodSync(path, 0o700);
		this.#written = true;
	}

	#socket(owner: AgentOwner): string {
		if (this.#ports.noSockets !== undefined) throw this.#ports.noSockets;
		const path =
			owner.kind === "devhub"
				? join(this.#ports.directory, ownSocketName(owner.host))
				: join(this.#ports.directory, agentSocketName(owner.agentId));
		this.#write();
		this.agent.listen(path, owner);
		return path;
	}

	/**
	 * With no socket `SSH_AUTH_SOCK` is empty, which to ssh is no agent: left
	 * out, the person's own agent would be there without DevHub in between.
	 */
	agentEnvironment(
		agentId: AgentId,
	): Readonly<Record<AgentSshVariable, string>> {
		return {
			SSH_AUTH_SOCK: this.#agentSocket(agentId) ?? "",
			SSH_ASKPASS: join(this.#ports.directory, ASKPASS),
			SSH_ASKPASS_REQUIRE: ASKPASS_FORCED,
		};
	}

	/**
	 * The askpass always: a prompt of DevHub's own ssh never comes to a terminal.
	 */
	connection(
		host: string,
		names: readonly string[],
		hostKeys: HostKeys = { names, files: [] },
		identityAgent?: string,
	): SshConnectionSecrets {
		// The host's `IdentityAgent` is passed through to only from DevHub's
		// socket.
		const keyed =
			this.#agentKeys().length > 0 || this.#ownHosts.names(identityAgent);
		this.#ownHosts.asked(host, { ...hostKeys, identityAgent });
		const socket = keyed ? this.#socket({ kind: "devhub", host }) : undefined;
		return {
			askpass: true,
			...(socket === undefined ? {} : { identityAgent: socket }),
			environment: {
				...(socket === undefined ? {} : { SSH_AUTH_SOCK: socket }),
				SSH_ASKPASS: (this.#write(), join(this.#ports.directory, ASKPASS)),
				SSH_ASKPASS_REQUIRE: ASKPASS_FORCED,
			},
		};
	}

	opening(host: string, asks: () => boolean): SshOpening {
		return this.#openings.opening(host, asks);
	}

	askAgain(host: string): void {
		this.#openings.askAgain(host);
	}

	/**
	 * DevHub started again: the Agents on this machine that ran on through the
	 * quit, in tmux, have the paths of the last run in their environment.
	 */
	resume(agentIds: readonly AgentId[]): void {
		for (const agentId of agentIds) this.#agentSocket(agentId);
	}

	/** Undefined where none can be; the askpass still answers. */
	#agentSocket(agentId: AgentId): string | undefined {
		const owner: AgentOwner = { kind: "agent", agentId };
		const why = this.#ports.noSockets;
		if (why === undefined) return this.#socket(owner);
		this.#write();
		this.#log(owner, "listing", OWN_KEYS, "", "refused", why.shown);
		this.#ports.withheld(why);
		return undefined;
	}

	/** Settings or the store changed. */
	forget(): void {
		this.#blobs = new Map();
	}

	close(): void {
		this.agent.closeAll();
	}

	/**
	 * The answer for the program that asked, or a `CredentialRefused`, complete
	 * on its own.
	 *
	 * The prompt's text is not trusted: what is shown of it is `quoted`, beside
	 * who asks.
	 */
	async askpass(
		prompt: string,
		caller: AskpassCaller,
		gone?: AbortSignal,
	): Promise<string> {
		const owner = this.#ownerOf(caller);
		const read = readAskpassPrompt(prompt);
		const firstLine = firstSaid(prompt);
		const refuse: (
			use: Logged,
			item: string,
			host: string,
			message: string,
		) => never = (use, item, host, message) => {
			this.#log(owner, use, item, host, "refused", message);
			throw new CredentialRefused(message);
		};
		if (read.kind === "git-https")
			refuse(
				"prompt",
				firstLine,
				"",
				`git が HTTPS のリモート ${quoted(read.url)} の${read.what === "username" ? "ユーザー名" : "パスワード"}を求めましたが、これは ssh の問いではないので答えませんでした (DevHub の SSH_ASKPASS が答えるのは ssh の問いだけです)。HTTPS のリモートには git の認証情報ヘルパー (credential.helper。GitHub なら gh auth setup-git) を使うか、リモートを SSH の URL に変えてください (git remote set-url origin git@<ホスト>:<所有者>/<リポジトリ>.git)。${RETRY_CHANGES_NOTHING}。`,
			);
		// Without the grant an Agent's ssh is answered nothing, whatever it asks.
		const none = this.#noGrant(
			owner,
			read.kind === "password"
				? `${sshOrigin(read.host)} のユーザー ${read.user} のパスワードの問い`
				: read.kind === "passphrase"
					? `鍵 ${read.path} のパスフレーズの問い`
					: read.kind === "new-host" || read.kind === "host-key"
						? `${read.host === "" ? UNNAMED_HOST : read.host} のホスト鍵の確認`
						: read.kind === "interactive"
							? `${read.host} のサーバーの問い`
							: "ssh の問い",
		);
		if (none !== undefined)
			refuse(
				read.kind === "password"
					? "password"
					: read.kind === "passphrase"
						? "passphrase"
						: "prompt",
				read.kind === "password"
					? `${read.user}@${read.host}`
					: read.kind === "passphrase"
						? read.path
						: firstLine,
				"host" in read ? read.host : "",
				none,
			);
		switch (read.kind) {
			case "host-key":
				return refuse(
					"prompt",
					firstLine,
					read.host,
					read.changed
						? hostKeyChangedWords(read.host)
						: `ssh が ${read.host === "" ? UNNAMED_HOST : quoted(read.host)} のホスト鍵について尋ねましたが、初めてのホストの鍵を受け入れるかという OpenSSH の決まった問い (ホスト名、鍵の種類、指紋のそろったもの) ではなかったので答えませんでした。マスターに、自分のターミナルで一度このホストに ssh して、問いを読んで答えてもらうよう頼んでください。${RETRY_CHANGES_NOTHING}。`,
				);
			case "unknown":
				return refuse(
					"prompt",
					firstLine,
					"",
					`ssh が ${quoted(firstLine)} と尋ねましたが、DevHub が扱うのは OpenSSH のパスワードの問い、サーバーの問い ((<user>@<host>) で始まるもの)、鍵のパスフレーズの問い、初めてのホストの鍵の問いだけなので答えませんでした。ほかの問い (PIN、確認) には、マスターが自分のターミナルで答える必要があります。`,
				);
			case "new-host":
				return this.#newHost(read, firstLine, caller, gone);
			case "interactive":
				return this.#interactive(read, caller, gone);
			case "passphrase":
				return this.#passphrase(read.path, caller, gone);
			case "password":
				return this.#password(read.user, read.host, caller, gone);
		}
	}

	/** Undefined: nobody may be asked now (`OwnOpenings.mayAsk`). */
	#asker(
		caller: AskpassCaller,
	):
		| Pick<CredentialAsking, "agentId" | "agentName" | "workspaceId">
		| undefined {
		if (caller.kind === "agent")
			return {
				agentId: caller.agentId,
				agentName: caller.agentName,
				workspaceId: caller.workspaceId,
			};
		if (caller.kind === "terminal")
			return {
				agentId: undefined,
				agentName: caller.name,
				workspaceId: caller.workspaceId,
			};
		const { host } = caller;
		if (!this.#openings.mayAsk(host)) return undefined;
		return {
			agentId: undefined,
			agentName: `DevHub の ${host} への接続`,
			workspaceId: undefined,
		};
	}

	#notAsking(caller: AskpassCaller): string {
		const host = hostOf(caller);
		return this.#openings.refused(host)
			? `${host} への接続の問いをマスターが断ったので、マスターがそのホストのワークスペースの「${CONNECT_LABEL}」を押すまで尋ねません。`
			: `${NOT_WAITED_FOR} (DevHub が裏で開く接続か、もう開いた接続の上のコマンド) ので、マスターには尋ねませんでした。マスターが${CONNECTS_AGAIN}と、そのときに尋ねます。`;
	}

	async #ask(
		caller: AskpassCaller,
		use: Logged,
		item: string,
		host: string,
		asking: CredentialAsking,
	): Promise<
		Awaited<ReturnType<Credentials["ask"]>> & {
			/** `HandingOut.give`'s. */
			readonly still: () => void;
		}
	> {
		const owner = this.#ownerOf(caller);
		const own = caller.kind === "devhub" ? caller.host : undefined;
		const asked = () => this.#ports.credentials.ask(asking);
		return handOut({
			noGrant: () => this.#noGrant(owner, `${item} についての頼み`),
			approve: async () => {
				if (own === undefined) return asked();
				try {
					return await this.#openings.stands(own, asked);
				} catch (failure: unknown) {
					if (failure instanceof CredentialRefused && failure.declined)
						this.#openings.refuse(own);
					throw failure;
				}
			},
			give: (answer, still) => Promise.resolve({ ...answer, still }),
			refused: (failure) => {
				this.#log(owner, use, item, host, "refused", failureText(failure));
			},
		});
	}

	#handedTo(caller: AskpassCaller): string {
		return caller.kind === "devhub"
			? "入力した値は DevHub の ssh に渡り、ssh がこのホストに送ります。"
			: caller.kind === "agent"
				? `入力した値は、${HANDED_AS_IS}。それが ssh なら ssh がホストに送りますが、ssh かどうかを ${mayRead(caller.agentName)}入力してください。`
				: `入力した値は、${HANDED_AS_IS} (ssh のはずですが、DevHub は確かめられません)。`;
	}

	async #newHost(
		read: Extract<AskpassPrompt, { kind: "new-host" }>,
		firstLine: string,
		caller: AskpassCaller,
		gone: AbortSignal | undefined,
	): Promise<string> {
		const owner = this.#ownerOf(caller);
		const item = `ホスト鍵 ${read.keyType} ${read.fingerprint}`;
		const asker = this.#asker(caller);
		if (asker === undefined) {
			const message = `ssh が ${quoted(read.host)} の鍵 (${read.keyType}、指紋 ${read.fingerprint}) を初めて見たので受け入れるか尋ねましたが、${this.#notAsking(caller)}`;
			this.#log(owner, "prompt", firstLine, read.host, "refused", message);
			throw new CredentialRefused(message);
		}
		await this.#ask(caller, "prompt", item, read.host, {
			...asker,
			about: ASKED_FOR.ssh,
			title: "初めて接続するホストの鍵",
			what: `accept the host key of ${read.host} (${read.keyType} ${read.fingerprint})`,
			body: `${asker.agentName} の ssh が、初めて接続するホストの鍵を受け入れるか尋ねています。\nホスト: ${quoted(read.host)} (アドレス ${quoted(read.address)})\n鍵の種類: ${read.keyType}\n指紋: ${read.fingerprint}\nこの指紋が、ホストの管理者から聞いたもの、またはそのホストの上で ssh-keygen -lf /etc/ssh/ssh_host_${read.keyType.toLowerCase()}_key.pub が出すものと同じなら受け入れてください。確かめられないまま受け入れると、別のマシンが成りすましていても気づけません。受け入れると ssh がこの鍵を known_hosts に書き、次からは尋ねません。`,
			rows: [
				{
					label: "この指紋の鍵を受け入れる",
					english: "Accept This Host Key",
				},
			],
			deny: { label: "受け入れない", english: "Don't Accept" },
			choices: [read.fingerprint],
			place: read.host,
			touchReason: () => `${read.host} のホスト鍵を受け入れます`,
			denied: `マスターが ${read.host} のホスト鍵 (指紋 ${read.fingerprint}) を受け入れなかったため、接続していません。`,
			nothing: "ホスト鍵を受け入れていません",
			purpose: SSH_PURPOSE,
			plain: true,
			...(gone === undefined ? {} : { gone }),
		});
		this.#log(
			owner,
			"prompt",
			item,
			read.host,
			"ok",
			"マスターが指紋を見て受け入れた",
		);
		return "yes";
	}

	async #interactive(
		read: Extract<AskpassPrompt, { kind: "interactive" }>,
		caller: AskpassCaller,
		gone: AbortSignal | undefined,
	): Promise<string> {
		const owner = this.#ownerOf(caller);
		const item = `${read.user}@${read.host} のサーバーの問い ${quoted(read.text, 60)}`;
		const asker = this.#asker(caller);
		if (asker === undefined) {
			const message = `${read.host} のサーバーが ssh に ${quoted(read.text)} と尋ねましたが、${this.#notAsking(caller)}`;
			this.#log(owner, "prompt", item, read.host, "refused", message);
			throw new CredentialRefused(message);
		}
		const { typed } = await this.#ask(caller, "prompt", item, read.host, {
			...asker,
			about: ASKED_FOR.ssh,
			title: "SSH のサーバーからの問い",
			what: `answer a question of the server ${read.host} for ${read.user}`,
			body: `${asker.agentName} の ssh に、接続先のサーバーが問いを出しています。\nホスト: ${quoted(read.host)} (ユーザー ${quoted(read.user)})\nサーバーの問い: ${quoted(read.text)}\nこの問いの文はサーバーが書いたもので、DevHub の言葉ではありません。何を求める文であっても、このホストに渡してよいものだけを入力してください (確認コードなど)。${this.#handedTo(caller)}DevHub は覚えません。`,
			rows: [
				{ label: "入力した答えを渡す", english: "Hand Over What I Typed" },
			],
			deny: { label: "答えない", english: "Don't Answer" },
			choices: [TYPED_ROW],
			place: read.host,
			touchReason: () => `${read.host} のサーバーの問いに答えます`,
			denied: `マスターが ${read.host} のサーバーの問いに答えなかったため、${NOTHING_TO_SSH}。`,
			nothing: NOTHING_TO_SSH,
			purpose: SSH_PURPOSE,
			input: { row: 0, label: "答え" },
			...(gone === undefined ? {} : { gone }),
		});
		this.#log(owner, "prompt", item, read.host, "ok", "マスターが入力した");
		return typed!.value.reveal("ssh");
	}

	/**
	 * ssh asks for a key the agent holds already when it went past the agent:
	 * that is said. A typed passphrase opens the key inside DevHub and goes to no
	 * program, so the prompt is refused all the same.
	 */
	async #passphrase(
		path: string,
		caller: AskpassCaller,
		gone: AbortSignal | undefined,
	): Promise<never> {
		const owner = this.#ownerOf(caller);
		const host = hostOf(caller);
		const refuse = (message: string): never => {
			this.#log(owner, "passphrase", path, host, "refused", message);
			throw new CredentialRefused(message);
		};
		const head = `ssh が鍵 ${quoted(path)} のパスフレーズを求めましたが、答えませんでした: ${PASSPHRASE_KEPT} (askpass の答えは尋ねてきたプログラムにそのまま渡り、それが ssh だと確かめる方法がないため)。`;
		const configured = this.#ports.keys().some((one) => {
			const file = decryptedFile(one);
			return (
				file !== undefined &&
				promptPathIs(path, expandHome(file, this.#ports.home))
			);
		});
		const remembered = this.#remembered().find((one) =>
			promptPathIs(path, one.file),
		);
		const stale =
			remembered !== undefined && !(await this.#stillOpens(remembered));
		if (
			configured ||
			this.#opened.has(path) ||
			(remembered !== undefined && !stale)
		)
			return refuse(
				`${head}この鍵は DevHub の SSH エージェントが持っていて、SSH_AUTH_SOCK が DevHub のエージェントを指していれば使われます (${SIGNED_BY_DEVHUB})。ssh がそれを使わなかったのは、SSH_AUTH_SOCK を変えた、~/.ssh/config の IdentityAgent が別のエージェントを指している、IdentitiesOnly で鍵のファイルだけを使おうとした (公開鍵 .pub がなく、ファイルから公開鍵を読めない形の鍵) などのためです。SSH_AUTH_SOCK を DevHub が設定したままにして実行し直してください。ただし、DevHub のエージェントがこの鍵を開けなかったとき (passphrase の参照が違う、鍵の形式や暗号を読めない、ファイルを読めない、1Password が使えない) や、署名がマスターに承認されなかったり断られたりしたときも、ssh は鍵のファイルに戻ってパスフレーズを聞きます。そのときは再試行しても変わらないので、繰り返さず、マスターに devhub --tell secrets log (road ssh) で理由を見てもらうよう頼んでください。SSH_AUTH_SOCK も理由でなければ、マスターに ~/.ssh/config を確かめてもらうよう頼んでください。`,
			);
		const unread = this.#ports.passphrases?.look().unread;
		const unusable = `覚えているパスフレーズは、今は使えません: ${unread ?? ""}`;
		// What can remember one: nothing, while the record of them cannot be read.
		const passphrases =
			unread === undefined ? this.#ports.passphrases : undefined;
		const settings =
			unread === undefined
				? `マスターに、${SECRETS_PAGE}でこの鍵のファイルのパスフレーズを登録してもらうよう頼んでください (パスフレーズはマスターがその画面で入力します)。そのあとの動き: ${SIGNED_BY_DEVHUB}。`
				: `${unusable} マスターに、この理由をそのまま伝えて頼んでください。`;
		// ssh cuts a long path, and a path that is not whole
		// names no file DevHub can open.
		if (!isAbsolutePath(path) || path.length >= PROMPT_PATH_LIMIT)
			return refuse(
				`${head}鍵のパスが途中で切れているか絶対パスでないため、DevHub がこの鍵を開くこともできません。${settings}${RETRY_CHANGES_NOTHING}。`,
			);
		const asker = this.#asker(caller);
		if (asker === undefined)
			return refuse(`${head}${this.#notAsking(caller)}${settings}`);
		const { typed } = await this.#ask(caller, "passphrase", path, host, {
			...asker,
			about: ASKED_FOR.ssh,
			title: SSH_PASSPHRASE,
			what: `open the key ${path} with its passphrase, inside DevHub`,
			body: `${asker.agentName} の ssh が、鍵のパスフレーズを求めています。\n鍵のファイル: ${quoted(path)}\n${stale ? "覚えているパスフレーズでは、この鍵を開けませんでした。\n" : ""}${unread === undefined ? "" : `${unusable}\n`}入力したパスフレーズは、DevHub がこの鍵を開くのに使います。パスフレーズも鍵も、尋ねたプログラムやエージェントには渡しません。DevHub を終えるまで、パスフレーズはもう尋ねません。${caller.kind === "devhub" ? "" : "エージェントがこの鍵で署名するときは、そのたびにあなたに尋ねます。"}`,
			rows: [
				{
					label: "鍵を開く",
					english: "Open the Key With This Passphrase",
				},
			],
			deny: { label: "開かない", english: "Don't Open" },
			choices: [TYPED_ROW],
			place: path,
			touchReason: () => `鍵 ${path} を開きます`,
			denied: `マスターが鍵 ${path} のパスフレーズを入力しなかったため、鍵を開いていません。`,
			nothing: "鍵を開いていません",
			purpose: SSH_PURPOSE,
			input: {
				row: 0,
				label: "パスフレーズ",
				...(passphrases === undefined
					? {}
					: {
							remember: `DevHub を終えたあとも覚えさせる（設定の「${SETTINGS_SECTION_NAMES.Secrets}」で消せる）`,
						}),
			},
			...(gone === undefined ? {} : { gone }),
		});
		let held: HeldKey;
		try {
			held = openKeyFile(path, typed!.value);
		} catch (failure: unknown) {
			return refuse(
				`マスターが入力したパスフレーズでは鍵 ${quoted(path)} を開けませんでした (${failureText(failure)})。パスフレーズが違うか、DevHub が読めない形の鍵です。鍵は開いていません。同じ ssh のコマンドをもう一度実行すると、もう一度マスターに尋ねます。`,
			);
		}
		let kept = NOT_REMEMBERED;
		let remembers = false;
		if (typed!.remember && passphrases !== undefined)
			try {
				await passphrases.keep(path, held, typed!.value);
				kept = "パスフレーズを覚えた";
				remembers = true;
			} catch (failure: unknown) {
				kept = `パスフレーズを覚えられなかった (${failureText(failure)})`;
				this.#log(owner, "passphrase", path, host, "failed", kept);
			}
		if (remembers) this.#opened.delete(path);
		else this.#opened.set(path, held);
		this.#blobs.set(path, held.blob);
		if (caller.kind === "devhub") this.#openings.runAgain(caller.host);
		this.#log(
			owner,
			"passphrase",
			path,
			host,
			"ok",
			`マスターが入力したパスフレーズで鍵を開き、DevHub の SSH エージェントが持った (${fingerprint(held.blob)}、${kept})`,
		);
		throw new CredentialRefused(
			`マスターが入力したパスフレーズで鍵 ${quoted(path)} を開き、DevHub の SSH エージェントが持ちました${remembers ? "" : " (DevHub を終えるまで)"}。${PASSPHRASE_KEPT}ので、いまの ssh はこの鍵を使えずに終わります。同じ ssh のコマンドをもう一度実行してください: 今度は、${SIGNED_BY_DEVHUB}。`,
		);
	}

	#ownerOf(caller: AskpassCaller): AgentOwner | { readonly kind: "terminal" } {
		if (caller.kind === "devhub") return caller;
		if (caller.kind === "agent")
			return { kind: "agent", agentId: caller.agentId };
		return { kind: "terminal" };
	}

	#granted(agentId: AgentId): boolean {
		return this.#ports.grants(agentId).includes("ssh");
	}

	/** One that has gone, by its id. */
	#called(id: AgentId): string {
		return this.#ports.agent(id)?.agentName ?? id;
	}

	#lacksGrant(
		owner: AgentOwner,
	): owner is Extract<AgentOwner, { kind: "agent" }> {
		return owner.kind === "agent" && !this.#granted(owner.agentId);
	}

	/** Undefined: `owner` has it, or needs none. */
	#noGrant(
		owner: AgentOwner | { readonly kind: "terminal" },
		what: string,
	): string | undefined {
		if (owner.kind === "terminal" || !this.#lacksGrant(owner)) return undefined;
		return sshRefusal(this.#called(owner.agentId), what, (grant: AgentGrant) =>
			this.#ports.toggle(grant),
		);
	}

	/**
	 * DevHub's own ssh is answered with the one login that matches, which the
	 * person configured; of several, never the first by itself.
	 */
	async #password(
		user: string,
		host: string,
		caller: AskpassCaller,
		gone: AbortSignal | undefined,
	): Promise<string> {
		const owner = this.#ownerOf(caller);
		const credentials = this.#ports.credentials;
		const item = `${user}@${host}`;
		const origin = sshOrigin(host);
		const list = await credentials.logins(origin);
		const matched = list.candidates.filter((one) => one.user === user);
		if (caller.kind === "devhub" && matched.length === 1)
			return (
				await this.#resolve(owner, item, host, "devhub", matched[0]!.password)
			).reveal("ssh");
		const asker = this.#asker(caller);
		if (asker === undefined) {
			const sources = listed(list.sources);
			const unread =
				list.unread.length === 0
					? ""
					: ` 読めなかった出どころがあります: ${list.unread.join(" / ")}。`;
			const message =
				matched.length === 0
					? `ssh が \`${item}\` のパスワードを求めましたが、[credentials] sources (${sources}) に \`${origin}\` のユーザー \`${user}\` のログイン情報がなく、${this.#notAsking(caller)}${unread}マスターに、このホストのログイン情報を ${LOGINS_GO_TO} に登録しておいてもらうこともできます (${howToRegisterLogin(origin, user)})。`
					: `ssh が \`${item}\` のパスワードを求めましたが、合うログイン情報が ${String(matched.length)} 件あり (${matched.map(candidateWords).join(" / ")})、どれを使うかはマスターが選ぶものです。${this.#notAsking(caller)}`;
			this.#log(owner, "password", item, host, "refused", message);
			throw new CredentialRefused(message);
		}
		// Remembering is offered only where no login matches (`docs/secrets.md`).
		const namespace = matched.length === 0 ? this.#keepNamespace() : undefined;
		const { index, via, typed, still } = await this.#ask(
			caller,
			"password",
			item,
			host,
			{
				...asker,
				about: ASKED_FOR.ssh,
				title: "SSH のパスワード",
				what: `answer ssh's password prompt for ${item}`,
				body: `${asker.agentName} ${caller.kind === "devhub" ? "の ssh が" : "が"}、パスワードを求めています (ssh の問いとして)。\nホスト: ${quoted(host)} (ユーザー ${quoted(user)})\n${
					matched.length === 0
						? `このホストとユーザーに合う、覚えているログイン情報は${list.unread.length === 0 ? "ありません。" : `、読めたものの中にはありません。読めなかったもの: ${list.unread.join(" / ")}\n`}`
						: `覚えているログイン情報が ${String(matched.length)} 件合います。どれかを選ぶか、入力してください。`
				}${
					caller.kind === "devhub"
						? "パスワードは DevHub の ssh に渡り、ssh がこのホストにログインします。"
						: `パスワードは、${HANDED_AS_IS}。それが ssh だと ${mayRead(asker.agentName)}答えてください。ssh なら、${ONCE_LOGGED_IN}`
				}`,
				rows: [
					...matched.map((one) => ({
						label: `覚えているパスワードを渡す: ${candidateWords(one)}`,
						english: "Hand Over the Remembered Password",
					})),
					{
						label: "入力したパスワードを渡す",
						english: "Hand Over the Password I Typed",
					},
				],
				deny: DO_NOT_HAND_OVER,
				choices: [...matched.map((one) => one.item), TYPED_ROW],
				place: host,
				touchReason: (chosen) =>
					`${asker.agentName} が尋ねたプログラムに ${candidateWords(matched[chosen]!)} のパスワードを渡します`,
				denied: `マスターが \`${item}\` のパスワードを渡さなかった ${chose(DO_NOT_HAND_OVER)} ため、ssh にパスワードを渡していません。`,
				nothing: "ssh にパスワードを渡していません",
				purpose: SSH_PURPOSE,
				input: {
					row: matched.length,
					label: "パスワード",
					...(namespace === undefined
						? {}
						: {
								remember: `入力したパスワードを DevHub に覚えさせる (${origin} のユーザー ${user} のログイン情報として)`,
							}),
				},
				...(gone === undefined ? {} : { gone }),
			},
		);
		if (typed === undefined)
			return (
				await this.#resolve(
					owner,
					item,
					host,
					via,
					matched[index]!.password,
					still,
				)
			).reveal("ssh");
		let kept = NOT_REMEMBERED;
		if (typed.remember && namespace !== undefined)
			try {
				const ref = await this.#ports.keepLogin!(
					namespace,
					origin,
					user,
					typed.value,
				);
				kept = `${ref} に覚えた`;
			} catch (failure: unknown) {
				// The password is still the person's answer; that it was not
				// kept is said where they look.
				kept = `覚えられなかった (${failureText(failure)})`;
				this.#log(owner, "password", item, host, "failed", kept);
			}
		this.#log(
			owner,
			"password",
			item,
			host,
			"ok",
			`マスターが入力した (${kept})`,
		);
		return typed.value.reveal("ssh");
	}

	/** Undefined: nowhere, and remembering is not offered. */
	#keepNamespace(): string | undefined {
		return this.#ports.keepLogin === undefined ||
			this.#ports.credentials.book.look().unread !== undefined
			? undefined
			: keptLoginNamespace(this.#ports.sources());
	}

	#ref(text: string): SecretRef {
		const parsed = parseSecretRef(text);
		if (parsed.kind === "refused") throw new CredentialRefused(parsed.refusal);
		return parsed.value;
	}

	#signature<Given>(
		request: SignatureAsk,
		/** `item`: as the person reads it. */
		key: { readonly item: string; readonly logged: string },
		host: string,
		give: (via: UsedVia, still: () => void) => Promise<Given>,
	): Promise<Given> {
		const { owner, signedFor } = request;
		const { item, logged } = key;
		return handOut({
			noGrant: () => this.#noGrant(owner, `${item}での署名`),
			approve: () => {
				if (owner.kind === "devhub") return Promise.resolve("devhub" as const);
				const agent = this.#ports.agent(owner.agentId);
				if (agent === undefined)
					throw new CredentialRefused(
						`この ssh のソケットのエージェント (${owner.agentId}) はもう DevHub にいないため、${item} を使いませんでした。`,
					);
				return this.#ports.credentials.approveSsh({
					...agent,
					item,
					host,
					...(signedFor.kind === "login" && request.proven
						? {
								remembers: {
									key: fingerprint(request.blob),
									hostKey: fingerprint(signedFor.hostKey),
								},
							}
						: {}),
				});
			},
			give,
			refused: (failure) => {
				this.#log(
					owner,
					"signature",
					logged,
					host,
					"refused",
					failureText(failure),
				);
			},
		});
	}

	async #resolve(
		owner: AgentOwner | { readonly kind: "terminal" },
		item: string,
		host: string,
		via: UsedVia,
		ref: SecretRef,
		/** `HandingOut.give`'s; DevHub's own ssh needs no grant. */
		still?: () => void,
	): Promise<SecretValue> {
		const log = this.#given(owner, "password", item, host, via);
		return log(async () => {
			const value = await this.#ports.credentials.resolveRef(
				ref,
				`ssh のパスワード (${item})`,
				"ssh に渡していません",
			);
			still?.();
			return value;
		});
	}

	#given(
		owner: AgentOwner | { readonly kind: "terminal" },
		kind: "password" | "signature",
		item: string,
		host: string,
		via: UsedVia,
	): <T>(give: () => Promise<T>) => Promise<T> {
		return async (give) => {
			try {
				const given = await give();
				this.#log(owner, kind, item, host, "ok", approvedBy(via));
				return given;
			} catch (failure: unknown) {
				this.#log(
					owner,
					kind,
					item,
					host,
					"failed",
					`${approvedBy(via)}、${failureText(failure)}`,
				);
				throw failure;
			}
		};
	}

	/**
	 * But for a file opened since with a typed passphrase that was not
	 * remembered.
	 */
	#remembered(): readonly RememberedPassphrase[] {
		// While the record of them cannot be read there are none, and ssh asks:
		// the question says why (`#passphrase`).
		return (this.#ports.passphrases?.look().records ?? []).filter(
			(one) => !this.#opened.has(one.file),
		);
	}

	async #stillOpens(one: RememberedPassphrase): Promise<boolean> {
		try {
			await this.#load(
				{ ref: one.file, hosts: [] },
				`SSH の鍵 ${one.file} を開くため`,
			);
			return true;
		} catch {
			// The question that follows says it does not, and the log has why
			// from where the key was listed (`publicBlob`).
			return false;
		}
	}

	#agentKeys(): AgentEntry[] {
		const configured = this.#ports.keys().flatMap((entry) => {
			if (entry.key !== undefined) return [{ ...entry, ref: entry.key }];
			const file = decryptedFile(entry);
			return file === undefined ? [] : [{ ...entry, ref: file }];
		});
		const free = (path: string) =>
			!configured.some((one) => expandHome(one.ref, this.#ports.home) === path);
		return [
			...configured,
			...this.#remembered()
				.filter((one) => free(one.file))
				.map((one) => ({
					file: one.file,
					passphrase: one.ref.uri,
					ref: one.file,
					remembered: one.fingerprint,
				})),
			...[...this.#opened.keys()]
				.filter(free)
				.map((path) => ({ file: path, ref: path })),
		];
	}

	#entry(key: AgentKey): AgentEntry | undefined {
		return this.#agentKeys().find((one) => one.ref === key.ref);
	}

	async #keyText(entry: SshKeyEntry, why: string): Promise<string> {
		if (entry.key !== undefined)
			return (
				await this.#ports.credentials.resolveRef(
					this.#ref(entry.key),
					why,
					NOT_SIGNED,
				)
			).reveal("ssh");
		const file = entry.file ?? "";
		try {
			return readFileSync(expandHome(file, this.#ports.home), "utf8");
		} catch (failure: unknown) {
			throw new CredentialRefused(
				`SSH の鍵のファイル ${file} を読めませんでした (${failureText(failure)})。署名していません。マスターに、設定の [[ssh.keys]] の file か、${SECRETS_PAGE}のパスフレーズの鍵のファイルが、今このマシンにあるか確かめてもらうよう頼んでください。`,
			);
		}
	}

	/**
	 * Reading a key may ask the person (1Password's prompt, a locked Keychain's),
	 * so for DevHub's own ssh it stands as a question does, and a key that was
	 * not read leaves the opening `unasked`.
	 */
	async #loadFor(
		owner: AgentOwner,
		key: AgentKey,
		why: string,
	): Promise<HeldKey> {
		if (owner.kind !== "devhub") return this.#load(key, why);
		return this.#openings.stands(owner.host, async () => {
			try {
				return await this.#load(key, why);
			} catch (failure: unknown) {
				this.#openings.wentWithout(owner.host);
				throw failure;
			}
		});
	}

	async #load(key: AgentKey, why: string): Promise<HeldKey> {
		const opened = this.#opened.get(key.ref);
		if (opened !== undefined) {
			this.#blobs.set(key.ref, opened.blob);
			return opened;
		}
		const holds = (): AgentEntry => {
			const entry = this.#entry(key);
			if (entry === undefined)
				throw new CredentialRefused(
					`鍵 ${key.ref} は、設定の [[ssh.keys]] からも、覚えているパスフレーズからもなくなったので、DevHub の SSH エージェントはもう持っていません。`,
				);
			return entry;
		};
		const entry = holds();
		// Those of now: what is read under a `forget` is of the key before it.
		const blobs = this.#blobs;
		const credentials = this.#ports.credentials;
		const text = await this.#keyText(entry, why);
		const passphrase =
			entry.passphrase === undefined
				? undefined
				: await credentials.resolveRef(
						this.#ref(entry.passphrase),
						why,
						NOT_SIGNED,
					);
		// Taken away while it was read: it signs nothing any more.
		holds();
		try {
			const held = parsePrivateKey(text, passphrase?.reveal("ssh"));
			if (
				entry.remembered !== undefined &&
				fingerprint(held.blob) !== entry.remembered
			)
				throw new SshKeyRefused(
					`ファイルの鍵が、パスフレーズを覚えたときの鍵 (${entry.remembered}) から ${fingerprint(held.blob)} に変わっています。`,
				);
			blobs.set(key.ref, held.blob);
			return held;
		} catch (failure: unknown) {
			if (failure instanceof SshKeyRefused)
				throw new CredentialRefused(
					`SSH の鍵 ${key.ref} を開けませんでした: ${failure.message}`,
				);
			throw failure;
		}
	}

	/**
	 * A socket's path proves nothing of who connected: it is in a directory any
	 * process of the person's can list. A process that cannot be checked is
	 * `foreign` on DevHub's own socket, where nobody is asked; on an Agent's it
	 * goes on unproven, each signature asked.
	 */
	async #admit(
		owner: AgentOwner,
		socket: Socket,
		path: string,
	): Promise<Admission> {
		const answer = await this.#ports
			.peer(socket, () => this.#ports.root(owner))
			.catch(
				(failure: unknown): PeerAnswer => ({
					kind: "unknown",
					reason: failureText(failure),
				}),
			);
		if (answer.kind === "within") return { kind: "admitted", proven: true };
		const host = hostOf(owner);
		const whose =
			owner.kind === "devhub"
				? `${ownSocketFor(owner.host)} (${path})`
				: `エージェント ${this.#called(owner.agentId)} 専用の ssh-agent のソケット (${path})`;
		if (answer.kind === "unknown") {
			// A client gone before it could be checked asks nothing more.
			if (socket.destroyed) return { kind: "refused" };
			const after =
				owner.kind === "devhub"
					? `この接続には、${KEYS_WITHHELD}`
					: "この接続では DevHub の鍵での署名の承認を覚えず、覚えた承認も使わず、毎回マスターに尋ねます";
			this.#log(
				owner,
				"connection",
				path,
				host,
				"failed",
				`${whose}につないだプロセスが、そのソケットの持ち主のものか確かめられませんでした (${answer.reason})。${after}。DevHub の devhub コマンド (${this.#ports.devhub}) がないか壊れているなら、DevHub を入れ直してください。直らなければ、この行をそのまま報告してください。`,
			);
			return owner.kind === "devhub"
				? { kind: "foreign" }
				: { kind: "admitted", proven: false };
		}
		const asked = `プロセス (pid ${String(answer.pid)}${answer.command === "" ? "" : `、${answer.command}`})`;
		const who =
			answer.none !== undefined
				? `${asked} がつないできたが、${answer.none}ため、どのプロセスも${owner.kind === "devhub" ? "DevHub の ssh" : "そのエージェント"}のものではない`
				: answer.pid === 0
					? "プロセスがつないできたが、確かめる前に終わっていた (そのプロセスから始まったほかのプロセスが接続を持っているかもしれない)"
					: `${owner.kind === "devhub" ? "DevHub が始めたのでない" : "そのエージェントのペーンから始まったのでない"}${asked} がつないできた`;
		if (owner.kind === "devhub") {
			// The person's own agent is still passed through: a ControlPersist master
			// gone to the background asks it for a forwarded agent.
			this.#log(
				owner,
				"connection",
				path,
				host,
				"refused",
				`${whose}に、${who}ため、${KEYS_WITHHELD}。${NOT_YOUR_SOCKET}ForwardAgent のあるホストで、裏に回った ControlPersist のマスターが転送のために頼んだときもこうなります (ssh のエージェント転送 (-A、ForwardAgent) の先では DevHub の鍵は使えない)。${RETRY_CHANGES_NOTHING}。`,
			);
			return { kind: "foreign" };
		}
		const next = `このソケットを使えるのは、そのエージェントのペーンで動くプログラムと、そこから始まったプロセスだけ (nohup や二重の fork で切り離され、親が init になったプロセスは含まない)。ControlPersist で裏に回った ssh のマスターも含まれないので、ForwardAgent の転送はそこからは届きません。別のエージェントなら、${SSH_ON_YOUR_OWN}。切り離したプロセスから ssh したなら、エージェントのコマンドから直接実行してください。`;
		this.#log(
			owner,
			"connection",
			path,
			host,
			"refused",
			`${whose}に、${who}ため、この接続を断りました。DevHub の鍵の一覧も署名も、マスター自身のエージェントへの中継もしていません (ssh には「agent refused operation」と出ます)。${next}${RETRY_CHANGES_NOTHING}。`,
		);
		return { kind: "refused" };
	}

	#policy(): AgentPolicy {
		return {
			admit: (owner, socket, path) => this.#admit(owner, socket, path),
			keys: () =>
				this.#agentKeys().map((entry) => ({
					ref: entry.ref,
					hosts: entry.hosts ?? [],
				})),
			withheld: (owner, binding) => {
				if (owner.kind === "agent") return undefined;
				// The host's `IdentityAgent` is withheld by the same rule as the keys,
				// so with either it is said.
				return this.#agentKeys().length === 0 &&
					!this.#ownHosts.passesOn(owner.host)
					? undefined
					: this.#ownHosts.unattributed(owner.host, binding);
			},
			publicBlob: async (owner, key) => {
				const kept = this.#blobs.get(key.ref);
				if (kept !== undefined) return kept;
				// Reading an `op://` key makes 1Password ask the person, and a listing
				// without the grant uses nothing.
				if (this.#lacksGrant(owner)) {
					const entry = this.#entry(key);
					const asks = [entry?.key, entry?.passphrase].some(
						(ref) => ref !== undefined && vaultOf(ref) !== undefined,
					);
					if (asks) {
						this.#log(
							owner,
							"listing",
							key.ref,
							"",
							"refused",
							`このエージェントには「${grantLabel("ssh")}」の許可がないため、1Password に尋ねることになる鍵 ${key.ref} の公開鍵は読まず、一覧に出していません。許可があれば一覧に出て、${SIGNED_WHEN_APPROVED}。`,
						);
						return undefined;
					}
				}
				try {
					return (
						await this.#loadFor(
							owner,
							key,
							`SSH の鍵 ${key.ref} の公開鍵を知るため`,
						)
					).blob;
				} catch (failure: unknown) {
					const message = failureText(failure);
					console.error(
						`[devhub] DevHub's SSH agent could not read ${key.ref}: ${message}`,
					);
					// Not listed, so ssh may ask for its passphrase instead.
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
				if (this.#lacksGrant(owner))
					return `${SSH_GRANT_OFF_COMMENT} (${key.ref})`;
				return `${key.ref} (DevHub の鍵: 使うにはマスターの承認が要る${only})`;
			},
			theirComment: (owner, comment) =>
				this.#lacksGrant(owner)
					? `${SSH_GRANT_OFF_COMMENT} (${comment})`
					: comment,
			signTheirs: async (request) => {
				const { owner } = request;
				const host = this.#hostWords(owner, request.signedFor, []);
				const logged = `${THEIR_AGENT} の鍵 ${fingerprint(request.blob)}`;
				const item = `${logged}${request.comment === "" ? "" : ` (そのエージェントでの名前: ${quoted(request.comment)})`}`;
				await this.#signature(request, { item, logged }, host, (via) => {
					this.#log(
						owner,
						"signature",
						logged,
						host,
						"ok",
						`${approvedBy(via)}。署名はマスター自身の ssh-agent に頼みました (そのエージェント自身の確認があれば、そこでも尋ねられます)`,
					);
					return Promise.resolve();
				});
			},
			sign: async (request) => {
				const { owner, key } = request;
				const host = this.#hostWords(owner, request.signedFor, request.hosts);
				const item = `鍵 ${key.ref} (${fingerprint(request.blob)})`;
				return this.#signature(
					request,
					{ item, logged: key.ref },
					host,
					(via, still) => {
						const log = this.#given(owner, "signature", key.ref, host, via);
						return log(async () => {
							const held = await this.#loadFor(
								owner,
								key,
								`SSH の署名 (${key.ref})`,
							);
							still();
							return held.sign(request.data, request.flags);
						});
					},
				);
			},
			upstream: (owner, binding) => this.#ownHosts.upstreamOf(owner, binding),
			unreachable: (owner, path, why) => {
				this.#log(
					owner,
					"listing",
					THEIR_AGENT,
					hostOf(owner),
					"failed",
					agentUnreachable(path, why),
				);
			},
			boundTo: (owner, binding, names) =>
				this.#ownHosts.boundTo(owner, binding, names),
		};
	}

	#hostWords(
		owner: AgentOwner,
		what: SignedFor,
		hosts: readonly string[],
	): string {
		if (what.kind === "unknown") return UNTOLD_HOST[what.why];
		if (hosts.length > 0) return hosts.join(" / ");
		const names = this.#ownHosts.namesOf(owner, what.hostKey);
		return names.length > 0
			? names.join(" / ")
			: `ホスト鍵 ${fingerprint(what.hostKey)} のホスト`;
	}

	#log(
		owner: AgentOwner | { readonly kind: "terminal" },
		use: Logged,
		item: string,
		host: string,
		outcome: SecretOutcome,
		detail: string,
	): void {
		this.#ports.credentials.record({
			by: owner,
			road: "ssh",
			action: LOGGED_ACTION[use],
			...(host === "" ? {} : { url: host }),
			target: item,
			outcome,
			detail,
		});
	}
}

/** Undefined for a `file` without a passphrase, which is ssh's to read. */
function decryptedFile(entry: SshKeyEntry): string | undefined {
	return entry.passphrase === undefined ? undefined : entry.file;
}

/** `""`: an Agent's or a terminal's, which names none. */
function hostOf(owner: AskpassCaller | AgentOwner): string {
	return owner.kind === "devhub" ? owner.host : "";
}
