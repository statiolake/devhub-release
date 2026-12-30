/**
 * DevHub's own SSH agent, in main (`docs/secrets.md`, "SSH";
 * `docs/decisions/secrets.md`, record 2): the agent protocol
 * (draft-miller-ssh-agent) on a Unix socket per caller, so that the agent knows
 * who asks. It signs and hands nothing out; whether a signature is made, and
 * how it is approved, is the policy's (`sshSecrets.ts`).
 *
 * The protocol has no words for a refusal: a signature refused is
 * `SSH_AGENT_FAILURE`, and ssh says "agent refused operation". The words are in
 * `credentials-audit.jsonl`.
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

export const THEIR_AGENT = "マスター自身の ssh-agent";

export const UNBOUND_BY = "OpenSSH 8.9 より前の ssh か、ssh 以外のプログラム";
export const UNBOUND_HOST = `分からない (ssh が接続先を知らせていない: ${UNBOUND_BY})`;

export const FORWARDED_AGENT =
	"転送されたエージェントの接続 (ForwardAgent の先のホスト)";

const otherAsked = (type: number): string =>
	`ほかの頼み (種類 ${String(type)}: 鍵の追加や削除、ロック、ほかの拡張) は渡しません。`;

/** OpenSSH's `AGENT_MAX_LEN`. */
const MAX_MESSAGE = 256 * 1024;

/** `host` is the Workspace's, as DevHub names it. */
export type AgentOwner =
	| { readonly kind: "devhub"; readonly host: string }
	| { readonly kind: "agent"; readonly agentId: AgentId };

export interface AgentKey {
	/**
	 * The entry's `key` reference or `file` path: its name in the log and the
	 * approval.
	 */
	readonly ref: string;
	/** The only names it signs for; empty: any. */
	readonly hosts: readonly string[];
}

export interface UpstreamChoice {
	readonly path: string;
	/**
	 * The host's own `IdentityAgent`, said where it does not answer; false: the
	 * `SSH_AUTH_SOCK` DevHub started with.
	 */
	readonly configured: boolean;
}

/** `proven` false: whose process it is could not be told. */
export type Admission =
	| { readonly kind: "admitted"; readonly proven: boolean }
	/** Not the owner's, on DevHub's own socket (`#vouched`). */
	| { readonly kind: "foreign" }
	/** Not the owner's, on an Agent's socket: nothing is answered. */
	| { readonly kind: "refused" };

export interface SignatureAsk {
	readonly owner: AgentOwner;
	/** The key's public half. */
	readonly blob: Buffer;
	readonly signedFor: SignedFor;
	readonly proven: boolean;
}

export interface AgentPolicy {
	/** Asked once per connection. A refusal is the policy's to log. */
	admit(owner: AgentOwner, socket: Socket, path: string): Promise<Admission>;
	keys(): readonly AgentKey[];
	/**
	 * Why DevHub's keys are withheld from this connection now; undefined: they
	 * are its to see. Asked at each request, before any key is read.
	 */
	withheld(
		owner: AgentOwner,
		binding: SessionBinding | undefined,
	): string | undefined;
	/** Undefined: it cannot be read now. */
	publicBlob(owner: AgentOwner, key: AgentKey): Promise<Buffer | undefined>;
	/**
	 * Where a refusal known before is said: ssh prints a key's comment when its
	 * signature is refused.
	 */
	comment(owner: AgentOwner, key: AgentKey): string;
	theirComment(owner: AgentOwner, comment: string): string;
	/**
	 * Resolves when it may be passed on, throws its refusal. `comment`: `""` for
	 * a key not listed on this connection.
	 */
	signTheirs(
		request: SignatureAsk & {
			readonly owner: AgentOwner & { readonly kind: "agent" };
			readonly comment: string;
		},
	): Promise<void>;
	sign(
		request: SignatureAsk & {
			readonly key: AgentKey;
			readonly data: Buffer;
			readonly flags: number;
			/**
			 * The names the bound host is, among the key's `hosts`; empty for a key
			 * without any.
			 */
			readonly hosts: readonly string[];
		},
	): Promise<Buffer>;
	readonly upstream: OwnHosts["upstreamOf"];
	/** `why`, as the socket said it. */
	unreachable?(owner: AgentOwner, path: string, why: string): void;
	readonly boundTo: OwnHosts["boundTo"];
}

export function frame(payload: Buffer): Buffer {
	const head = Buffer.alloc(4);
	head.writeUInt32BE(payload.length, 0);
	return Buffer.concat([head, payload]);
}

const FAILURE = Buffer.from([AGENT_FAILURE]);
const SUCCESS = Buffer.from([AGENT_SUCCESS]);

const exceptThisLogin = (host: string): string =>
	`DevHub 自身の ssh 用のソケットでは、接続先 (${host}) へのこの接続のログイン以外のもの`;

