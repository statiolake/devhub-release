/**
 * DevHub's own SSH agent, in main (`docs/secrets.md`, "SSH";
 * `docs/decisions/secrets.md`, record 2): the agent protocol
 * (draft-miller-ssh-agent) on a Unix socket per caller — one per host
 * DevHub's own ssh goes to, one per Agent — so the agent knows who asks.
 *
 * - **A socket's owner is checked, not taken from the path.** Every socket
 *   is in one directory of the person's, which any of their processes can
 *   list, so a path proves nothing. DevHub's own socket for a host signs
 *   without asking only on a connection that `session-bind` binds to that
 *   host (its host key known for the host's names, not forwarded), and
 *   only that session's login; any other connection to it is withheld
 *   DevHub's keys (`AgentPolicy.withheld`, given the binding).
 * - **And so is who connected.** Before a connection's first request is
 *   answered, the policy is asked whether the process that connected is
 *   the socket owner's (`AgentPolicy.admit`: descended from the Agent's PTY
 *   program, or from DevHub itself for DevHub's own ssh; `sshPeer.ts`,
 *   records 11 and 12). One that is not is refused whole on an Agent's
 *   socket: every request is `SSH_AGENT_FAILURE`, nothing passes through.
 *   On DevHub's own it is `foreign`: taken as unbound, so it gets the
 *   person's own agent alone. The policy says why in the log. One that
 *   could not be checked goes on unproven: nothing is remembered for it
 *   (`proven` in the sign request).
 *
 * - **Its keys** are the `[[ssh.keys]]` entries with a `key` reference, or
 *   with a `file` and its `passphrase`, read when needed and held only in
 *   memory (`sshKeys.ts`); the agent signs and hands nothing out. Whether a
 *   signature is made, and how it is approved, is the policy's
 *   (`AgentPolicy`, `sshSecrets.ts`).
 * - **Withheld.** A connection the policy withholds DevHub's keys from
 *   (on DevHub's own socket, one not bound to its host:
 *   `AgentPolicy.withheld`, asked at each request) is never shown them:
 *   its requests go to the person's agent alone, and no reference is
 *   resolved for it. Why is told once per connection (`hidden`), for the
 *   log.
 * - **An Agent's socket is gated whole** (`docs/decisions/secrets.md`,
 *   record 14). A listing is DevHub's keys and the person's agent's, each
 *   under the comment the policy gives it (`comment`, `theirComment`:
 *   where a missing grant is said, since ssh prints a key's comment when
 *   its signature is refused). A signature with a key of the person's
 *   agent is asked of the policy first (`AgentPolicy.signTheirs`: the
 *   grant, the person's approval) and only then passed on. Nothing else is
 *   passed on at all (adding or removing keys, locking, other extensions).
 * - **`session-bind@openssh.com`** (OpenSSH 8.9 and later): ssh tells the
 *   agent the host key of the connection, the session id and the host's
 *   signature over it. The signature is checked; the bind is kept for the
 *   connection. A key with `hosts` signs only on a connection bound to a
 *   host key known_hosts holds for one of those names (`knownHosts.ts`),
 *   only that session's login (`binding.ts`), and never on a forwarded
 *   connection (a bind with `is_forwarding`: a request from the far host).
 *   On an Agent's socket anything else is still asked of the person with a
 *   key for any host, as for a host that cannot be told (`SignedFor`): a
 *   signature of a file or a commit, an ssh that does not bind.
 * - **Pass-through.** On DevHub's own socket, every request for a key
 *   DevHub does not hold, and every message it does not answer itself
 *   (adding keys, locking, other extensions), goes to the person's own
 *   agent — the one the policy names for the connection
 *   (`AgentPolicy.upstream`): the `SSH_AUTH_SOCK` DevHub started with, or,
 *   on a connection bound to its host, the host's `IdentityAgent` as
 *   ssh_config has it — over a connection of its own per client
 *   connection, chosen when it is first needed (after `session-bind`, which
 *   OpenSSH sends first), and its answer comes back as it is. The host's
 *   `IdentityAgent` is asked only a listing, the bind and that session's
 *   login's signature, as DevHub's keys sign only that there. A listing is
 *   DevHub's keys and then the person's. With no agent of the person's, a
 *   listing is DevHub's keys alone and anything else fails.
 *
 * The protocol has no words for a refusal: a signature refused is
 * `SSH_AGENT_FAILURE`, and ssh says "agent refused operation". The words
 * are in `credentials-audit.jsonl` (`sshSecrets.ts`).
 */

