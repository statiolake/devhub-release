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
 *   DevHub's keys (`AgentPolicy.withheld`, given the binding). Where an
 *   Agent's socket is used by another process of the person's, nothing
 *   here can tell (`docs/decisions/secrets.md`, record 5).
 *
 * - **Its keys** are the `[[ssh.keys]]` entries with a `key` reference, or
 *   with a `file` and its `passphrase`, read when needed and held only in
 *   memory (`sshKeys.ts`); the agent signs and hands nothing out. Whether a
 *   signature is made, and how it is approved, is the policy's
 *   (`AgentPolicy`, `sshSecrets.ts`).
 * - **Withheld.** An owner the policy withholds DevHub's keys from (an
 *   Agent without the grant, `AgentPolicy.withheld`, asked at each request)
 *   is never shown them: its requests go to the person's agent alone, and
 *   no reference is resolved for it (resolving one can make 1Password ask
 *   the person). Why is told once per connection (`hidden`), for the log.
 * - **`session-bind@openssh.com`** (OpenSSH 8.9 and later): ssh tells the
 *   agent the host key of the connection, the session id and the host's
 *   signature over it. The signature is checked; the bind is kept for the
 *   connection. A key with `hosts` signs only on a connection bound to a
 *   host key known_hosts holds for one of those names (`knownHosts.ts`),
 *   only data that begins with that session's id, and never on a forwarded
 *   connection (a bind with `is_forwarding`: a request from the far host).
 * - **Pass-through.** Every request for a key DevHub does not hold, and
 *   every message it does not answer itself (adding keys, locking, other
 *   extensions), goes to the person's own agent — the one the policy
 *   names for the connection (`AgentPolicy.upstream`): the `SSH_AUTH_SOCK`
 *   DevHub started with, or, for DevHub's own ssh on a connection bound to
 *   its host, `[ssh] agent` — over a connection of its own per client
 *   connection, chosen when it is first needed (after `session-bind`, which
 *   OpenSSH sends first), and its answer comes back as it is. On DevHub's
 *   own socket, `[ssh] agent` is asked only a listing, the bind and that
 *   session's login's signature, as DevHub's keys sign only that there. A listing is DevHub's keys and then the person's. With
 *   no agent of the person's, a listing is DevHub's keys alone and anything
 *   else fails.
 *
 * The protocol has no words for a refusal: a signature refused is
 * `SSH_AGENT_FAILURE`, and ssh says "agent refused operation". The words
 * are in `credentials-audit.jsonl` (`sshSecrets.ts`).
 */

import { chmodSync, mkdirSync, rmSync } from "node:fs";
import {
	createConnection,
	createServer,
	type Server,
	type Socket,
} from "node:net";

import { namesOfHostKey } from "./knownHosts.js";
import { blobType, verifySignature } from "./sshKeys.js";
import { WireReader, WireWriter } from "./sshWire.js";

export const AGENT_FAILURE = 5;
export const AGENT_SUCCESS = 6;
export const REQUEST_IDENTITIES = 11;
export const IDENTITIES_ANSWER = 12;
export const SIGN_REQUEST = 13;
export const SIGN_RESPONSE = 14;
export const EXTENSION = 27;
export const SESSION_BIND = "session-bind@openssh.com";

/** The longest message either side may send (OpenSSH's `AGENT_MAX_LEN`). */
const MAX_MESSAGE = 256 * 1024;

/**
 * Who a socket is for: DevHub's own ssh to `host` (the Workspace's host as
 * DevHub names it), or an Agent.
 */
export type AgentOwner =
	| { readonly kind: "devhub"; readonly host: string }
	| { readonly kind: "agent"; readonly agentId: string };

/** A connection's binding to a host, as `session-bind@openssh.com` said it. */
export interface Binding {
	readonly hostKey: Buffer;
	readonly sessionId: Buffer;
	readonly forwarding: boolean;
}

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
	 * `[ssh] agent`, chosen for DevHub's own ssh on a connection bound to
	 * its host: it signs only that session's login, and a socket that does
	 * not answer is said (`AgentPolicy.unreachable`). False: the
	 * `SSH_AUTH_SOCK` DevHub started with, as ever.
	 */
	readonly configured: boolean;
}

