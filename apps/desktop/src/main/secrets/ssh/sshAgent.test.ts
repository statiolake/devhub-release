import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	AGENT_FAILURE,
	EXTENSION,
	IDENTITIES_ANSWER,
	REQUEST_IDENTITIES,
	SESSION_BIND,
	SIGN_REQUEST,
	SIGN_RESPONSE,
	SshAgent,
	type Admission,
	type AgentKey,
	type AgentOwner,
	type AgentPolicy,
} from "./sshAgent.js";
import {
	opensshKeyText,
	parsePrivateKey,
	verifySignature,
	type HeldKey,
} from "./sshKeys.js";
import { WireReader, WireWriter } from "./sshWire.js";
import { namesOfHostKey } from "./knownHosts.js";
import { loginData } from "./sshSecrets.testKit.js";

/** Every key is made when the test runs. */
function newKey(comment: string): HeldKey {
	const { privateKey } = generateKeyPairSync("ed25519");
	return parsePrivateKey(opensshKeyText(privateKey, comment), undefined);
}

function frame(payload: Buffer): Buffer {
	const head = Buffer.alloc(4);
	head.writeUInt32BE(payload.length, 0);
	return Buffer.concat([head, payload]);
}

/** A client of the agent protocol: one request, one answer, in order. */
async function client(path: string) {
	const socket = createConnection(path);
	await new Promise<void>((resolve, reject) => {
		socket.once("connect", resolve);
		socket.once("error", reject);
	});
	let buffered = Buffer.alloc(0);
	const waiting: ((answer: Buffer) => void)[] = [];
	socket.on("data", (chunk: Buffer) => {
		buffered = Buffer.concat([buffered, chunk]);
		while (
			buffered.length >= 4 &&
			buffered.length >= 4 + buffered.readUInt32BE(0)
		) {
			const length = buffered.readUInt32BE(0);
			const message = buffered.subarray(4, 4 + length);
			buffered = buffered.subarray(4 + length);
			waiting.shift()?.(message);
		}
	});
	return {
		ask(payload: Buffer): Promise<Buffer> {
			return new Promise((resolve) => {
				waiting.push(resolve);
				socket.write(frame(payload));
			});
		},
		close() {
			socket.destroy();
		},
	};
}

function identities(answer: Buffer): { blob: Buffer; comment: string }[] {
	expect(answer[0]).toBe(IDENTITIES_ANSWER);
	const reader = new WireReader(answer.subarray(1));
	const count = reader.uint32();
	return Array.from({ length: count }, () => ({
		blob: reader.string(),
		comment: reader.text(),
	}));
}

function signRequest(blob: Buffer, data: Buffer): Buffer {
	return new WireWriter()
		.byte(SIGN_REQUEST)
		.string(blob)
		.string(data)
		.uint32(0)
		.bytes();
}

function bind(host: HeldKey, sessionId: Buffer, forwarding = false): Buffer {
	return new WireWriter()
		.byte(EXTENSION)
		.string(SESSION_BIND)
		.string(host.blob)
		.string(sessionId)
		.string(host.sign(sessionId, 0))
		.boolean(forwarding)
		.bytes();
}

const servers: Server[] = [];
const agents: SshAgent[] = [];
afterEach(() => {
	for (const agent of agents.splice(0)) agent.closeAll();
	for (const server of servers.splice(0)) server.close();
});