import { PRIVATE_FILE } from "../../../model/atomicFile.js";
import type { AgentId } from "../../../model/ids.js";
import { chmodSync, rmSync } from "node:fs";
import {
	createConnection,
	createServer,
	type Server,
	type Socket,
} from "node:net";

import { failureText } from "../../../model/failure.js";
import { privateDirectory } from "../../runtime/privateDirectory.js";
import { signedFor, type SessionBinding, type SignedFor } from "./binding.js";
import { blobType, type HeldKey, verifySignature } from "./sshKeys.js";
import { WireReader, WireWriter } from "./sshWire.js";
import { parentPath } from "../../../model/pathNames.js";
import type { OwnHosts } from "./ownHosts.js";
import { oneAtATime } from "../../../model/inTurn.js";

export const AGENT_FAILURE = 5;
export const AGENT_SUCCESS = 6;
export const REQUEST_IDENTITIES = 11;
export const IDENTITIES_ANSWER = 12;
export const SIGN_REQUEST = 13;
export const SIGN_RESPONSE = 14;
export const EXTENSION = 27;
export const SESSION_BIND = "session-bind@openssh.com";

/** What the log names a request for the person's own agent by. */
export const THEIR_AGENT = "マスター自身の ssh-agent";

/** Whose connection is not bound to a host. */
export const UNBOUND_BY = "OpenSSH 8.9 より前の ssh か、ssh 以外のプログラム";
/** The host of a connection that is not bound to one, in words. */
export const UNBOUND_HOST = `分からない (ssh が接続先を知らせていない: ${UNBOUND_BY})`;

/** A connection an agent forwarding brought here, in words. */
export const FORWARDED_AGENT =
	"転送されたエージェントの接続 (ForwardAgent の先のホスト)";

/** What such a socket does with a request of `type`, none of those it takes. */
const otherAsked = (type: number): string =>
	`ほかの頼み (種類 ${String(type)}: 鍵の追加や削除、ロック、ほかの拡張) は渡しません。`;

/** The longest message either side may send (OpenSSH's `AGENT_MAX_LEN`). */
const MAX_MESSAGE = 256 * 1024;

/**
 * Who a socket is for: DevHub's own ssh to `host` (the Workspace's host as
 * DevHub names it), or an Agent.
 */
export type AgentOwner =
	| { readonly kind: "devhub"; readonly host: string }
	| { readonly kind: "agent"; readonly agentId: AgentId };

/** One key DevHub holds: an `[[ssh.keys]]` entry with `key`, or a `file` with its `passphrase`. */
export interface AgentKey {
	/** The `key` reference or the `file` path: the entry's name in the log and the approval. */
	readonly ref: string;
	/** `hosts`: the only names it signs for; empty: any. */
	readonly hosts: readonly string[];
}

/** The person's agent a connection's other requests go to (`AgentPolicy.upstream`). */
export interface UpstreamChoice {
	readonly path: string;
	/**
	 * The host's `IdentityAgent` (ssh_config), chosen for DevHub's own ssh
	 * on a connection bound to its host: it signs only that session's
	 * login, and a socket that does not answer is said
	 * (`AgentPolicy.unreachable`). False: the `SSH_AUTH_SOCK` DevHub started
	 * with, as ever.
	 */
	readonly configured: boolean;
}

/**
 * Whether a connection is let in (`AgentPolicy.admit`): `proven` when its
 * process was found to be the owner's, false when that could not be told.
 */
export type Admission =
	| { readonly kind: "admitted"; readonly proven: boolean }
	/**
	 * Not the owner's, on DevHub's own socket: taken as a connection not
	 * bound to its host (DevHub's keys and the host's `IdentityAgent`
	 * withheld, the person's own agent passed through), whatever it binds.
	 */
	| { readonly kind: "foreign" }
	/** Not the owner's, on an Agent's socket: nothing is answered. */
	| { readonly kind: "refused" };