/** What the agent asks of DevHub: its keys, their public halves, a signature. */
export interface AgentPolicy {
	keys(): readonly AgentKey[];
	/**
	 * Why DevHub's keys are withheld from this connection of `owner`'s now,
	 * or undefined: they are its to see. Withheld: an Agent without the
	 * grant; on DevHub's own socket, a connection not bound (`binding`) to
	 * the socket's host, which may be any process of the person's. Asked at
	 * each request, before any key is read: a withheld connection's requests
	 * all go to the person's agent.
	 */
	withheld(owner: AgentOwner, binding: Binding | undefined): string | undefined;
	/**
	 * The key's public blob (resolving it if it was never seen), for
	 * `owner`'s request; undefined: it cannot be read now (the policy says
	 * why where it logs).
	 */
	publicBlob(owner: AgentOwner, key: AgentKey): Promise<Buffer | undefined>;
	/** The comment it is listed with, for `owner`: where a refusal known before is said. */
	comment(owner: AgentOwner, key: AgentKey): string;
	/**
	 * A signature of `data` with `key`, approved for `owner` as the policy
	 * says; `hosts` the names of `key.hosts` the bound host key is known
	 * for. Throws its refusal, which the agent logs as failure.
	 */
	sign(request: {
		readonly owner: AgentOwner;
		readonly key: AgentKey;
		readonly data: Buffer;
		readonly flags: number;
		readonly binding: Binding | undefined;
		/** The names the bound host is, among the key's `hosts` (all of them when it has none). */
		readonly hosts: readonly string[];
	}): Promise<Buffer>;
	/**
	 * The person's agent, where `owner`'s requests for other keys go on a
	 * connection bound as `binding` says (undefined: not bound when it was
	 * first needed); undefined: none.
	 */
	upstream(
		owner: AgentOwner,
		binding: Binding | undefined,
	): UpstreamChoice | undefined;
	/** `[ssh] agent` at `path` did not answer `owner`'s connection: `why`, as the socket said it. */
	unreachable?(owner: AgentOwner, path: string, why: string): void;
	/** The known_hosts files to read (tests give their own). */
	knownHostsFiles?(): readonly string[];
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
				this.#unreachable(choice.path, failure.message);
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
	#binding: Binding | undefined;
	#queue: Promise<void> = Promise.resolve();
	/** Whether this connection was told why DevHub's keys are withheld. */
	#told = false;

	constructor(agent: SshAgent, owner: AgentOwner, socket: Socket) {
		this.#agent = agent;
		this.#owner = owner;
		this.#upstream = new Upstream(
			() => agent.policy.upstream(owner, this.#binding),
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
				this.#queue = this.#queue.then(async () => {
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
		const type = message[0];
		if (type === REQUEST_IDENTITIES) return this.#identities();
		if (type === SIGN_REQUEST) return this.#sign(message);
		if (type === EXTENSION) {
			const reader = new WireReader(message.subarray(1));
			if (reader.text() === SESSION_BIND) return this.#bind(message, reader);
		}
		// `[ssh] agent` on DevHub's own socket is asked a listing, a login's
		// signature and the bind, nothing else (adding or removing keys,
		// locking, other extensions).
		if (this.#upstream.choice()?.configured === true) {
			this.#agent.refused?.(
				this.#owner,
				{ ref: "[ssh] agent", hosts: [] },
				`DevHub 自身の ssh 用のソケットでは、[ssh] agent のエージェントに鍵の一覧とこの接続のログインの署名だけを頼み、ほかの頼み (種類 ${String(type)}: 鍵の追加や削除、ロック、ほかの拡張) は渡しません。`,
			);
			return FAILURE;
		}
		return (await this.#upstream.ask(message)) ?? FAILURE;
	}

	/**
	 * DevHub's keys this connection may see now: none while the policy
	 * withholds them (said once per connection), and then nothing of
	 * DevHub's is read.
	 */
	#keys(): readonly AgentKey[] {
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
		const binding = this.#binding;
		if (binding === undefined || binding.forwarding) return undefined;
		const named = namesOfHostKey(
			binding.hostKey,
			key.hosts,
			this.#agent.policy.knownHostsFiles?.(),
		);
		return named.length === 0 ? undefined : named;
	}

