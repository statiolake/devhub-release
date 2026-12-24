/**
 * `SshSecrets` with a person, a store and Agents that are not real, and an
 * ssh client's half of the agent protocol.
 */

import { type AskpassCaller, SshSecrets } from "./sshSecrets.js";
import { type Questions } from "../../questions/questions.js";
import { questionsFor } from "../../questions/questions.testKit.js";
import {
	type CredentialQuestion,
	CredentialRefused,
	Credentials,
} from "../credentials.js";
import type { SshKeyEntry } from "../../../model/configTables/ssh.js";
import type { AgentGrant } from "../../../model/grants.js";
import type { Refusal } from "../../../model/refusal.js";
import { AuditLog } from "../../browser/audit.js";
import type { PeerAnswer, PeerRoots } from "./sshPeer.js";
import { LoginBook } from "../logins.js";
import { PassphraseBook } from "./passphrases.js";
import { person, type PersonAnswer } from "../person.testKit.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { generateKeyPairSync } from "node:crypto";
import { type HeldKey, opensshKeyText, parsePrivateKey } from "./sshKeys.js";
import { SecretResolver } from "../resolver.js";
import type { DevhubRef } from "../../../model/secretRef.js";
import { OpSource } from "../sources/op.js";
import {
	createConnection,
	createServer,
	type Server,
	type Socket,
} from "node:net";
import { afterEach, expect } from "vitest";
import {
	EXTENSION,
	IDENTITIES_ANSWER,
	REQUEST_IDENTITIES,
	SESSION_BIND,
	SIGN_REQUEST,
	SIGN_RESPONSE,
} from "./sshAgent.js";
import { WireReader, WireWriter } from "./sshWire.js";

/** Test values: no secret. */
export const VALUE = "value-for-tests-only";

export const PASSPHRASE = "passphrase-for-tests-only";

/** What the person types at a question, and a second login's password. */
export const TYPED = "typed-for-tests-only";

export const SECOND = "second-for-tests-only";

export const KEY_FILE = "/home/user/.ssh/id_ed25519";

export interface Fake {
	readonly ssh: SshSecrets;
	readonly register: Questions;
	readonly questions: CredentialQuestion[];
	/** Each reference resolved from the store, in order. */
	readonly resolved: string[];
	keys: SshKeyEntry[];
	sources: string[];
	grants: AgentGrant[];
	readonly directory: string;
	/** `SSH_AUTH_SOCK` as DevHub started. */
	upstream: string | undefined;
	/** The host's `IdentityAgent`, as `ssh -G` prints it. */
	agentSocket: string | undefined;
	/** DevHub's launch environment, for an `IdentityAgent $NAME`. */
	variables: Record<string, string>;
	/** `credentials-audit.jsonl`, in memory. */
	readonly audit: AuditLog;
	/** Where a socket owner's processes start (`SshSecretsPorts.root`). */
	root: PeerRoots;
	/** What the peer check says of every connection (`SshSecretsPorts.peer`). */
	peer: PeerAnswer;
	/** The roots each peer check was given. */
	readonly peerRoots: (readonly number[])[];
	/** Each time an Agent was given no socket (`withheld`). */
	readonly withheld: Refusal[];
	/** Each typed password DevHub was told to remember (`keepLogin`). */
	readonly kept: {
		namespace: string;
		origin: string;
		user: string;
		password: string;
	}[];
	readonly book: LoginBook;
	readonly credentials: Credentials;
	/** The passphrases DevHub remembers, in `store`. */
	readonly passphrases: PassphraseBook;
	/** DevHub's store: each reference and its value. */
	readonly store: Record<string, string>;
}

export const made: SshSecrets[] = [];