/** What a signature is asked of: whose connection, the key, what for. */
export interface SignatureAsk {
	readonly owner: AgentOwner;
	/** The key's public half, as the request names it. */
	readonly blob: Buffer;
	readonly signedFor: SignedFor;
	/** Whether the connection's process was found to be `owner`'s (`admit`). */
	readonly proven: boolean;
}

/** What the agent asks of DevHub: its keys, their public halves, a signature. */
export interface AgentPolicy {
	/**
	 * Whether the process that connected `socket` (at `path`, `owner`'s) is
	 * `owner`'s, asked once per connection before its first request is
	 * answered. A refusal is logged by the policy, with why.
	 */
	admit(owner: AgentOwner, socket: Socket, path: string): Promise<Admission>;
	keys(): readonly AgentKey[];
	/**
	 * Why DevHub's keys are withheld from this connection of `owner`'s now,
	 * or undefined: they are its to see. Withheld: on DevHub's own socket, a
	 * connection not bound (`binding`) to the socket's host, which may be any
	 * process of the person's. Asked at each request, before any key is
	 * read: a withheld connection's requests all go to the person's agent.
	 * An Agent's are never withheld: without the grant they are listed and
	 * say so (`comment`), and `sign` refuses.
	 */
	withheld(
		owner: AgentOwner,
		binding: SessionBinding | undefined,
	): string | undefined;
	/**
	 * The key's public blob (resolving it if it was never seen), for
	 * `owner`'s request; undefined: it cannot be read now (the policy says
	 * why where it logs).
	 */
	publicBlob(owner: AgentOwner, key: AgentKey): Promise<Buffer | undefined>;
	/** The comment it is listed with, for `owner`: where a refusal known before is said. */
	comment(owner: AgentOwner, key: AgentKey): string;
	/**
	 * The comment a key of the person's agent is listed with on an Agent's
	 * socket, given the agent's own: where a missing grant is said.
	 */
	theirComment(owner: AgentOwner, comment: string): string;
	/**
	 * A signature an Agent's connection asks of the person's agent, with
	 * the key `blob` that agent lists as `comment` (`""`: not listed on this
	 * connection): resolves when it may be passed on (the grant, the
	 * person's approval), throws its refusal, which the policy logs. Never
	 * asked for DevHub's own socket.
	 */
	signTheirs(
		request: SignatureAsk & {
			readonly owner: AgentOwner & { readonly kind: "agent" };
			readonly comment: string;
		},
	): Promise<void>;
	/**
	 * A signature of `data` with `key`, approved for `owner` as the policy
	 * says; `hosts` the names of `key.hosts` the bound host key is known
	 * for. Throws its refusal, which the agent logs as failure.
	 */
	sign(
		request: SignatureAsk & {
			readonly key: AgentKey;
			readonly data: Buffer;
			readonly flags: number;
			/** The names the bound host is, among the key's `hosts` (all of them when it has none). */
			readonly hosts: readonly string[];
		},
	): Promise<Buffer>;
	/**
	 * The person's agent, where `owner`'s requests for other keys go on a
	 * connection bound as `binding` says (undefined: not bound when it was
	 * first needed); undefined: none.
	 */
	readonly upstream: OwnHosts["upstreamOf"];
	/** The host's `IdentityAgent` at `path` did not answer `owner`'s connection: `why`, as the socket said it. */
	unreachable?(owner: AgentOwner, path: string, why: string): void;
	/** Which of `names` `owner`'s connection is bound to (`OwnHosts.boundTo`); empty: none. */
	readonly boundTo: OwnHosts["boundTo"];
}

/** One framed message of the agent protocol. */
function frame(payload: Buffer): Buffer {
	const head = Buffer.alloc(4);
	head.writeUInt32BE(payload.length, 0);
	return Buffer.concat([head, payload]);
}

const FAILURE = Buffer.from([AGENT_FAILURE]);
const SUCCESS = Buffer.from([AGENT_SUCCESS]);

/** Splits a stream into the agent protocol's messages. */
class Frames {
	#buffer = Buffer.alloc(0);

