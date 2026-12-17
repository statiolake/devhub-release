/**
 * The conversation engine and main's client of it, wired back to back as
 * the utility process wires them, with every message structured-cloned as
 * it would be crossing processes. The CLI is the permission fixture's,
 * scripted; its host is main's (an Agent on another machine), so the writes
 * cross too, and its journal is a stream main starts whose bytes come to the
 * engine on a port of their own.
 */

import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationEvent } from "../../model/conversation.js";
import type { AgentId } from "../../model/domain.js";
import type { ConversationHost } from "../agent/conversation/conversation.js";
import type { HeldRecord } from "../agent/conversation/heldMessages.js";
import { CACHE_KEEP_OFF } from "../agent/conversation/cacheKeeper.js";
import { ConversationRefused } from "../agent/conversation/failures.js";
import {
	HostLinkFailure,
	type HostRuntime,
	type JournalLine,
	type LastActivity,
	type SentRecord,
} from "../agent/conversation/hostLink.js";
import type { StreamEnd, StreamRequest } from "../runtime/runtime.js";
import { portFailure } from "../terminal/ports.js";
import type { StreamSink } from "../terminal/streamRun.js";
import {
	EngineClient,
	type EngineProcess,
	type StreamChannel,
} from "./client.js";
import { ConversationEngine, engineCliOn, type EnginePort } from "./engine.js";
import {
	errorFromWire,
	errorToWire,
	type EngineToPage,
	type FromEngine,
	type PageToEngine,
	type ToEngine,
} from "./protocol.js";

const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1" as AgentId;

const FIXTURE = readFileSync(
	join(
		dirname(fileURLToPath(import.meta.url)),
		"..",
		"agent",
		"conversation",
		"fixtures",
		"claude-permission-turn.ndjson",
	),
	"utf8",
)
	.split("\n")
	.filter((line) => line.startsWith("> ") || line.startsWith("< "))
	.map((line) => ({
		side: line.startsWith(">") ? "sent" : "received",
		line: line.slice(2),
	}));

interface Following {
	readonly fromOffset: number;
	readonly sink: StreamSink;
	readonly end: (outcome: StreamEnd | Error) => void;
	sent: number;
}

/**
 * The fixture's CLI behind main's host: prints its lines up to the next one
 * DevHub is to write. Its journal is read as a stream on its machine
 * (`runtime`), whose bytes go where the stream is told to send them.
 */
class ScriptedHost implements ConversationHost {
	readonly journal: JournalLine[] = [];
	readonly written: SentRecord[] = [];
	/** Every stream main started on this machine, from the offset it asked. */
	readonly streams: Following[] = [];
	#bytes = Buffer.alloc(0);
	#next = 0;
	#size = 0;
	/** The uuid DevHub gave the user message it wrote last: the CLI echoes it. */
	#uuid: string | undefined;

	readonly runtime: HostRuntime = {
		where: " on the fake",
		exec: () => Promise.reject(new Error("no command in this test")),
		spawnStream: (request: StreamRequest) => {
			const sink = request.to;
			if (sink === undefined)
				throw new Error("main reads no journal itself in this test");
			let settle: (end: StreamEnd) => void = () => undefined;
			let fail: (error: Error) => void = () => undefined;
			const ended = new Promise<StreamEnd>((resolve, reject) => {
				settle = resolve;
				fail = reject;
			});
			const following: Following = {
				fromOffset: Number(request.argv[5]),
				sink,
				// As `STREAM_SCRIPT`'s `tail` does: from the newline before the offset.
				sent: Math.max(0, Number(request.argv[5]) - 1),
				end: (outcome) => {
					sink.postMessage(null);
					sink.close();
					if (outcome instanceof Error) fail(outcome);
					else settle(outcome);
				},
			};
			this.streams.push(following);
			request.cancel.onCancelled(() =>
				following.end({
					code: null,
					signal: "SIGTERM",
					stderr: Buffer.alloc(0),
				}),
			);
			this.#send(following);
			return {
				stdout: (async function* () {})(),
				ended,
				kill: () => undefined,
			};
		},
	};

