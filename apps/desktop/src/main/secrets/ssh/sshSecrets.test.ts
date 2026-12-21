import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentGrant } from "../../../model/browserAccess.js";
import { Redactions } from "../../../model/redactions.js";
import type { DevhubRef } from "../../../model/secretRef.js";
import type { SshKeyEntry } from "../../../model/sshKeys.js";
import { AuditLog } from "../../browser/audit.js";
import {
	CredentialRefused,
	Credentials,
	type ApprovalQuestion,
} from "../credentials.js";
import { LoginBook } from "../logins.js";
import { SecretResolver } from "../resolver.js";
import { OpSource } from "../sources/op.js";
import {
	AGENT_FAILURE,
	EXTENSION,
	IDENTITIES_ANSWER,
	REQUEST_IDENTITIES,
	SESSION_BIND,
	SIGN_REQUEST,
	SIGN_RESPONSE,
} from "./sshAgent.js";
import { opensshKeyText, parsePrivateKey, type HeldKey } from "./sshKeys.js";
import { WireReader, WireWriter } from "./sshWire.js";
import {
	chooseAgentDirectory,
	SSH_TOKEN_VARIABLE,
	SshSecrets,
	type AskpassCaller,
} from "./sshSecrets.js";

/** Test values: no secret. */
const VALUE = "value-for-tests-only";
const PASSPHRASE = "passphrase-for-tests-only";
const KEY_FILE = "/home/user/.ssh/id_ed25519";

interface Fake {
	readonly ssh: SshSecrets;
	readonly questions: ApprovalQuestion[];
	/** Each reference resolved from the store, in order. */
	readonly resolved: string[];
	keys: SshKeyEntry[];
	sources: string[];
	grants: AgentGrant[];
	readonly directory: string;
	/** `SSH_AUTH_SOCK` as DevHub started. */
	upstream: string | undefined;
	/** `[ssh] agent`. */
	agentSocket: string | undefined;
	/** `credentials-audit.jsonl`, in memory. */
	readonly audit: AuditLog;
}

const made: SshSecrets[] = [];
afterEach(() => {
	for (const one of made.splice(0)) one.close();
});