export function setup(
	options: {
		answer?: PersonAnswer | ((question: CredentialQuestion) => PersonAnswer);
		rememberUntilQuit?: string[];
		/** `[secrets] for_agents`. */
		forAgents?: string[];
		home?: string;
		/** The known_hosts file's text. */
		knownHosts?: string;
		/** Whether a passphrase can be remembered (`passphrases.ts`). */
		remembers?: boolean;
		/** Why no socket can be made (`SshSecretsPorts.noSockets`). */
		noSockets?: Refusal;
	} = {},
): Fake {
	const directory = mkdtempSync(join(tmpdir(), "devhub-ssh-secrets-"));
	const knownHosts = join(directory, "known_hosts");
	writeFileSync(knownHosts, options.knownHosts ?? "");
	const { privateKey } = generateKeyPairSync("ed25519");
	const resolved: string[] = [];
	const values: Record<string, string> = {
		"devhub://web/build": VALUE,
		"devhub://web/build-2": SECOND,
		"devhub://ssh/key-pass": PASSPHRASE,
		"devhub://ssh/deploy": opensshKeyText(privateKey, "deploy"),
	};
	const passphrases = new PassphraseBook(
		join(directory, "ssh-passphrases.json"),
		{
			set: (ref, value) => {
				values[ref.uri] = value;
				return Promise.resolve();
			},
			delete: (ref) => {
				const there = ref.uri in values;
				delete values[ref.uri];
				return Promise.resolve(there);
			},
		},
	);
	const resolver = new SecretResolver({
		store: {
			label: "file",
			get: (ref: DevhubRef) => {
				resolved.push(ref.uri);
				return Promise.resolve(values[ref.uri]);
			},
			whyAbsent: () => Promise.resolve(undefined),
			has: (ref: DevhubRef) => Promise.resolve(ref.uri in values),
		},
		rememberUntilQuit: () => options.rememberUntilQuit ?? [],
		op: new OpSource({
			program: () =>
				Promise.resolve({
					kind: "unavailable",
					configured: "op",
					lookup: { kind: "path", directories: [] },
				}),
		}),
	});
	const book = new LoginBook(join(directory, "logins.json"));
	book.add({
		ref: "devhub://web/build",
		origins: ["ssh://build.example.com"],
		user: "alice",
		hints: [],
	});
	const questions: CredentialQuestion[] = [];
	const audit = new AuditLog(undefined);
	const register = questionsFor().questions;
	const credentials = new Credentials({
		questions: register,
		book,
		resolver,
		sources: () => fake.sources,
		forAgents: () => options.forAgents ?? [],
		approver: {
			touchId: () => false,
			promptTouchId: () => Promise.resolve(true),
		},
		audit,
	});
	person(register, credentials, questions, (question) =>
		typeof options.answer === "function"
			? options.answer(question)
			: (options.answer ?? "1"),
	);
	const fake: Fake = {
		ssh: undefined as unknown as SshSecrets,
		register,
		questions,
		resolved,
		keys: [],
		sources: ["devhub://web"],
		grants: ["ssh"],
		directory,
		upstream: undefined,
		agentSocket: undefined,
		variables: {},
		audit,
		root: { kind: "pids", pids: [4242] },
		peer: { kind: "within", root: 4242, pid: 4343, command: "ssh" },
		peerRoots: [],
		withheld: [],
		kept: [],
		book,
		credentials,
		passphrases,
		store: values,
	};
	const ssh = new SshSecrets({
		credentials,
		keys: () => fake.keys,
		sources: () => fake.sources,
		grants: () => fake.grants,
		toggle: (grant) => `toggle ${grant}`,
		agent: (agentId) =>
			agentId === "agent-1"
				? { name: "agent-1", workspaceId: "w1" }
				: undefined,
		upstream: () => fake.upstream,
		launchVariable: (name) => fake.variables[name],
		root: () => Promise.resolve(fake.root),
		// As `readPeer`: the peer first, then the root it must descend from.
		peer: async (_socket, root) => {
			const owner = await root();
			if (owner.kind === "unknown")
				return { kind: "unknown", reason: owner.reason };
			if (owner.kind === "none")
				return {
					kind: "outside",
					pid: 4343,
					command: "ssh",
					none: owner.reason,
				};
			fake.peerRoots.push(owner.pids);
			return fake.peer;
		},
		directory: join(directory, "agent"),
		noSockets: options.noSockets,
		withheld: (why) => {
			fake.withheld.push(why);
		},
		devhub: "/opt/devhub/bin/devhub",
		controlSocket: join(directory, "control.sock"),
		home: options.home ?? "/home/user",
		knownHostsFiles: () => [knownHosts],
		keepLogin: (namespace, origin, user, password) => {
			fake.kept.push({
				namespace,
				origin,
				user,
				password: password.reveal("ssh"),
			});
			return Promise.resolve(`devhub://${namespace}/kept`);
		},
		...(options.remembers === true ? { passphrases } : {}),
	});
	made.push(ssh);
	(fake as { ssh: SshSecrets }).ssh = ssh;
	return fake;
}