	constructor() {
		this.#printUntilDevHub();
	}

	#printUntilDevHub(): void {
		while (
			this.#next < FIXTURE.length &&
			FIXTURE[this.#next]!.side === "received"
		) {
			const recorded = FIXTURE[this.#next]!.line;
			const message = JSON.parse(recorded);
			const line =
				message.isReplay === true
					? JSON.stringify({ ...message, uuid: this.#uuid })
					: recorded;
			const bytes = Buffer.from(`${line}\n`);
			this.#bytes = Buffer.concat([this.#bytes, bytes]);
			this.#size += bytes.byteLength;
			this.journal.push({ line, offset: this.#size });
			this.#next += 1;
		}
		for (const following of this.streams) this.#send(following);
	}

	/** What the journal has that this stream has not sent yet, in two chunks, so a line can straddle them. */
	#send(following: Following): void {
		const rest = this.#bytes.subarray(following.sent);
		if (rest.byteLength === 0) return;
		const half = Math.floor(rest.byteLength / 2);
		following.sink.postMessage(rest.subarray(0, half));
		following.sink.postMessage(rest.subarray(half));
		following.sent = this.#bytes.byteLength;
	}

	/** The stream's process ended under it (a process host that died). */
	lose(): void {
		this.streams
			.at(-1)
			?.end(portFailure("failed", { detail: "the process host ended" }));
	}

	// eslint-disable-next-line require-yield -- never followed: the engine follows the journal itself.
	async *lines(): AsyncGenerator<JournalLine> {
		throw new Error("main does not follow the journal in this test");
	}

	async write(line: string, afterOffset: number): Promise<void> {
		const expected = FIXTURE[this.#next];
		if (expected?.side !== "sent")
			throw new Error(`the CLI did not expect a line, got ${line}`);
		const message = JSON.parse(line);
		const recorded = JSON.parse(expected.line);
		if (message.type === "user") {
			expect(message.uuid).toEqual(expect.any(String));
			this.#uuid = message.uuid;
			recorded.uuid = message.uuid;
		}
		expect(message).toEqual(recorded);
		this.written.push({ afterOffset, line });
		this.#next += 1;
		this.#printUntilDevHub();
	}

	restart(): Promise<void> {
		return Promise.reject(new Error("not in this test"));
	}

	sleep(): Promise<void> {
		return Promise.reject(new Error("not in this test"));
	}

	async sentLog(): Promise<readonly SentRecord[]> {
		return [...this.written];
	}

	async journalSize(): Promise<number> {
		return this.#size;
	}

	/** Each `markIdle` main was asked for: the journal offset, and how long ago. */
	readonly marks: { offset: number; ago: number }[] = [];

	async lastActivity(): Promise<LastActivity | undefined> {
		const mark = this.marks.at(-1);
		return {
			journalAge: 0,
			idle:
				mark === undefined ? undefined : { offset: mark.offset, age: mark.ago },
		};
	}

	async markIdle(offset: number, ago: number): Promise<void> {
		this.marks.push({ offset, ago });
	}
}

/** A page's port: what the engine sent it, and a way to say something to the engine. */
function fakePort() {
	const received: EngineToPage[] = [];
	let listener: ((event: { data: unknown }) => void) | undefined;
	const port: EnginePort & {
		received: EngineToPage[];
		say: (message: PageToEngine) => void;
	} = {
		received,
		postMessage: (message) => received.push(structuredClone(message)),
		on: (event: string, given: unknown) => {
			if (event === "message")
				listener = given as (event: { data: unknown }) => void;
			return port;
		},
		start: () => undefined,
		close: () => undefined,
		say: (message) => listener?.({ data: structuredClone(message) }),
	};
	return port;
}

/** A port pair whose messages and close arrive a turn later, in order, cloned. */
function fakeChannel(): StreamChannel {
	let listener: ((event: { data: unknown }) => void) | undefined;
	let closed: (() => void) | undefined;
	const port2 = {
		on: (event: string, given: unknown) => {
			if (event === "message")
				listener = given as (event: { data: unknown }) => void;
			if (event === "close") closed = given as () => void;
			return port2;
		},
		start: () => undefined,
		close: () => undefined,
	};
	const port1 = {
		postMessage: (message: Uint8Array | null) => {
			const copy = structuredClone(message);
			setImmediate(() => listener?.({ data: copy }));
		},
		close: () => {
			setImmediate(() => closed?.());
		},
	};
	return { port1, port2 };
}

/** Engines started by the client, each its own `ConversationEngine` behind a cloning wire. */
function launcher() {
	const engines: { die: (code: number) => void; seen: ToEngine[] }[] = [];
	const launch = (): EngineProcess => {
		let toMain: ((message: FromEngine) => void) | undefined;
		let exit: ((code: number) => void) | undefined;
		let alive = true;
		const seen: ToEngine[] = [];
		const engine = new ConversationEngine({
			post: (message) => {
				const copy = structuredClone(message);
				setImmediate(() => {
					if (alive) toMain?.(copy);
				});
			},
			localRuntime: () => {
				throw new Error("no Agent on this machine in this test");
			},
		});
		engines.push({
			seen,
			die: (code) => {
				alive = false;
				exit?.(code);
			},
		});
		return {
			postMessage: (message, transfer) => {
				const copy = structuredClone(message);
				seen.push(copy);
				setImmediate(() => {
					if (alive) engine.receive(copy, (transfer ?? []) as EnginePort[]);
				});
			},
			onMessage: (listener) => {
				toMain = listener;
			},
			onExit: (listener) => {
				exit = listener;
			},
			kill: () => {
				alive = false;
			},
		};
	};
	return { engines, launch };
}

async function settle(): Promise<void> {
	for (let turn = 0; turn < 100; turn += 1)
		await new Promise((resolve) => setImmediate(resolve));
}

function wired(now: () => number = Date.now) {
	const { engines, launch } = launcher();
	const logged: string[] = [];
	const client = new EngineClient({
		launch,
		settings: () => ({
			limitResume: { enabled: false, message: "" },
			cacheKeep: CACHE_KEEP_OFF,
		}),
		log: (line) => logged.push(line),
		now,
		channel: fakeChannel,
	});
	const hosts: ScriptedHost[] = [];
	// One CLI per open, as one host per Agent is: what main reaches of it.
	const hostNow = () => {
		const opened = hosts.at(-1);
		if (opened !== undefined) return opened;
		const host = new ScriptedHost();
		hosts.push(host);
		return host;
	};
	const records: unknown[] = [];
	/** The held messages main keeps (`keep-held`), handed to each open. */
	let held: readonly HeldRecord[] = [];
	const open = () => {
		const conversation = client.open(
			AGENT,
			{
				kind: "claude",
				bootId: "boot-a",
				cwd: "/home/testuser/project",
				clientVersion: "0.0.0-test",
				started: {},
				resumeThreadId: undefined,
				hostHere: false,
			},
			{
				prepareHost: () => Promise.reject(new Error("not on this machine")),
				cli: () => Promise.reject(new Error("not on this machine")),
				replaceHost: () => Promise.reject(new Error("not on this machine")),
				processEnv: () => Promise.reject(new Error("not on this machine")),
				freshHost: () => false,
				host: () => hostNow(),
				journal: async () => ({
					runtime: hostNow().runtime,
					directory: "/home/testuser/.devhub/agents/a",
				}),
				record: () => undefined,
				setRecord: (record) => records.push(record),
				held: () => held,
				keepHeld: (kept) => {
					held = kept;
				},
				instructions: () => undefined,
			},
		);
		conversation.start();
		return conversation;
	};
	return { client, engines, hosts, logged, open, held: () => held };
}

describe("a conversation in the engine", () => {
	it("follows main's host and tells main its facts, not its transcript", async () => {
		const { client, open, engines } = wired();
		const named: [AgentId, string][] = [];
		client.onSession((agentId, session) => named.push([agentId, session]));
		const conversation = open();
		expect(conversation.facts().observation.status).not.toBe("idle");
		await settle();
		expect(conversation.facts().sessionId).toBe(
			"00000000-0000-4000-8000-000000000001",
		);
		// The session its CLI named, told once though its facts changed more.
		expect(named).toEqual([[AGENT, "00000000-0000-4000-8000-000000000001"]]);
		expect(conversation.facts().observation).toMatchObject({
			status: "idle",
			failure: undefined,
		});
		const { transcript } = await conversation.snapshot();
		expect(transcript.session.sessionId).toBe(
			"00000000-0000-4000-8000-000000000001",
		);
		// What reached main from the engine: no events, no entries.
		expect(engines).toHaveLength(1);
	});

	it("records on main's host of another machine when it became idle, and reads it back there", async () => {
		const { open, hosts } = wired();
		open();
		await settle();
		expect(hosts[0]!.marks).toEqual([{ offset: expect.any(Number), ago: 0 }]);
		expect(await hosts[0]!.lastActivity()).toMatchObject({
			idle: { offset: hosts[0]!.marks[0]!.offset },
		});
	});

	it("reads the journal's bytes from their own port, none of them passing main", async () => {
		const { open, engines, hosts } = wired();
		const conversation = open();
		await settle();
		expect(conversation.facts().observation.status).toBe("idle");
		expect(hosts[0]!.streams.map((each) => each.fromOffset)).toEqual([0]);
		const told = engines[0]!.seen.map((message) => message.type);
		expect(told).toContain("stream-port");
		expect(told).not.toContain("stream-end");
		// The bytes went on the port: nothing main sent the engine carried them.
		const sentBytes = JSON.stringify(engines[0]!.seen).length;
		expect(sentBytes).toBeLessThan(hosts[0]!.journal.at(-1)!.offset);
	});

	it("is lost when its stream's process ends under it, and the round's reattach follows on from where it was", async () => {
		const { open, engines, hosts } = wired();
		const conversation = open();
		await settle();
		const reached = hosts[0]!.journal.at(-1)!.offset;
		hosts[0]!.lose();
		await settle();
		expect(
			engines[0]!.seen.filter((message) => message.type === "stream-end"),
		).toHaveLength(1);
		// Main is told at once, not at the round's next call.
		expect(conversation.facts().observation).toMatchObject({
			status: "unknown",
			failure: { code: "conversation_host_lost" },
		});
		conversation.reattach();
		await settle();
		expect(hosts[0]!.streams.map((each) => each.fromOffset)).toEqual([
			0,
			reached,
		]);
		// Found again once the new stream follows the journal: its first
		// byte, the newline before the offset, with no new line to read.
		expect(conversation.facts().observation).toMatchObject({
			status: "idle",
			failure: undefined,
		});
	});

	it("is stopped by main's machine not answering, and followed again by Retry and the round's reattach", async () => {
		const { open, hosts } = wired();
		// The host main opens for it, whose input log times out once.
		const host = new ScriptedHost();
		const read = host.sentLog.bind(host);
		let refused = false;
		host.sentLog = () => {
			if (refused) return read();
			refused = true;
			return Promise.reject(portFailure("timed_out"));
		};
		hosts.push(host);
		const conversation = open();
		await settle();
		// What main reads of it comes with the round's call, which does not follow it again.
		conversation.reattach();
		await settle();
		expect(conversation.facts().observation.failure).toEqual({
			code: "conversation_failed",
			detail: "マシンが時間内に応答しませんでした。terminal runtime timed out",
			retryable: true,
		});
		await conversation.followAgain();
		await settle();
		expect(conversation.facts().observation.failure).toBeUndefined();
		conversation.reattach();
		await settle();
		expect(conversation.facts().observation).toMatchObject({
			status: "idle",
			failure: undefined,
		});
		expect(conversation.facts().sessionId).toBe(
			"00000000-0000-4000-8000-000000000001",
		);
	});

	it("carries a call out and gives its failure back as the same kind of failure", async () => {
		const { open, hosts } = wired();
		const conversation = open();
		await settle();
		await conversation.submit("Run pwd with Bash", []);
		await settle();
		expect(hosts[0]!.written.map((each) => JSON.parse(each.line).type)).toEqual(
			["control_request", "control_request", "user"],
		);
		const { transcript } = await conversation.snapshot();
		expect(transcript.requests).toHaveLength(1);
		const refused = await conversation
			.startEditingPending("nope" as never)
			.catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(ConversationRefused);
	});

	it("sends a page its snapshot and then its events over the page's port, in batches", async () => {
		const { client, open } = wired();
		const conversation = open();
		const port = fakePort();
		client.attachPage(port);
		await settle();
		port.say({ type: "attach", agentId: AGENT, rid: 1 });
		await settle();
		const attached = port.received[0];
		expect(attached).toMatchObject({ type: "attached", rid: 1 });
		const from = (attached as { revision: number }).revision;
		await conversation.submit("Run pwd with Bash", []);
		await settle();
		const events = port.received
			.slice(1)
			.flatMap((message) => (message.type === "events" ? message.batch : []));
		expect(events.length).toBeGreaterThan(3);
		expect(port.received.length).toBeLessThan(events.length + 1);
		expect(events.map(([, revision]) => revision)).toEqual(
			events.map((_, index) => from + 1 + index),
		);
		const types = events.map(
			([, , event]) => (event as ConversationEvent).type,
		);
		expect(types).toContain("request-opened");
	});

	it("answers an attach that overtook main's open once the conversation is open", async () => {
		const { client, open } = wired();
		const port = fakePort();
		client.attachPage(port);
		await settle();
		port.say({ type: "attach", agentId: AGENT, rid: 7 });
		await settle();
		expect(port.received).toEqual([]);
		open();
		await settle();
		expect(port.received[0]).toMatchObject({ type: "attached", rid: 7 });
	});
});

describe("an engine that ends", () => {
	it("fails what it held, reads as nobody following, and is started again with every conversation", async () => {
		const { client, engines, open } = wired();
		let restarted = 0;
		client.onRestarted(() => {
			restarted += 1;
		});
		const named: string[] = [];
		client.onSession((_agentId, session) => named.push(session));
		const conversation = open();
		await settle();
		const held = conversation.snapshot();
		engines[0]!.die(9);
		await expect(held).rejects.toThrow(/exit code 9/);
		expect(conversation.facts().observation).toMatchObject({
			status: "unknown",
			failure: { code: "conversation_host_lost" },
		});
		expect(restarted).toBe(1);
		expect(engines).toHaveLength(2);
		expect(engines[1]!.seen.map((message) => message.type)).toEqual([
			"settings",
			"open",
		]);
		await settle();
		// The new engine replayed the journal: the conversation is as it was.
		expect(conversation.facts().observation).toMatchObject({
			status: "idle",
			failure: undefined,
		});
		const { transcript } = await conversation.snapshot();
		expect(transcript.session.sessionId).toBe(
			"00000000-0000-4000-8000-000000000001",
		);
		// Replayed to the session it had: not told of it again.
		expect(named).toEqual(["00000000-0000-4000-8000-000000000001"]);
	});

	it("has main keep the held messages, and holds them again when it is started again", async () => {
		const { engines, open, held } = wired();
		const conversation = open();
		await settle();
		await conversation.submit("Run pwd with Bash", []);
		await settle();
		// The permission request is open: the person's next words are held,
		// and main has them on disk before the submit settles.
		await conversation.submit("and then ls", []);
		expect(held().map((each) => each.text)).toEqual(["and then ls"]);
		engines[0]!.die(9);
		await settle();
		expect(engines).toHaveLength(2);
		const { transcript } = await conversation.snapshot();
		expect(transcript.pending.map((each) => each.text)).toEqual([
			"and then ls",
		]);
	});

	it("is given up on after ending three times in a minute", async () => {
		let at = 0;
		const { client, engines, logged, open } = wired(() => at);
		let gaveUp = 0;
		client.onGaveUp(() => {
			gaveUp += 1;
		});
		open();
		await settle();
		engines[0]!.die(1);
		at += 1000;
		engines[1]!.die(1);
		at += 1000;
		engines[2]!.die(1);
		expect(gaveUp).toBe(1);
		expect(client.available).toBe(false);
		expect(engines).toHaveLength(3);
		expect(logged.at(-1)).toMatch(/run in main from now on/);
	});

	it("is started again without limit when its ends are a minute apart", () => {
		let at = 0;
		const { client, engines, open } = wired(() => at);
		open();
		for (let n = 0; n < 5; n += 1) {
			engines.at(-1)!.die(1);
			at += 61_000;
		}
		expect(client.available).toBe(true);
		expect(engines).toHaveLength(6);
	});
});

describe("a failure crossing the wire", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("keeps its class, its words and, for the host link, its code and offset", () => {
		// A clock that has moved on each time it is read, as it may between
		// any two lines on a loaded machine: what crossed is the failure as
		// it was made, not one made again now.
		let now = 1_700_000_000_000;
		vi.spyOn(Date, "now").mockImplementation(() => (now += 1));
		const link = errorFromWire(
			structuredClone(
				errorToWire(new HostLinkFailure("stream_lost", "gone", 120)),
			),
		);
		expect(link).toBeInstanceOf(HostLinkFailure);
		expect(link).toMatchObject({ code: "stream_lost", offset: 120 });
		const sent = new ConversationRefused("Not now.");
		const refused = errorFromWire(structuredClone(errorToWire(sent)));
		expect(refused).toBeInstanceOf(ConversationRefused);
		expect(refused).toEqual(sent);
		const plain = errorFromWire(
			structuredClone(errorToWire(new TypeError("odd"))),
		);
		expect(plain).toMatchObject({ name: "TypeError", message: "odd" });
	});
});

describe("the CLI an engine's host starts", () => {
	const codex = { kind: "codex", command: "codex", args: [] } as const;

	it("is made from main's answer about its environment at each start", async () => {
		const asked: string[] = [];
		let env = { A: "1" };
		const cliOn = engineCliOn((question) => {
			asked.push(question.kind);
			return Promise.resolve(
				question.kind === "cli"
					? codex
					: question.kind === "process-env"
						? env
						: null,
			);
		});
		expect((await cliOn([])).env).toEqual({ A: "1" });
		env = { A: "2" };
		expect((await cliOn([])).env).toEqual({ A: "2" });
		// Last, whether that environment is the running host's.
		expect(asked).toEqual([
			"cli",
			"process-env",
			"fresh-host",
			"cli",
			"process-env",
			"fresh-host",
		]);
	});

	it("is made from the profile main says the Agent has at each start: a switch of profile is a restart", async () => {
		let cli: { kind: "codex"; command: string; args: string[] } = {
			...codex,
			args: [],
		};
		const cliOn = engineCliOn((question) =>
			Promise.resolve(
				question.kind === "cli"
					? cli
					: question.kind === "process-env"
						? {}
						: null,
			),
		);
		expect((await cliOn([])).file).toBe("codex");
		cli = { kind: "codex", command: "codex-work", args: [] };
		expect((await cliOn([])).file).toBe("codex-work");
	});

	it("starts in a host of its own when main says the running host's environment is another (another profile's, statiolake/project-items#331, or account's)", async () => {
		let fresh = false;
		const cliOn = engineCliOn((question) =>
			Promise.resolve(
				question.kind === "cli"
					? codex
					: question.kind === "process-env"
						? {}
						: question.kind === "fresh-host"
							? fresh
							: null,
			),
		);
		expect((await cliOn([])).freshHost).toBeUndefined();
		fresh = true;
		expect((await cliOn([])).freshHost).toBe(true);
	});

	it("is not made when main refuses its environment, and the refusal is what the start fails with", async () => {
		const asked: string[] = [];
		const cliOn = engineCliOn((question) => {
			asked.push(question.kind);
			return question.kind === "cli"
				? Promise.resolve({ kind: "claude", command: "claude", args: [] })
				: question.kind === "process-env"
					? Promise.reject(
							new Error("The profile Claude gives a key as plain text"),
						)
					: Promise.resolve(null);
		});
		await expect(cliOn([])).rejects.toThrow(
			"The profile Claude gives a key as plain text",
		);
		// Nothing after it is asked: no account, no backend, no CLI.
		expect(asked).toEqual(["cli", "process-env"]);
	});
});