	async #identities(): Promise<Buffer> {
		const policy = this.#agent.policy;
		const listed: { blob: Buffer; comment: string }[] = [];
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
				const blob = await policy.publicBlob(this.#owner, key);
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
					if (!listed.some((one) => one.blob.equals(blob)))
						listed.push({ blob, comment });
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
			const held = await policy.publicBlob(this.#owner, key);
			if (held === undefined || !held.equals(blob)) continue;
			if (forwarded) {
				this.#agent.refused?.(
					this.#owner,
					key,
					"転送されたエージェントの接続 (ForwardAgent の先のホスト) からの頼みには、DevHub の鍵では署名しません。",
				);
				return FAILURE;
			}
			const hosts = this.#hostsOf(key);
			if (hosts === undefined) {
				this.#agent.refused?.(
					this.#owner,
					key,
					`鍵 ${key.ref} は ${key.hosts.join("、")} だけに使う設定 ([[ssh.keys]] hosts) で、この接続の相手は${this.#binding === undefined ? "分からない (ssh が接続先を知らせていない。OpenSSH 8.9 より前の ssh か、ssh 以外のプログラム)" : "そのどれでもない (known_hosts にあるそのホストの鍵と、接続先のホスト鍵が合わない)"}ため、署名をしませんでした。このホストに使う必要があるなら、マスターに hosts へ加えてもらうよう頼んでください。`,
				);
				return FAILURE;
			}
			// A key for some hosts, and any key on DevHub's own socket, signs
			// only this session's authentication: what it was bound for.
			if (key.hosts.length > 0 || this.#owner.kind === "devhub") {
				const sessionId = this.#binding?.sessionId;
				const prefix =
					sessionId === undefined
						? undefined
						: new WireWriter().string(sessionId).bytes();
				if (
					prefix === undefined ||
					!data.subarray(0, prefix.length).equals(prefix)
				) {
					this.#agent.refused?.(
						this.#owner,
						key,
						key.hosts.length > 0
							? `鍵 ${key.ref} は hosts を限った鍵なので、この接続のログイン以外のものには署名しません。`
							: `DevHub 自身の ssh 用のソケットでは、接続先 (${this.#owner.kind === "devhub" ? this.#owner.host : ""}) へのこの接続のログイン以外のものには、鍵 ${key.ref} で署名しません。`,
					);
					return FAILURE;
				}
			}
			const signature = await policy.sign({
				owner: this.#owner,
				key,
				data,
				flags,
				binding: this.#binding,
				hosts,
			});
			return new WireWriter().byte(SIGN_RESPONSE).string(signature).bytes();
		}
		// `[ssh] agent` on DevHub's own socket: only this session's login,
		// as DevHub's own keys there.
		if (this.#upstream.choice()?.configured === true) {
			const sessionId = this.#binding?.sessionId;
			const prefix =
				sessionId === undefined
					? undefined
					: new WireWriter().string(sessionId).bytes();
			if (
				prefix === undefined ||
				!data.subarray(0, prefix.length).equals(prefix)
			) {
				this.#agent.refused?.(
					this.#owner,
					{ ref: "[ssh] agent", hosts: [] },
					`DevHub 自身の ssh 用のソケットでは、接続先 (${this.#owner.kind === "devhub" ? this.#owner.host : ""}) へのこの接続のログイン以外のものを、[ssh] agent のエージェントに署名させません。`,
				);
				return FAILURE;
			}
		}
		return (await this.#upstream.ask(message)) ?? FAILURE;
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
		// A connection is bound once to a host; a later bind is a hop
		// forwarded on (`is_forwarding`), never a different host instead.
		if (
			this.#binding !== undefined &&
			!forwarding &&
			!this.#binding.sessionId.equals(sessionId)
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
		const directory = path.slice(0, path.lastIndexOf("/"));
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		chmodSync(directory, 0o700);
		rmSync(path, { force: true });
		const server = createServer((socket) => {
			new Connection(this, owner, socket);
		});
		server.on("error", (failure) => {
			console.error(
				`[devhub] DevHub's SSH agent at ${path} stopped: ${failure.message}`,
			);
			this.#servers.delete(path);
		});
		server.listen(path, () => {
			try {
				chmodSync(path, 0o600);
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