export const AGENT: AskpassCaller = {
	kind: "agent",
	agentId: "agent-1",
	agentName: "agent-1",
	workspaceId: "w1",
};

/** A key file with a passphrase, and what ssh asks for it; the person types `typed`. */
export function locked(options: { remember: boolean; typed?: string }) {
	const home = mkdtempSync(join(tmpdir(), "devhub-ssh-home-"));
	const path = join(home, "id_ed25519");
	const { privateKey } = generateKeyPairSync("ed25519");
	const text = opensshKeyText(privateKey, "laptop", PASSPHRASE);
	writeFileSync(path, text, { mode: 0o600 });
	const fake = setup({
		home,
		remembers: true,
		answer: (question) => ({
			word: question.card.input!.row,
			text: options.typed ?? PASSPHRASE,
			remember: options.remember,
		}),
	});
	return {
		fake,
		path,
		prompt: `Enter passphrase for key '${path}': `,
		blob: parsePrivateKey(text, PASSPHRASE).blob,
	};
}

/** One message of the agent protocol as its other side sends it: its length, then it. */
function framed(message: Buffer): Buffer {
	const head = Buffer.alloc(4);
	head.writeUInt32BE(message.length, 0);
	return Buffer.concat([head, message]);
}

/** Each whole message that arrives on `socket`. */
function onMessages(socket: Socket, heard: (message: Buffer) => void): void {
	let buffered = Buffer.alloc(0);
	socket.on("data", (chunk: Buffer) => {
		buffered = Buffer.concat([buffered, chunk]);
		while (
			buffered.length >= 4 &&
			buffered.length >= 4 + buffered.readUInt32BE(0)
		) {
			const end = 4 + buffered.readUInt32BE(0);
			const message = buffered.subarray(4, end);
			buffered = buffered.subarray(end);
			heard(message);
		}
	});
}