export class Frames {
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

	/**
	 * Chosen once, when first needed: after `session-bind`, which OpenSSH sends
	 * first, so that the choice knows the host.
	 */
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

class Connection {
	readonly #agent: SshAgent;
	readonly #owner: AgentOwner;
	readonly #upstream: Upstream;
	readonly #frames = new Frames();
	#binding: SessionBinding | undefined;
	/** Its requests, one after another, after its admission. */
	readonly #inTurn = oneAtATime();
	/** Whether the log was told why DevHub's keys are withheld. */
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
	/** Refused until `admit` says otherwise. */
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
		if (this.#admission.kind === "refused") return FAILURE;
		const type = message[0];
		if (type === REQUEST_IDENTITIES) return this.#identities();
		if (type === SIGN_REQUEST) return this.#sign(message);
		if (type === EXTENSION) {
			const reader = new WireReader(message.subarray(1));
			if (reader.text() === SESSION_BIND) return this.#bind(message, reader);
		}
		if (this.#owner.kind === "agent") {
			return this.#theirsRefused(
				`エージェントの ssh 用のソケットでは、マスター自身の ssh-agent に鍵の一覧と承認された署名だけを頼み、${otherAsked(type)}ssh のログインにはどれも要りません。`,
			);
		}
		if (this.#upstream.choice()?.configured === true) {
			return this.#theirsRefused(
				`DevHub 自身の ssh 用のソケットでは、ssh_config の IdentityAgent のエージェントに鍵の一覧とこの接続のログインの署名だけを頼み、${otherAsked(type)}`,
			);
		}
		return this.#askTheirs(message);
	}

	async #askTheirs(message: Buffer): Promise<Buffer> {
		return (await this.#upstream.ask(message)) ?? FAILURE;
	}

	#theirsRefused(why: string): Buffer {
		this.#agent.refused?.(this.#owner, { ref: THEIR_AGENT, hosts: [] }, why);
		return FAILURE;
	}

	/**
	 * None for a `foreign` connection: its binding, real or not, is no word of
	 * DevHub's ssh.
	 */
	#vouched(): SessionBinding | undefined {
		return this.#admission.kind === "foreign" ? undefined : this.#binding;
	}

	get #forwarded(): boolean {
		return this.#binding?.forwarding === true;
	}

	/**
	 * None while they are withheld, and then nothing of DevHub's is read. Why a
	 * connection is `foreign` was said at `admit`.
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

	/** Undefined: the key is not for this connection's host. */
	#hostsOf(key: AgentKey): readonly string[] | undefined {
		if (key.hosts.length === 0) return [];
		const named = this.#agent.policy.boundTo(
			this.#owner,
			this.#binding,
			key.hosts,
		);
		return named.length === 0 ? undefined : named;
	}

	async #publicBlob(key: AgentKey): Promise<Buffer | undefined> {
		if (this.#unread.has(key.ref)) return undefined;
		const blob = await this.#agent.policy.publicBlob(this.#owner, key);
		if (blob === undefined) this.#unread.add(key.ref);
		return blob;
	}

	async #identities(): Promise<Buffer> {
		const policy = this.#agent.policy;
		const listed: Pick<HeldKey, "blob" | "comment">[] = [];
		if (!this.#forwarded)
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

		for (const key of this.#keys()) {
			const held = await this.#publicBlob(key);
			if (held === undefined || !held.equals(blob)) continue;
			if (this.#forwarded) {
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
						? `${exceptThisLogin(this.#owner.host)}には、鍵 ${key.ref} で署名しません。`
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
		// The policy's word first, then the person's agent's own.
		if (this.#owner.kind === "agent") {
			await policy.signTheirs({
				owner: this.#owner,
				blob,
				comment: this.#theirs.get(blob.toString("base64")) ?? "",
				signedFor: what,
				proven: this.#proven(),
			});
			return this.#askTheirs(message);
		}
		if (this.#upstream.choice()?.configured === true && what.kind !== "login") {
			return this.#theirsRefused(
				`${exceptThisLogin(this.#owner.host)}を、ssh_config の IdentityAgent のエージェントに署名させません。`,
			);
		}
		return this.#askTheirs(message);
	}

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
			forwarding: forwarding || this.#forwarded,
		};
		// The person's agent learns it too, and keeps its own rules.
		await this.#upstream.ask(message);
		return SUCCESS;
	}
}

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
	 * Returns at once; the listener is up before any ssh the caller starts can
	 * connect (both run on main's loop after this).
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

	listening(path: string): boolean {
		return this.#servers.has(path);
	}

	close(path: string): void {
		const server = this.#servers.get(path);
		if (server === undefined) return;
		this.#servers.delete(path);
		server.close();
		rmSync(path, { force: true });
	}

	closeAll(): void {
		for (const path of [...this.#servers.keys()]) this.close(path);
	}
}