interface Setup {
	readonly path: string;
	readonly key: HeldKey;
	readonly signed: {
		owner: AgentOwner;
		hosts: readonly string[];
		proven: boolean;
	}[];
	readonly refused: string[];
	readonly directory: string;
	/** How many times a key's public half was read (a reference resolved). */
	readonly reads: { count: number };
	/** Why the keys are withheld now; undefined: they are shown. */
	withheld: string | undefined;
	readonly hidden: string[];
	/** Whether each `withheld` question came with a binding. */
	readonly asked: boolean[];
	/** Each choice of upstream: whose, and whether the connection was bound by then. */
	readonly upstreamAsked: { owner: AgentOwner; bound: boolean }[];
	/** Each `unreachable` report. */
	readonly unreachable: string[];
	/** What `admit` says of each connection from now on. */
	admission: Admission;
	/** The socket path of each connection `admit` was asked about. */
	readonly admitted: string[];
	/** Each signature of the person's agent's key the policy was asked to allow. */
	readonly theirs: { comment: string; signedFor: string }[];
	/** Whether the policy refuses those from now on. */
	theirsRefused: boolean;
}

function setup(
	hosts: readonly string[],
	options: {
		upstream?: string;
		/** The upstream is the host's `IdentityAgent`, chosen for DevHub's own ssh. */
		configured?: boolean;
		knownHosts?: string;
		owner?: AgentOwner;
	} = {},
): Setup {
	const directory = mkdtempSync(join(tmpdir(), "devhub-agent-"));
	const key = newKey("devhub");
	const signed: Setup["signed"] = [];
	const refused: string[] = [];
	const known = join(directory, "known_hosts");
	writeFileSync(known, options.knownHosts ?? "");
	const entry: AgentKey = { ref: "devhub://ssh/deploy", hosts };
	const reads = { count: 0 };
	const hidden: string[] = [];
	const asked: boolean[] = [];
	const policy: AgentPolicy = {
		admit: (_owner, _socket, at) => {
			made.admitted.push(at);
			return Promise.resolve(made.admission);
		},
		keys: () => [entry],
		withheld: (_owner, binding) => {
			asked.push(binding !== undefined);
			return made.withheld;
		},
		publicBlob: () => {
			reads.count += 1;
			return Promise.resolve(key.blob);
		},
		comment: () => "devhub://ssh/deploy (DevHub)",
		theirComment: (_owner, comment) => comment,
		signTheirs: (request) => {
			made.theirs.push({
				comment: request.comment,
				signedFor: request.signedFor.kind,
			});
			return made.theirsRefused
				? Promise.reject(new Error("refused"))
				: Promise.resolve();
		},
		sign: (request) => {
			signed.push({
				owner: request.owner,
				hosts: request.hosts,
				proven: request.proven,
			});
			return Promise.resolve(key.sign(request.data, request.flags));
		},
		upstream: (owner, binding) => {
			made.upstreamAsked.push({ owner, bound: binding !== undefined });
			return options.upstream === undefined
				? undefined
				: { path: options.upstream, configured: options.configured === true };
		},
		unreachable: (_owner, path, why) => {
			made.unreachable.push(`${path}: ${why}`);
		},
		boundTo: (_owner, binding, names) =>
			binding === undefined || binding.forwarding
				? []
				: namesOfHostKey(binding.hostKey, [known], names),
	};
	const agent = new SshAgent(
		policy,
		(_owner, _key, why) => refused.push(why),
		(_owner, why) => hidden.push(why),
	);
	agents.push(agent);
	const path = join(directory, "a.sock");
	agent.listen(path, options.owner ?? { kind: "agent", agentId: "agent-1" });
	const made: Setup = {
		path,
		key,
		signed,
		refused,
		directory,
		reads,
		withheld: undefined,
		hidden,
		asked,
		upstreamAsked: [],
		unreachable: [],
		admission: { kind: "admitted", proven: true },
		admitted: [],
		theirs: [],
		theirsRefused: false,
	};
	return made;
}