function setup(
	options: {
		answer?: string;
		rememberUntilQuit?: string[];
		home?: string;
		/** The known_hosts file's text. */
		knownHosts?: string;
	} = {},
): Fake {
	const directory = mkdtempSync(join(tmpdir(), "devhub-ssh-secrets-"));
	const knownHosts = join(directory, "known_hosts");
	writeFileSync(knownHosts, options.knownHosts ?? "");
	const { privateKey } = generateKeyPairSync("ed25519");
	const resolved: string[] = [];
	const values: Record<string, string> = {
		"devhub://web/build": VALUE,
		"devhub://ssh/key-pass": PASSPHRASE,
		"devhub://ssh/deploy": opensshKeyText(privateKey, "deploy"),
	};
	const resolver = new SecretResolver({
		store: {
			label: "file",
			get: (ref: DevhubRef) => {
				resolved.push(ref.uri);
				return Promise.resolve(values[ref.uri]);
			},
			has: (ref: DevhubRef) => Promise.resolve(ref.uri in values),
		},
		rememberUntilQuit: () => [],
		redactions: new Redactions(),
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
	const questions: ApprovalQuestion[] = [];
	const audit = new AuditLog(undefined);
	const credentials = new Credentials({
		book,
		resolver,
		sources: () => fake.sources,
		forAgents: () => [],
		rememberUntilQuit: () => options.rememberUntilQuit ?? [],
		approver: {
			ask: (question) => {
				questions.push(question);
				return Promise.resolve(options.answer ?? "1");
			},
			touchId: () => false,
			promptTouchId: () => Promise.resolve(true),
		},
		audit,
	});
	const fake: Fake = {
		ssh: undefined as unknown as SshSecrets,
		questions,
		resolved,
		keys: [],
		sources: ["devhub://web"],
		grants: ["secrets_for_programs"],
		directory,
		upstream: undefined,
		agentSocket: undefined,
		audit,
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
		agentSocket: () => fake.agentSocket,
		directory: join(directory, "agent"),
		devhub: "/opt/devhub/bin/devhub",
		controlSocket: join(directory, "control.sock"),
		home: options.home ?? "/home/user",
		knownHostsFiles: () => [knownHosts],
	});
	made.push(ssh);
	(fake as { ssh: SshSecrets }).ssh = ssh;
	return fake;
}

const AGENT: AskpassCaller = {
	kind: "agent",
	agentId: "agent-1",
	agentName: "agent-1",
	workspaceId: "w1",
};

/** The comments of the keys an agent socket lists, asked once. */
async function listing(path: string): Promise<string[]> {
	for (let tries = 0; ; tries += 1) {
		try {
			return await new Promise<string[]>((resolve, reject) => {
				const socket = createConnection(path);
				let buffered = Buffer.alloc(0);
				socket.once("error", reject);
				socket.on("data", (chunk: Buffer) => {
					buffered = Buffer.concat([buffered, chunk]);
					if (
						buffered.length < 4 ||
						buffered.length < 4 + buffered.readUInt32BE(0)
					)
						return;
					socket.destroy();
					const answer = buffered.subarray(4, 4 + buffered.readUInt32BE(0));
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
					socket.write(Buffer.from([0, 0, 0, 1, REQUEST_IDENTITIES]));
				});
			});
		} catch (failure: unknown) {
			if (tries > 50) throw failure;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	}
}

/** A host's key, made when the test runs. */
function hostKey(): HeldKey {
	const { privateKey } = generateKeyPairSync("ed25519");
	return parsePrivateKey(opensshKeyText(privateKey, "host"), undefined);
}

/** A known_hosts line for `name` with `host`'s key. */
function knownLine(name: string, host: HeldKey): string {
	return `${name} ssh-ed25519 ${host.blob.toString("base64")}\n`;
}

/** A client of an agent socket: one request, one answer, in order. */
async function session(path: string) {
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
	let buffered = Buffer.alloc(0);
	const waiting: ((answer: Buffer) => void)[] = [];
	connected.on("data", (chunk: Buffer) => {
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
	const ask = (payload: Buffer): Promise<Buffer> =>
		new Promise((resolve) => {
			waiting.push(resolve);
			const head = Buffer.alloc(4);
			head.writeUInt32BE(payload.length, 0);
			connected.write(Buffer.concat([head, payload]));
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
		close: () => connected.destroy(),
	};
}

/** The data of a login in the session `sessionId`, as ssh asks it signed. */
function loginData(sessionId: Buffer): Buffer {
	return Buffer.concat([
		new WireWriter().string(sessionId).bytes(),
		Buffer.from("rest of the login"),
	]);
}

async function refusal(run: Promise<unknown>): Promise<string> {
	try {
		await run;
	} catch (failure: unknown) {
		if (failure instanceof CredentialRefused) return failure.message;
		throw failure;
	}
	throw new Error("not refused");
}

describe("the askpass", () => {
	it("answers DevHub's own ssh with the matched password, asking nobody", async () => {
		const fake = setup();
		const token = fake.ssh.connection("build", ["build", "build.example.com"])
			.environment[SSH_TOKEN_VARIABLE];
		expect(token).toBeDefined();
		await expect(
			fake.ssh.askpass("alice@build.example.com's password: ", {
				kind: "devhub",
				token,
				host: "build",
			}),
		).resolves.toBe(VALUE);
		expect(fake.questions).toEqual([]);
	});

	it("refuses a caller that says it is DevHub's own without its token", async () => {
		const fake = setup();
		expect(
			await refusal(
				fake.ssh.askpass("alice@build.example.com's password: ", {
					kind: "devhub",
					token: "not-the-token",
					host: "build",
				}),
			),
		).toContain("--own");
	});

	it("never answers a host key's question, or one it does not know", async () => {
		const fake = setup();
		expect(
			await refusal(
				fake.ssh.askpass(
					"The authenticity of host 'build.example.com (192.0.2.10)' can't be established.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? ",
					AGENT,
				),
			),
		).toContain("ホスト鍵");
		expect(
			await refusal(fake.ssh.askpass("Enter PIN for ECDSA-SK key: ", AGENT)),
		).toContain("答えませんでした");
		expect(fake.questions).toEqual([]);
	});

	it("refuses an Agent without the grant, saying how it is asked for", async () => {
		const fake = setup();
		fake.grants = [];
		const message = await refusal(
			fake.ssh.askpass("alice@build.example.com's password: ", AGENT),
		);
		expect(message).toContain("「コマンドと SSH にシークレットを渡す」");
		expect(message).toContain("ssh には何も渡していません");
		expect(fake.questions).toEqual([]);
	});

	it("asks the person for an Agent's password, and answers when approved", async () => {
		const fake = setup();
		await expect(
			fake.ssh.askpass("alice@build.example.com's password: ", AGENT),
		).resolves.toBe(VALUE);
		expect(fake.questions).toHaveLength(1);
	});

	it("says which login to add when there is none for the user and host", async () => {
		const fake = setup();
		const message = await refusal(
			fake.ssh.askpass("bob@build.example.com's password: ", AGENT),
		);
		expect(message).toContain("--origin ssh://build.example.com --user bob");
		expect(fake.questions).toEqual([]);
	});

	it("never hands out a key's passphrase, to anyone: DevHub's agent holds the key", async () => {
		const fake = setup();
		fake.keys = [
			{ file: "~/.ssh/id_ed25519", passphrase: "devhub://ssh/key-pass" },
		];
		const token = fake.ssh.connection("build", ["build", "build.example.com"])
			.environment[SSH_TOKEN_VARIABLE];
		for (const caller of [
			AGENT,
			{ kind: "terminal", name: "a terminal", workspaceId: "w1" } as const,
			{ kind: "devhub", token, host: "build" } as const,
		]) {
			const message = await refusal(
				fake.ssh.askpass(`Enter passphrase for key '${KEY_FILE}': `, caller),
			);
			expect(message).toContain("DevHub の SSH エージェントが持っていて");
			expect(message).not.toContain(PASSPHRASE);
		}
		expect(
			await refusal(
				fake.ssh.askpass(
					"Enter passphrase for key '/home/user/.ssh/other': ",
					AGENT,
				),
			),
		).toContain("[[ssh.keys]] file =");
		expect(fake.questions).toEqual([]);
		expect(fake.resolved).toEqual([]);
	});

	it("never remembers a password's approval, whatever remember_until_quit says", async () => {
		const fake = setup({ rememberUntilQuit: ["devhub://web"] });
		for (let round = 0; round < 2; round += 1)
			await expect(
				fake.ssh.askpass("alice@build.example.com's password: ", AGENT),
			).resolves.toBe(VALUE);
		expect(fake.questions).toHaveLength(2);
		expect(fake.questions[0]!.question).toContain(
			"尋ねてきたプログラムにそのまま渡ります",
		);
	});
});

describe("DevHub's own ssh", () => {
	it("runs as before when nothing is configured for the host", () => {
		const fake = setup();
		expect(
			fake.ssh.connection("other", ["other", "other.example.com"]),
		).toEqual({
			askpass: false,
			environment: {},
		});
	});

	it("turns the askpass on for a host with a login, under its alias or HostName", () => {
		const fake = setup();
		const connection = fake.ssh.connection("build", [
			"build",
			"build.example.com",
		]);
		expect(connection.askpass).toBe(true);
		expect(connection.environment["SSH_ASKPASS_REQUIRE"]).toBe("force");
		const program = readFileSync(
			connection.environment["SSH_ASKPASS"]!,
			"utf8",
		);
		expect(program).toContain("--tell secrets askpass --own");
		// The token is never in the program, only in ssh's environment.
		expect(program).not.toContain(connection.environment[SSH_TOKEN_VARIABLE]!);
		expect(statSync(connection.environment["SSH_ASKPASS"]!).mode & 0o777).toBe(
			0o700,
		);
	});

	it("gives the agent's socket for the host only when a key is held", () => {
		const fake = setup();
		expect(
			fake.ssh.connection("other", ["other"]).environment["SSH_AUTH_SOCK"],
		).toBeUndefined();
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		const name = createHash("sha256").update("other").digest("hex");
		expect(
			fake.ssh.connection("other", ["other"]).environment["SSH_AUTH_SOCK"],
		).toBe(join(fake.directory, "agent", `d-${name.slice(0, 16)}.sock`));
		// Each host its own socket.
		expect(
			fake.ssh.connection("build", ["build"]).environment["SSH_AUTH_SOCK"],
		).not.toBe(
			fake.ssh.connection("other", ["other"]).environment["SSH_AUTH_SOCK"],
		);
	});
});

describe("DevHub's own socket", () => {
	it("shows and signs with DevHub's keys only on a connection bound to its host, for its login, asking nobody", async () => {
		const host = hostKey();
		const fake = setup({
			knownHosts: knownLine("build.example.com", host),
		});
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		const path = fake.ssh.connection("build", ["build", "build.example.com"])
			.environment["SSH_AUTH_SOCK"]!;

		// Unbound: any program of the person's that found the socket.
		const unbound = await session(path);
		expect(await unbound.list()).toEqual([]);
		expect(fake.resolved).toEqual([]);
		unbound.close();

		// Bound to another host: not DevHub's ssh to this one.
		const sessionId = Buffer.from("session-id-for-tests");
		const elsewhere = await session(path);
		expect((await elsewhere.bind(hostKey(), sessionId))[0]).toBe(6);
		expect(await elsewhere.list()).toEqual([]);
		expect(fake.resolved).toEqual([]);
		elsewhere.close();

		// Bound to the host, under its HostName: listed and signed for.
		const bound = await session(path);
		expect((await bound.bind(host, sessionId))[0]).toBe(6);
		const listed = await bound.list();
		expect(listed.map((one) => one.comment)).toEqual([
			"devhub://ssh/deploy (DevHub)",
		]);
		const blob = listed[0]!.blob;
		expect(await bound.sign(blob, loginData(sessionId))).toBe(SIGN_RESPONSE);
		// Nothing but that session's login.
		expect(await bound.sign(blob, Buffer.from("other data"))).toBe(
			AGENT_FAILURE,
		);
		expect(fake.questions).toEqual([]);
		bound.close();
	});

	it("takes a ProxyJump hop's key among the host's, from the files ssh reads, and no other host's", async () => {
		const jump = hostKey();
		const other = hostKey();
		const fake = setup({
			knownHosts: knownLine("other.example.com", other),
		});
		// The hop's key is in a file of the host's UserKnownHostsFile only.
		const theirs = join(fake.directory, "known_hosts.work");
		writeFileSync(theirs, knownLine("bastion.example.com", jump));
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		const build = fake.ssh.connection("build", ["build"], {
			names: ["build", "bastion.example.com"],
			files: [theirs],
		}).environment["SSH_AUTH_SOCK"]!;
		fake.ssh.connection("other", ["other.example.com"]);
		const sessionId = Buffer.from("hop-session");
		const hop = await session(build);
		expect((await hop.bind(jump, sessionId))[0]).toBe(6);
		expect(await hop.list()).toHaveLength(1);
		hop.close();
		// Another Workspace's host is not this socket's.
		const wrong = await session(build);
		expect((await wrong.bind(other, sessionId))[0]).toBe(6);
		expect(await wrong.list()).toEqual([]);
		wrong.close();
	});
});

describe("an Agent's remembered signature", () => {
	it("is kept only on a connection bound to its host", async () => {
		const host = hostKey();
		const fake = setup({
			rememberUntilQuit: ["devhub://ssh"],
			knownHosts: knownLine("build.example.com", host),
		});
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		const path = fake.ssh.agentEnvironment("agent-1")["SSH_AUTH_SOCK"]!;

		// Unbound: the host is not known, so each signature is asked.
		const unbound = await session(path);
		const listed = await unbound.list();
		expect(listed).toHaveLength(1);
		const blob = listed[0]!.blob;
		for (let round = 0; round < 2; round += 1)
			expect(await unbound.sign(blob, Buffer.from("anything"))).toBe(
				SIGN_RESPONSE,
			);
		expect(fake.questions).toHaveLength(2);
		unbound.close();

		// Bound: asked once, then remembered for that key and host.
		const sessionId = Buffer.from("bound-session");
		for (let round = 0; round < 2; round += 1) {
			const bound = await session(path);
			expect((await bound.bind(host, sessionId))[0]).toBe(6);
			expect(await bound.sign(blob, loginData(sessionId))).toBe(SIGN_RESPONSE);
			bound.close();
		}
		expect(fake.questions).toHaveLength(3);
	});
});

describe("DevHub's agent and the grant", () => {
	it("shows an Agent without the grant none of DevHub's keys and resolves no reference", async () => {
		const fake = setup();
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		fake.grants = [];
		const path = fake.ssh.agentEnvironment("agent-1")["SSH_AUTH_SOCK"]!;
		expect(await listing(path)).toEqual([]);
		expect(fake.resolved).toEqual([]);
		// The grant is asked at each request: once on, the key is listed.
		fake.grants = ["secrets_for_programs"];
		expect(await listing(path)).toEqual([
			"devhub://ssh/deploy (DevHub の鍵: 使うたびにマスターの承認が要る)",
		]);
		expect(fake.resolved).toEqual(["devhub://ssh/deploy"]);
	});

	it("holds a key file that has a passphrase, for DevHub's own ssh too", async () => {
		const home = mkdtempSync(join(tmpdir(), "devhub-ssh-home-"));
		const fake = setup({ home });
		const { privateKey } = generateKeyPairSync("ed25519");
		writeFileSync(
			join(home, "id_ed25519"),
			opensshKeyText(privateKey, "laptop"),
			{ mode: 0o600 },
		);
		fake.keys = [{ file: "~/id_ed25519", passphrase: "devhub://ssh/key-pass" }];
		const host = hostKey();
		writeFileSync(
			join(fake.directory, "known_hosts"),
			knownLine("other", host),
		);
		const connection = fake.ssh.connection("other", ["other"]);
		// No askpass for the passphrase: the agent's socket instead.
		expect(connection.askpass).toBe(false);
		const agent = await session(connection.environment["SSH_AUTH_SOCK"]!);
		expect((await agent.bind(host, Buffer.from("session")))[0]).toBe(6);
		expect((await agent.list()).map((one) => one.comment)).toEqual([
			"~/id_ed25519 (DevHub)",
		]);
		agent.close();
	});
});

describe("an Agent's environment", () => {
	it("is its own socket, named by its id, and the askpass, forced", () => {
		const fake = setup();
		const env = fake.ssh.agentEnvironment("agent-1");
		expect(env["SSH_AUTH_SOCK"]).toBe(
			join(fake.directory, "agent", "a-agent-1.sock"),
		);
		expect(env["SSH_ASKPASS_REQUIRE"]).toBe("force");
		expect(readFileSync(env["SSH_ASKPASS"]!, "utf8")).toContain(
			'--tell secrets askpass -- "$1"',
		);
	});
});

describe("a start after a quit", () => {
	it("listens again at each Agent's socket, at the same path", () => {
		const fake = setup();
		const path = fake.ssh.agentEnvironment("agent-1")["SSH_AUTH_SOCK"]!;
		fake.ssh.close();
		expect(fake.ssh.agent.listening(path)).toBe(false);
		fake.ssh.resume(["agent-1"]);
		expect(fake.ssh.agent.listening(path)).toBe(true);
	});
});

describe("where the sockets go", () => {
	it("is under the user data unless a socket there would be too long", () => {
		expect(
			chooseAgentDirectory("/home/user/.config/DevHub", "/home/user"),
		).toBe("/home/user/.config/DevHub/ssh-agent");
		const long = `/home/user/${"d".repeat(80)}`;
		expect(chooseAgentDirectory(long, "/home/user")).toMatch(
			/^\/home\/user\/\.devhub\/ssh-agent\/[0-9a-f]{8}$/u,
		);
	});
});

/**
 * A person's own ssh-agent at `path`: it lists one key under `comment`,
 * signs whatever it is asked, and records each request's type.
 */
function personAgent(path: string, comment: string) {
	const host = hostKey();
	const requests: number[] = [];
	const server: Server = createServer((socket) => {
		let buffered = Buffer.alloc(0);
		socket.on("data", (chunk: Buffer) => {
			buffered = Buffer.concat([buffered, chunk]);
			while (
				buffered.length >= 4 &&
				buffered.length >= 4 + buffered.readUInt32BE(0)
			) {
				const length = buffered.readUInt32BE(0);
				const type = buffered[4]!;
				buffered = buffered.subarray(4 + length);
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
				const head = Buffer.alloc(4);
				head.writeUInt32BE(answer.length, 0);
				socket.write(Buffer.concat([head, answer]));
			}
		});
	});
	server.listen(path);
	servers.push(server);
	return { blob: host.blob, requests };
}

const servers: Server[] = [];
afterEach(() => {
	for (const one of servers.splice(0)) one.close();
});

describe("[ssh] agent", () => {
	/** A fake with the person's launch agent and `[ssh] agent`, each a socket of its own. */
	function withAgents() {
		const host = hostKey();
		const fake = setup({ knownHosts: knownLine("build.example.com", host) });
		const launch = join(fake.directory, "launch.sock");
		const chosen = join(fake.directory, "1password agent.sock");
		fake.upstream = launch;
		fake.agentSocket = chosen;
		return {
			fake,
			host,
			launch: personAgent(launch, "launch key"),
			chosen: personAgent(chosen, "1password key"),
		};
	}

	it("runs DevHub's own ssh on its socket for the host, with nothing else in its environment", () => {
		const { fake } = withAgents();
		const name = createHash("sha256").update("other").digest("hex");
		expect(fake.ssh.connection("other", ["other"])).toEqual({
			askpass: false,
			environment: {
				SSH_AUTH_SOCK: join(
					fake.directory,
					"agent",
					`d-${name.slice(0, 16)}.sock`,
				),
			},
		});
	});

	it("is passed through to on a connection bound to the host, for its login only, asking nobody", async () => {
		const { fake, host, launch, chosen } = withAgents();
		const path = fake.ssh.connection("build", ["build", "build.example.com"])
			.environment["SSH_AUTH_SOCK"]!;
		const sessionId = Buffer.from("session-for-the-agent");
		const bound = await session(path);
		expect((await bound.bind(host, sessionId))[0]).toBe(6);
		const listed = await bound.list();
		expect(listed.map((one) => one.comment)).toEqual(["1password key"]);
		expect(await bound.sign(chosen.blob, loginData(sessionId))).toBe(
			SIGN_RESPONSE,
		);
		// Nothing but that session's login reaches it.
		const before = chosen.requests.length;
		expect(await bound.sign(chosen.blob, Buffer.from("other data"))).toBe(
			AGENT_FAILURE,
		);
		expect(chosen.requests).toHaveLength(before);
		expect(launch.requests).toEqual([]);
		expect(fake.questions).toEqual([]);
		bound.close();
		expect(
			fake.audit
				.history()
				.some(
					(line) =>
						line.outcome === "refused" &&
						line.target === "[ssh] agent" &&
						line.detail?.includes("ログイン以外"),
				),
		).toBe(true);
	});

	it("is not reached by a connection DevHub cannot attribute to its own ssh: that one gets SSH_AUTH_SOCK's agent, as before", async () => {
		const { fake, host, launch, chosen } = withAgents();
		const path = fake.ssh.connection("build", ["build", "build.example.com"])
			.environment["SSH_AUTH_SOCK"]!;
		// Unbound: any program of the person's that found the socket.
		const unbound = await session(path);
		expect((await unbound.list()).map((one) => one.comment)).toEqual([
			"launch key",
		]);
		unbound.close();
		// Bound to another host.
		const elsewhere = await session(path);
		expect((await elsewhere.bind(hostKey(), Buffer.from("s")))[0]).toBe(6);
		expect((await elsewhere.list()).map((one) => one.comment)).toEqual([
			"launch key",
		]);
		elsewhere.close();
		// Forwarded: a request from the far host of `ssh -A`, even one bound
		// to this host's key.
		const forwarded = await session(path);
		expect((await forwarded.bind(host, Buffer.from("f"), true))[0]).toBe(6);
		expect((await forwarded.list()).map((one) => one.comment)).toEqual([
			"launch key",
		]);
		forwarded.close();
		expect(chosen.requests).toEqual([]);
		expect(launch.requests.length).toBeGreaterThan(0);
		const said = fake.audit
			.history()
			.filter((line) => line.action === "ssh-identities");
		expect(said.length).toBeGreaterThan(0);
		expect(said[0]!.detail).toContain("[ssh] agent のエージェントにもつながず");
	});

	it("never reaches an Agent's socket, with the grant or without", async () => {
		const { fake, chosen } = withAgents();
		const path = fake.ssh.agentEnvironment("agent-1")["SSH_AUTH_SOCK"]!;
		expect(await listing(path)).toEqual(["launch key"]);
		fake.grants = [];
		expect(await listing(path)).toEqual(["launch key"]);
		expect(chosen.requests).toEqual([]);
	});

	it("says, in the log, when its socket does not answer, and the connection goes on without it", async () => {
		const host = hostKey();
		const fake = setup({ knownHosts: knownLine("build.example.com", host) });
		fake.agentSocket = join(fake.directory, "nobody.sock");
		const path = fake.ssh.connection("build", ["build.example.com"])
			.environment["SSH_AUTH_SOCK"]!;
		const bound = await session(path);
		expect((await bound.bind(host, Buffer.from("s")))[0]).toBe(6);
		expect(await bound.list()).toEqual([]);
		bound.close();
		const failed = fake.audit
			.history()
			.filter((line) => line.outcome === "failed");
		expect(failed).toHaveLength(1);
		expect(failed[0]!.target).toBe("[ssh] agent");
		expect(failed[0]!.url).toBe("build");
		expect(failed[0]!.detail).toContain(
			`[ssh] agent の ${join(fake.directory, "nobody.sock")} につながりませんでした`,
		);
		expect(failed[0]!.detail).toContain("1Password");
	});

	it("refuses one of DevHub's own sockets, which would ask itself", async () => {
		const host = hostKey();
		const fake = setup({ knownHosts: knownLine("build.example.com", host) });
		const own = fake.ssh.agentEnvironment("agent-1")["SSH_AUTH_SOCK"]!;
		fake.agentSocket = own;
		const path = fake.ssh.connection("build", ["build.example.com"])
			.environment["SSH_AUTH_SOCK"]!;
		const bound = await session(path);
		expect((await bound.bind(host, Buffer.from("s")))[0]).toBe(6);
		expect(await bound.list()).toEqual([]);
		bound.close();
		expect(
			fake.audit
				.history()
				.some(
					(line) =>
						line.outcome === "refused" &&
						line.detail?.includes("DevHub 自身のエージェントのソケット"),
				),
		).toBe(true);
	});

	it("takes a ~/ path against the home directory", async () => {
		const home = mkdtempSync(join(tmpdir(), "devhub-ssh-home-"));
		const host = hostKey();
		const fake = setup({
			home,
			knownHosts: knownLine("build.example.com", host),
		});
		const chosen = personAgent(join(home, "agent.sock"), "home key");
		fake.agentSocket = "~/agent.sock";
		const path = fake.ssh.connection("build", ["build.example.com"])
			.environment["SSH_AUTH_SOCK"]!;
		const bound = await session(path);
		expect((await bound.bind(host, Buffer.from("s")))[0]).toBe(6);
		expect((await bound.list()).map((one) => one.comment)).toEqual([
			"home key",
		]);
		bound.close();
		expect(chosen.requests.length).toBeGreaterThan(0);
	});
});