/** The comments of the keys an agent socket lists, asked once. */
export async function listing(path: string): Promise<string[]> {
	for (let tries = 0; ; tries += 1) {
		try {
			return await new Promise<string[]>((resolve, reject) => {
				const socket = createConnection(path);
				socket.once("error", reject);
				onMessages(socket, (answer) => {
					socket.destroy();
					expect(answer[0]).toBe(IDENTITIES_ANSWER);
					const reader = new WireReader(answer.subarray(1));
					const count = reader.uint32();
					resolve(
						Array.from({ length: count }, () => {
							reader.string();
							return reader.text();
						}),
					);
				});
				socket.once("connect", () => {
					socket.write(framed(Buffer.from([REQUEST_IDENTITIES])));
				});
			});
		} catch (failure: unknown) {
			if (tries > 50) throw failure;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	}
}

/** A host's key, made when the test runs. */
export function hostKey(): HeldKey {
	const { privateKey } = generateKeyPairSync("ed25519");
	return parsePrivateKey(opensshKeyText(privateKey, "host"), undefined);
}

/** A known_hosts line for `name` with `host`'s key. */
export function knownLine(name: string, host: HeldKey): string {
	return `${name} ssh-ed25519 ${host.blob.toString("base64")}\n`;
}

/** A client of an agent socket: one request, one answer, in order. */
export async function session(path: string) {
	let socket: ReturnType<typeof createConnection> | undefined;
	for (let tries = 0; socket === undefined; tries += 1) {
		try {
			socket = await new Promise((resolve, reject) => {
				const one = createConnection(path);
				one.once("connect", () => resolve(one));
				one.once("error", reject);
			});
		} catch (failure: unknown) {
			if (tries > 50) throw failure;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	}
	const connected = socket;
	const waiting: ((answer: Buffer) => void)[] = [];
	onMessages(connected, (message) => {
		waiting.shift()?.(message);
	});
	const ask = (payload: Buffer): Promise<Buffer> =>
		new Promise((resolve) => {
			waiting.push(resolve);
			connected.write(framed(payload));
		});
	return {
		/** `session-bind@openssh.com` to `host`, for `sessionId`; `forwarding`: from the far host of `ssh -A`. */
		bind: (host: HeldKey, sessionId: Buffer, forwarding = false) =>
			ask(
				new WireWriter()
					.byte(EXTENSION)
					.string(SESSION_BIND)
					.string(host.blob)
					.string(sessionId)
					.string(host.sign(sessionId, 0))
					.boolean(forwarding)
					.bytes(),
			),
		/** The listed keys' blobs and comments. */
		async list(): Promise<{ blob: Buffer; comment: string }[]> {
			const answer = await ask(Buffer.from([REQUEST_IDENTITIES]));
			expect(answer[0]).toBe(IDENTITIES_ANSWER);
			const reader = new WireReader(answer.subarray(1));
			return Array.from({ length: reader.uint32() }, () => ({
				blob: reader.string(),
				comment: reader.text(),
			}));
		},
		/** The answer's type to a signature of `data` with `blob`. */
		async sign(blob: Buffer, data: Buffer): Promise<number | undefined> {
			const answer = await ask(
				new WireWriter()
					.byte(SIGN_REQUEST)
					.string(blob)
					.string(data)
					.uint32(0)
					.bytes(),
			);
			return answer[0];
		},
		/** Any other message, as it is: the answer whole. */
		raw: (payload: Buffer) => ask(payload),
		close: () => connected.destroy(),
	};
}

/**
 * The data of a login with the key `blob` in the session `sessionId`, as ssh
 * asks it signed; naming the host's key too, with `hostKey`.
 */
export function loginData(
	sessionId: Buffer,
	blob: Buffer,
	hostKey?: Buffer,
): Buffer {
	const login = new WireWriter()
		.string(sessionId)
		.byte(50)
		.string("alice")
		.string("ssh-connection")
		.string(
			hostKey === undefined
				? "publickey"
				: "publickey-hostbound-v00@openssh.com",
		)
		.boolean(true)
		.string("ssh-ed25519")
		.string(blob);
	return (hostKey === undefined ? login : login.string(hostKey)).bytes();
}

export async function refusal(run: Promise<unknown>): Promise<string> {
	try {
		await run;
	} catch (failure: unknown) {
		if (failure instanceof CredentialRefused) return failure.message;
		throw failure;
	}
	throw new Error("not refused");
}

/**
 * A person's own ssh-agent at `path`: it lists one key under `comment`,
 * signs whatever it is asked, and records each request's type.
 */
export function personAgent(path: string, comment: string) {
	const host = hostKey();
	const requests: number[] = [];
	const server: Server = createServer((socket) => {
		onMessages(socket, (message) => {
			const type = message[0]!;
			requests.push(type);
			const answer =
				type === REQUEST_IDENTITIES
					? new WireWriter()
							.byte(IDENTITIES_ANSWER)
							.uint32(1)
							.string(host.blob)
							.string(comment)
							.bytes()
					: type === SIGN_REQUEST
						? new WireWriter()
								.byte(SIGN_RESPONSE)
								.string(Buffer.from("signature"))
								.bytes()
						: Buffer.from([6]);
			socket.write(framed(answer));
		});
	});
	server.listen(path);
	servers.push(server);
	return { blob: host.blob, requests };
}

export const servers: Server[] = [];

/** What a test made (directories, sockets) goes after each, for the file that calls this. */
export function tidyAfterEach(): void {
	afterEach(() => {
		for (const one of made.splice(0)) one.close();
	});
	afterEach(() => {
		for (const one of servers.splice(0)) one.close();
	});
}