async function listening(path: string): Promise<void> {
	for (let tries = 0; tries < 50; tries += 1) {
		const ok = await new Promise<boolean>((resolve) => {
			const socket = createConnection(path);
			socket.once("connect", () => {
				socket.destroy();
				resolve(true);
			});
			socket.once("error", () => resolve(false));
		});
		if (ok) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error(`nothing listens at ${path}`);
}

describe("DevHub's ssh-agent", () => {
	it("lists DevHub's keys and signs with them, for the socket's owner", async () => {
		const { path, key, signed } = setup([]);
		await listening(path);
		const agent = await client(path);
		const listed = identities(
			await agent.ask(Buffer.from([REQUEST_IDENTITIES])),
		);
		expect(listed).toEqual([
			{ blob: key.blob, comment: "devhub://ssh/deploy (DevHub)" },
		]);
		const data = Buffer.from("to sign");
		const answer = await agent.ask(signRequest(key.blob, data));
		expect(answer[0]).toBe(SIGN_RESPONSE);
		const signature = new WireReader(answer.subarray(1)).string();
		expect(verifySignature(key.blob, data, signature)).toBe(true);
		expect(signed).toEqual([
			{ owner: { kind: "agent", agentId: "agent-1" }, hosts: [], proven: true },
		]);
		agent.close();
	});

	it("answers nothing, and passes nothing through, on a connection the policy refuses", async () => {
		const made = setup([], { upstream: join(tmpdir(), "never-asked.sock") });
		const { path, key, signed } = made;
		await listening(path);
		made.admission = { kind: "refused" };
		const agent = await client(path);
		expect((await agent.ask(Buffer.from([REQUEST_IDENTITIES])))[0]).toBe(
			AGENT_FAILURE,
		);
		expect((await agent.ask(signRequest(key.blob, Buffer.from("x"))))[0]).toBe(
			AGENT_FAILURE,
		);
		expect(signed).toEqual([]);
		expect(made.reads.count).toBe(0);
		expect(made.upstreamAsked).toEqual([]);
		expect(made.admitted.at(-1)).toBe(path);
		agent.close();
	});

	it("takes a foreign connection to DevHub's own socket as unbound, whatever it binds", async () => {
		const host = newKey("host");
		const made = setup([], {
			owner: { kind: "devhub", host: "build" },
			knownHosts: `build.example.com ssh-ed25519 ${host.blob.toString("base64")}\n`,
		});
		await listening(made.path);
		made.admission = { kind: "foreign" };
		const agent = await client(made.path);
		expect((await agent.ask(bind(host, Buffer.from("s"))))[0]).toBe(6);
		expect(
			identities(await agent.ask(Buffer.from([REQUEST_IDENTITIES]))),
		).toEqual([]);
		expect(made.reads.count).toBe(0);
		expect(made.hidden).toEqual([]);
		expect(made.upstreamAsked.at(-1)).toEqual({
			owner: { kind: "devhub", host: "build" },
			bound: false,
		});
		agent.close();
	});

	it("tells the policy a connection it could not check is unproven", async () => {
		const made = setup([]);
		await listening(made.path);
		made.admission = { kind: "admitted", proven: false };
		const agent = await client(made.path);
		const answer = await agent.ask(
			signRequest(made.key.blob, Buffer.from("to sign")),
		);
		expect(answer[0]).toBe(SIGN_RESPONSE);
		expect(made.signed.map((one) => one.proven)).toEqual([false]);
		agent.close();
	});

	it("signs with a key for some hosts only on a connection bound to one of them, for its login", async () => {
		const host = newKey("host");
		const { path, key, signed, refused } = setup(["build.example.com"], {
			knownHosts: `build.example.com ssh-ed25519 ${host.blob.toString("base64")}\n`,
		});
		await listening(path);

		// Unbound: who the other end is is not known.
		const unbound = await client(path);
		expect(
			(await unbound.ask(signRequest(key.blob, Buffer.from("x"))))[0],
		).toBe(AGENT_FAILURE);
		expect(refused.at(-1)).toContain("build.example.com だけに使う設定");
		unbound.close();

		// Bound to the host: its login's data is signed, anything else is not.
		const sessionId = Buffer.from("session-id-for-tests");
		const bound = await client(path);
		expect((await bound.ask(bind(host, sessionId)))[0]).toBe(6);
		const login = loginData(sessionId, key.blob);
		expect((await bound.ask(signRequest(key.blob, login)))[0]).toBe(
			SIGN_RESPONSE,
		);
		expect(signed.at(-1)?.hosts).toEqual(["build.example.com"]);
		expect(
			(await bound.ask(signRequest(key.blob, Buffer.from("other"))))[0],
		).toBe(AGENT_FAILURE);
		bound.close();

		// Bound to another host: the key is not even listed.
		const elsewhere = await client(path);
		expect((await elsewhere.ask(bind(newKey("other"), sessionId)))[0]).toBe(6);
		expect(
			identities(await elsewhere.ask(Buffer.from([REQUEST_IDENTITIES]))),
		).toEqual([]);
		elsewhere.close();
	});

	it("refuses a bind whose host signature is wrong", async () => {
		const { path } = setup([]);
		await listening(path);
		const agent = await client(path);
		const host = newKey("host");
		const forged = new WireWriter()
			.byte(EXTENSION)
			.string(SESSION_BIND)
			.string(host.blob)
			.string(Buffer.from("session"))
			.string(host.sign(Buffer.from("another session"), 0))
			.boolean(false)
			.bytes();
		expect((await agent.ask(forged))[0]).toBe(AGENT_FAILURE);
		agent.close();
	});

	it("is bound once: the session it named is not another host's afterwards", async () => {
		const { path } = setup([]);
		await listening(path);
		const agent = await client(path);
		const host = newKey("host");
		const id = Buffer.from("session");
		expect((await agent.ask(bind(host, id)))[0]).toBe(6);
		expect((await agent.ask(bind(newKey("other"), id)))[0]).toBe(AGENT_FAILURE);
		expect((await agent.ask(bind(host, Buffer.from("another"))))[0]).toBe(
			AGENT_FAILURE,
		);
		expect((await agent.ask(bind(host, id)))[0]).toBe(6);
		agent.close();
	});

	it("offers no DevHub key to a forwarded connection", async () => {
		const { path, key, refused } = setup([]);
		await listening(path);
		const agent = await client(path);
		expect(
			(await agent.ask(bind(newKey("host"), Buffer.from("session"), true)))[0],
		).toBe(6);
		expect(
			identities(await agent.ask(Buffer.from([REQUEST_IDENTITIES]))),
		).toEqual([]);
		expect((await agent.ask(signRequest(key.blob, Buffer.from("x"))))[0]).toBe(
			AGENT_FAILURE,
		);
		expect(refused.at(-1)).toContain("転送された");
		agent.close();
	});

	it("shows a withheld owner none of DevHub's keys and reads none, asked at each request", async () => {
		const made = setup([]);
		made.withheld = "no grant";
		await listening(made.path);
		const agent = await client(made.path);
		expect(
			identities(await agent.ask(Buffer.from([REQUEST_IDENTITIES]))),
		).toEqual([]);
		expect(
			identities(await agent.ask(Buffer.from([REQUEST_IDENTITIES]))),
		).toEqual([]);
		const signed = await agent.ask(
			signRequest(made.key.blob, Buffer.from("data")),
		);
		expect(signed[0]).toBe(AGENT_FAILURE);
		expect(made.reads.count).toBe(0);
		expect(made.signed).toEqual([]);
		// Said once for the connection, not at each request.
		expect(made.hidden).toEqual(["no grant"]);
		// The grant came: the next request shows the key.
		made.withheld = undefined;
		const listed = identities(
			await agent.ask(Buffer.from([REQUEST_IDENTITIES])),
		);
		expect(listed).toHaveLength(1);
		expect(listed[0]!.blob.equals(made.key.blob)).toBe(true);
		agent.close();
	});

	it("asks the policy with the connection's binding, and signs only its login on DevHub's own socket", async () => {
		const made = setup([], { owner: { kind: "devhub", host: "build" } });
		await listening(made.path);
		const agent = await client(made.path);
		// The policy decides whether an unbound connection is the host's:
		// here it says it is not.
		made.withheld = "not bound to build";
		expect(
			identities(await agent.ask(Buffer.from([REQUEST_IDENTITIES]))),
		).toEqual([]);
		expect(made.asked).toEqual([false]);
		expect(made.hidden).toEqual(["not bound to build"]);
		const sessionId = Buffer.from("session-id-for-tests");
		expect((await agent.ask(bind(newKey("host"), sessionId)))[0]).toBe(6);
		made.withheld = undefined;
		expect(
			identities(await agent.ask(Buffer.from([REQUEST_IDENTITIES]))),
		).toHaveLength(1);
		expect(made.asked.at(-1)).toBe(true);
		// Only that session's login is signed, even with a key for any host.
		expect(
			(await agent.ask(signRequest(made.key.blob, Buffer.from("other"))))[0],
		).toBe(AGENT_FAILURE);
		expect(made.refused.at(-1)).toContain("DevHub 自身の ssh 用のソケット");
		const login = loginData(sessionId, made.key.blob);
		expect((await agent.ask(signRequest(made.key.blob, login)))[0]).toBe(
			SIGN_RESPONSE,
		);
		expect(made.signed).toEqual([
			{ owner: { kind: "devhub", host: "build" }, hosts: [], proven: true },
		]);
		agent.close();
	});

	it("chooses the host's IdentityAgent after the bind, and asks it a listing and that login's signature only", async () => {
		const directory = mkdtempSync(join(tmpdir(), "devhub-configured-"));
		const upstreamPath = join(directory, "chosen agent.sock");
		const seen: number[] = [];
		const upstream = createServer((socket) => {
			let buffered = Buffer.alloc(0);
			socket.on("data", (chunk: Buffer) => {
				buffered = Buffer.concat([buffered, chunk]);
				while (
					buffered.length >= 4 &&
					buffered.length >= 4 + buffered.readUInt32BE(0)
				) {
					const length = buffered.readUInt32BE(0);
					seen.push(buffered[4]!);
					buffered = buffered.subarray(4 + length);
					socket.write(
						frame(
							seen.at(-1) === SIGN_REQUEST
								? new WireWriter()
										.byte(SIGN_RESPONSE)
										.string(Buffer.from("sig"))
										.bytes()
								: Buffer.from([6]),
						),
					);
				}
			});
		});
		servers.push(upstream);
		await new Promise<void>((resolve) =>
			upstream.listen(upstreamPath, resolve),
		);
		const made = setup([], {
			upstream: upstreamPath,
			configured: true,
			owner: { kind: "devhub", host: "build" },
		});
		await listening(made.path);
		const host = newKey("host");
		const sessionId = Buffer.from("session-for-the-chosen-agent");
		const agent = await client(made.path);
		expect((await agent.ask(bind(host, sessionId)))[0]).toBe(6);
		// Chosen once, when first needed: after the bind.
		expect(made.upstreamAsked).toEqual([
			{ owner: { kind: "devhub", host: "build" }, bound: true },
		]);
		const theirs = newKey("theirs").blob;
		const login = loginData(sessionId, theirs);
		expect((await agent.ask(signRequest(theirs, login)))[0]).toBe(
			SIGN_RESPONSE,
		);
		expect(
			(await agent.ask(signRequest(theirs, Buffer.from("other"))))[0],
		).toBe(AGENT_FAILURE);
		// SSH_AGENTC_LOCK (22), and an add of keys (17): not passed on.
		expect((await agent.ask(Buffer.from([22])))[0]).toBe(AGENT_FAILURE);
		expect((await agent.ask(Buffer.from([17])))[0]).toBe(AGENT_FAILURE);
		expect(seen).toEqual([EXTENSION, SIGN_REQUEST]);
		expect(
			made.refused.filter((why) => why.includes("IdentityAgent")),
		).toHaveLength(3);
		expect(made.upstreamAsked).toHaveLength(1);
		agent.close();
	});

	it("says when the host's IdentityAgent does not answer, once per connection", async () => {
		const directory = mkdtempSync(join(tmpdir(), "devhub-configured-"));
		const made = setup([], {
			upstream: join(directory, "nobody.sock"),
			configured: true,
			owner: { kind: "devhub", host: "build" },
		});
		await listening(made.path);
		const agent = await client(made.path);
		identities(await agent.ask(Buffer.from([REQUEST_IDENTITIES])));
		identities(await agent.ask(Buffer.from([REQUEST_IDENTITIES])));
		expect(made.unreachable).toHaveLength(1);
		expect(made.unreachable[0]).toContain("nobody.sock");
		agent.close();
	});

	it("lists the person's own agent's keys, and passes on a signature the policy allows and nothing else", async () => {
		const directory = mkdtempSync(join(tmpdir(), "devhub-upstream-"));
		const theirs = newKey("theirs");
		const upstreamPath = join(directory, "upstream.sock");
		const upstream = createServer((socket) => {
			let buffered = Buffer.alloc(0);
			socket.on("data", (chunk: Buffer) => {
				buffered = Buffer.concat([buffered, chunk]);
				while (
					buffered.length >= 4 &&
					buffered.length >= 4 + buffered.readUInt32BE(0)
				) {
					const length = buffered.readUInt32BE(0);
					const message = buffered.subarray(4, 4 + length);
					buffered = buffered.subarray(4 + length);
					if (message[0] === REQUEST_IDENTITIES)
						socket.write(
							frame(
								new WireWriter()
									.byte(IDENTITIES_ANSWER)
									.uint32(1)
									.string(theirs.blob)
									.string("theirs")
									.bytes(),
							),
						);
					else if (message[0] === SIGN_REQUEST) {
						const reader = new WireReader(message.subarray(1));
						reader.string();
						const data = reader.string();
						socket.write(
							frame(
								new WireWriter()
									.byte(SIGN_RESPONSE)
									.string(theirs.sign(data, 0))
									.bytes(),
							),
						);
					} else socket.write(frame(Buffer.from([AGENT_FAILURE])));
				}
			});
		});
		servers.push(upstream);
		await new Promise<void>((resolve) =>
			upstream.listen(upstreamPath, resolve),
		);
		const made = setup([], { upstream: upstreamPath });
		const { path, key, signed } = made;
		await listening(path);
		const agent = await client(path);
		const listed = identities(
			await agent.ask(Buffer.from([REQUEST_IDENTITIES])),
		);
		expect(listed.map((one) => one.comment)).toEqual([
			"devhub://ssh/deploy (DevHub)",
			"theirs",
		]);
		expect(listed[0]!.blob.equals(key.blob)).toBe(true);
		const data = Buffer.from("for their key");
		const answer = await agent.ask(signRequest(theirs.blob, data));
		expect(answer[0]).toBe(SIGN_RESPONSE);
		expect(
			verifySignature(
				theirs.blob,
				data,
				new WireReader(answer.subarray(1)).string(),
			),
		).toBe(true);
		// Their key's signature is theirs to make, and the policy's to allow.
		expect(signed).toEqual([]);
		expect(made.theirs).toEqual([{ comment: "theirs", signedFor: "unknown" }]);
		made.theirsRefused = true;
		expect((await agent.ask(signRequest(theirs.blob, data)))[0]).toBe(
			AGENT_FAILURE,
		);
		// SSH_AGENTC_REMOVE_ALL_IDENTITIES (19), SSH_AGENTC_LOCK (22): refused here.
		expect((await agent.ask(Buffer.from([19])))[0]).toBe(AGENT_FAILURE);
		expect((await agent.ask(Buffer.from([22])))[0]).toBe(AGENT_FAILURE);
		agent.close();
	});
});