	/** The whole messages `chunk` completes; throws on one too long. */
	push(chunk: Buffer): Buffer[] {
		this.#buffer = Buffer.concat([this.#buffer, chunk]);
		const messages: Buffer[] = [];
		for (;;) {
			if (this.#buffer.length < 4) return messages;
			const length = this.#buffer.readUInt32BE(0);
			if (length === 0 || length > MAX_MESSAGE)
				throw new Error(`an agent message of ${String(length)} bytes`);
			if (this.#buffer.length < 4 + length) return messages;
			messages.push(this.#buffer.subarray(4, 4 + length));
			this.#buffer = this.#buffer.subarray(4 + length);
		}
	}
}

/**
 * A connection to the person's agent: one request, one answer, in order.
 * Undefined answers: there is no such agent, or it went away.
 */
class Upstream {
	readonly #choose: () => UpstreamChoice | undefined;
	readonly #unreachable: (path: string, why: string) => void;
	#chosen: { readonly choice: UpstreamChoice | undefined } | undefined;
	#socket: Socket | undefined;
	#broken = false;
	readonly #frames = new Frames();
	readonly #waiting: ((answer: Buffer | undefined) => void)[] = [];

	constructor(
		choose: () => UpstreamChoice | undefined,
		unreachable: (path: string, why: string) => void,
	) {
		this.#choose = choose;
		this.#unreachable = unreachable;
	}

	/** The agent this connection passes through to, chosen once, when first needed. */
	choice(): UpstreamChoice | undefined {
		this.#chosen ??= { choice: this.#choose() };
		return this.#chosen.choice;
	}

	#connect(): Socket | undefined {
		const choice = this.choice();
		if (this.#broken || choice === undefined || choice.path === "")
			return undefined;
		if (this.#socket !== undefined) return this.#socket;
		const socket = createConnection(choice.path);
		const fail = () => {
			this.#broken = true;
			for (const waiter of this.#waiting.splice(0)) waiter(undefined);
		};
		socket.on("error", (failure: Error) => {
			if (!this.#broken && choice.configured)
				this.#unreachable(choice.path, failureText(failure));
			fail();
		});
		socket.on("close", fail);
		socket.on("data", (chunk: Buffer) => {
			let messages: Buffer[];
			try {
				messages = this.#frames.push(chunk);
			} catch {
				socket.destroy();
				return;
			}
			for (const message of messages) this.#waiting.shift()?.(message);
		});
		this.#socket = socket;
		return socket;
	}

	ask(payload: Buffer): Promise<Buffer | undefined> {
		const socket = this.#connect();
		if (socket === undefined) return Promise.resolve(undefined);
		return new Promise((resolve) => {
			this.#waiting.push(resolve);
			socket.write(frame(payload));
		});
	}

	close(): void {
		this.#socket?.destroy();
	}
}

/** One client connection: its binding, its upstream, its queue. */
class Connection {
	readonly #agent: SshAgent;
	readonly #owner: AgentOwner;
	readonly #upstream: Upstream;
	readonly #frames = new Frames();
	#binding: SessionBinding | undefined;
	/** Its requests, one after another, after its admission. */
	readonly #inTurn = oneAtATime();
	/** Whether this connection was told why DevHub's keys are withheld. */
	#told = false;
	/**
	 * The keys that could not be read for this connection, by reference: one
	 * connection is one ask of an ssh, and reading may ask the person
	 * (1Password, a locked Keychain), so each is tried once for it; the next
	 * connection tries again.
	 */
	readonly #unread = new Set<string>();
	/** The person's agent's keys as it listed them here, by blob: their comments. */
	readonly #theirs = new Map<string, string>();
	/** What `AgentPolicy.admit` said; asked before anything is answered. */
	#admission: Admission = { kind: "refused" };

	constructor(
		agent: SshAgent,
		owner: AgentOwner,
		socket: Socket,
		path: string,
	) {
		this.#agent = agent;
		this.#owner = owner;
		// Asked at once, while the process that connected is surely there
		// (ssh waits for the agent's answers); every request waits for it.
		const admitted = agent.policy.admit(owner, socket, path).then(
			(admission) => {
				this.#admission = admission;
			},
			(failure: unknown) => {
				console.error(
					`[devhub] DevHub's SSH agent could not tell who connected to ${path}, so it refused the connection: ${failureText(failure)}`,
				);
			},
		);
		void this.#inTurn(() => admitted);
		this.#upstream = new Upstream(
			() => agent.policy.upstream(owner, this.#vouched()),
			(path, why) => agent.policy.unreachable?.(owner, path, why),
		);
		socket.on("data", (chunk: Buffer) => {
			let messages: Buffer[];
			try {
				messages = this.#frames.push(chunk);
			} catch {
				socket.destroy();
				return;
			}
			for (const message of messages)
				void this.#inTurn(async () => {
					const answer = await this.#answer(message).catch(() => FAILURE);
					if (!socket.destroyed) socket.write(frame(answer));
				});
		});
		const end = () => {
			this.#upstream.close();
		};
		socket.on("close", end);
		socket.on("error", end);
	}

	async #answer(message: Buffer): Promise<Buffer> {
		// A process that is not the socket's owner's gets nothing, not even
		// the person's agent: the policy said why in the log.
		if (this.#admission.kind === "refused") return FAILURE;
		const type = message[0];
		if (type === REQUEST_IDENTITIES) return this.#identities();
		if (type === SIGN_REQUEST) return this.#sign(message);
		if (type === EXTENSION) {
			const reader = new WireReader(message.subarray(1));
			if (reader.text() === SESSION_BIND) return this.#bind(message, reader);
		}
		// An Agent's socket, and the host's `IdentityAgent` on DevHub's own,
		// are asked a listing, a signature and the bind, nothing else (adding
		// or removing keys, locking, other extensions).
		if (this.#owner.kind === "agent") {
			this.#agent.refused?.(
				this.#owner,
				{ ref: THEIR_AGENT, hosts: [] },
				`エージェントの ssh 用のソケットでは、マスター自身の ssh-agent に鍵の一覧と承認された署名だけを頼み、${otherAsked(type)}ssh のログインにはどれも要りません。`,
			);
			return FAILURE;
		}
		if (this.#upstream.choice()?.configured === true) {
			this.#agent.refused?.(
				this.#owner,
				{ ref: THEIR_AGENT, hosts: [] },
				`DevHub 自身の ssh 用のソケットでは、ssh_config の IdentityAgent のエージェントに鍵の一覧とこの接続のログインの署名だけを頼み、${otherAsked(type)}`,
			);
			return FAILURE;
		}
		return (await this.#upstream.ask(message)) ?? FAILURE;
	}

	/**
	 * The binding as the policy is told it: none for a `foreign`
	 * connection, whose binding, real or not, is no word of DevHub's ssh.
	 */
	#vouched(): SessionBinding | undefined {
		return this.#admission.kind === "foreign" ? undefined : this.#binding;
	}

	/**
	 * DevHub's keys this connection may see now: none while the policy
	 * withholds them (said once per connection), and then nothing of
	 * DevHub's is read. A `foreign` connection sees none, said at `admit`.
	 */
	#keys(): readonly AgentKey[] {
		if (this.#admission.kind === "foreign") return [];
		const policy = this.#agent.policy;
		const why = policy.withheld(this.#owner, this.#binding);
		if (why === undefined) return policy.keys();
		if (!this.#told) {
			this.#told = true;
			this.#agent.hidden?.(this.#owner, why);
		}
		return [];
	}

	/** The names among `key.hosts` this connection's host is; all of `hosts` for a key without. */
	#hostsOf(key: AgentKey): readonly string[] | undefined {
		if (key.hosts.length === 0) return [];
		const named = this.#agent.policy.boundTo(
			this.#owner,
			this.#binding,
			key.hosts,
		);
		return named.length === 0 ? undefined : named;
	}

	/** `AgentPolicy.publicBlob`, tried once for a key that cannot be read (`#unread`). */
	async #publicBlob(key: AgentKey): Promise<Buffer | undefined> {
		if (this.#unread.has(key.ref)) return undefined;
		const blob = await this.#agent.policy.publicBlob(this.#owner, key);
		if (blob === undefined) this.#unread.add(key.ref);
		return blob;
	}

	async #identities(): Promise<Buffer> {
		const policy = this.#agent.policy;
		const listed: Pick<HeldKey, "blob" | "comment">[] = [];
		const forwarded = this.#binding?.forwarding === true;
		if (!forwarded)
			for (const key of this.#keys()) {
				// A key for other hosts is not offered to a connection bound to
				// one it is not for: it could only fail there.
				if (
					key.hosts.length > 0 &&
					this.#binding !== undefined &&
					this.#hostsOf(key) === undefined
				)
					continue;
				const blob = await this.#publicBlob(key);
				if (blob === undefined) continue;
				listed.push({ blob, comment: policy.comment(this.#owner, key) });
			}
		const theirs = await this.#upstream.ask(Buffer.from([REQUEST_IDENTITIES]));
		if (theirs?.[0] === IDENTITIES_ANSWER) {
			try {
				const reader = new WireReader(theirs.subarray(1));
				const count = reader.uint32();
				for (let index = 0; index < count; index += 1) {
					const blob = reader.string();
					const comment = reader.text();
					this.#theirs.set(blob.toString("base64"), comment);
					if (!listed.some((one) => one.blob.equals(blob)))
						listed.push({
							blob,
							comment:
								this.#owner.kind === "agent"
									? policy.theirComment(this.#owner, comment)
									: comment,
						});
				}
			} catch {
				// A listing that does not parse adds nothing of theirs.
			}
		}
		const writer = new WireWriter()
			.byte(IDENTITIES_ANSWER)
			.uint32(listed.length);
		for (const one of listed) writer.string(one.blob).string(one.comment);
		return writer.bytes();
	}

	async #sign(message: Buffer): Promise<Buffer> {
		const reader = new WireReader(message.subarray(1));
		const blob = reader.string();
		const data = reader.string();
		const flags = reader.uint32();
		const policy = this.#agent.policy;
		const forwarded = this.#binding?.forwarding === true;
		for (const key of this.#keys()) {
			const held = await this.#publicBlob(key);
			if (held === undefined || !held.equals(blob)) continue;
			if (forwarded) {
				this.#agent.refused?.(
					this.#owner,
					key,
					`${FORWARDED_AGENT} からの頼みには、DevHub の鍵では署名しません。`,
				);
				return FAILURE;
			}
			const hosts = this.#hostsOf(key);
			if (hosts === undefined) {
				this.#agent.refused?.(
					this.#owner,
					key,
					`鍵 ${key.ref} は ${key.hosts.join("、")} だけに使う設定 ([[ssh.keys]] hosts) で、この接続の相手は${this.#binding === undefined ? UNBOUND_HOST : "そのどれでもない (known_hosts にあるそのホストの鍵と、接続先のホスト鍵が合わない)"}ため、署名をしませんでした。このホストに使う必要があるなら、マスターに hosts へ加えてもらうよう頼んでください。`,
				);
				return FAILURE;
			}
			// A key for some hosts, and any key on DevHub's own socket, signs
			// only this session's login: what it was bound for.
			const what = signedFor(this.#binding, blob, data);
			if (
				what.kind !== "login" &&
				(key.hosts.length > 0 || this.#owner.kind === "devhub")
			) {
				this.#agent.refused?.(
					this.#owner,
					key,
					this.#owner.kind === "devhub"
						? `DevHub 自身の ssh 用のソケットでは、接続先 (${this.#owner.host}) へのこの接続のログイン以外のものには、鍵 ${key.ref} で署名しません。`
						: `鍵 ${key.ref} は hosts を限った鍵なので、この接続のログイン以外のものには署名しません。`,
				);
				return FAILURE;
			}
			const signature = await policy.sign({
				owner: this.#owner,
				key,
				blob,
				data,
				flags,
				signedFor: what,
				hosts,
				proven: this.#proven(),
			});
			return new WireWriter().byte(SIGN_RESPONSE).string(signature).bytes();
		}
		const what = signedFor(this.#binding, blob, data);
		// An Agent's socket: the policy's word first (the grant, the person's
		// approval), then the person's agent's own.
		if (this.#owner.kind === "agent") {
			await policy.signTheirs({
				owner: this.#owner,
				blob,
				comment: this.#theirs.get(blob.toString("base64")) ?? "",
				signedFor: what,
				proven: this.#proven(),
			});
			return (await this.#upstream.ask(message)) ?? FAILURE;
		}
		// The host's `IdentityAgent` on DevHub's own socket: only this
		// session's login, as DevHub's own keys there.
		if (this.#upstream.choice()?.configured === true && what.kind !== "login") {
			this.#agent.refused?.(
				this.#owner,
				{ ref: THEIR_AGENT, hosts: [] },
				`DevHub 自身の ssh 用のソケットでは、接続先 (${this.#owner.host}) へのこの接続のログイン以外のものを、ssh_config の IdentityAgent のエージェントに署名させません。`,
			);
			return FAILURE;
		}
		return (await this.#upstream.ask(message)) ?? FAILURE;
	}

	/** Whether the process that connected was found to be the socket's owner's. */
	#proven(): boolean {
		return this.#admission.kind === "admitted" && this.#admission.proven;
	}

	async #bind(message: Buffer, reader: WireReader): Promise<Buffer> {
		const hostKey = reader.string();
		const sessionId = reader.string();
		const signature = reader.string();
		const forwarding = reader.boolean();
		if (
			blobType(hostKey) === "" ||
			!verifySignature(hostKey, sessionId, signature)
		)
			return FAILURE;
		// A connection is bound once, to one session with one host's key; a
		// later bind is a hop forwarded on (`is_forwarding`), never another.
		if (
			this.#binding !== undefined &&
			!forwarding &&
			!(
				this.#binding.sessionId.equals(sessionId) &&
				this.#binding.hostKey.equals(hostKey)
			)
		)
			return FAILURE;
		this.#binding = {
			hostKey,
			sessionId,
			forwarding: forwarding || this.#binding?.forwarding === true,
		};
		// The person's agent learns it too, and keeps its own rules.
		await this.#upstream.ask(message);
		return SUCCESS;
	}
}

/** The agent: one listener per owner, at the paths given. */
export class SshAgent {
	readonly policy: AgentPolicy;
	/** Told of each signature refused before the policy was asked. */
	readonly refused?: (owner: AgentOwner, key: AgentKey, why: string) => void;
	/** Told, once per connection, why DevHub's keys are withheld from its owner. */
	readonly hidden?: (owner: AgentOwner, why: string) => void;
	readonly #servers = new Map<string, Server>();

	constructor(
		policy: AgentPolicy,
		refused?: (owner: AgentOwner, key: AgentKey, why: string) => void,
		hidden?: (owner: AgentOwner, why: string) => void,
	) {
		this.policy = policy;
		if (refused !== undefined) this.refused = refused;
		if (hidden !== undefined) this.hidden = hidden;
	}

	/**
	 * Listen at `path` for `owner`, if not already: a 0700 directory, the
	 * socket 0600. Returns at once; the listener is up before any ssh the
	 * caller starts can connect (both run on main's loop after this).
	 */
	listen(path: string, owner: AgentOwner): void {
		if (this.#servers.has(path)) return;
		const directory = parentPath(path);
		privateDirectory(directory);
		rmSync(path, { force: true });
		const server = createServer((socket) => {
			new Connection(this, owner, socket, path);
		});
		server.on("error", (failure) => {
			console.error(
				`[devhub] DevHub's SSH agent at ${path} stopped: ${failureText(failure)}`,
			);
			this.#servers.delete(path);
		});
		server.listen(path, () => {
			try {
				chmodSync(path, PRIVATE_FILE);
			} catch {
				// Gone already: the server's own error says so.
			}
		});
		this.#servers.set(path, server);
	}

	/** Whether a listener is up at `path`. */
	listening(path: string): boolean {
		return this.#servers.has(path);
	}

	/** Stop listening at `path` (an Agent that went away). */
	close(path: string): void {
		const server = this.#servers.get(path);
		if (server === undefined) return;
		this.#servers.delete(path);
		server.close();
		rmSync(path, { force: true });
	}

	/** Stop every listener (DevHub quitting). */
	closeAll(): void {
		for (const path of [...this.#servers.keys()]) this.close(path);
	}
}
