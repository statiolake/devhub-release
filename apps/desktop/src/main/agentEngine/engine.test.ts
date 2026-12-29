/**
 * The conversation engine and main's client of it, wired back to back as
 * the utility process wires them, with every message structured-cloned as
 * it would be crossing processes. The CLI is the permission fixture's,
 * scripted; its host is main's (an Agent on another machine), so the writes
 * cross too, and its journal is a stream main starts whose bytes come to the
 * engine on a port of their own.
 */

import { memoryRecords } from "../agent/conversation/limitResume.testKit.js";
import { NO_FORK } from "../agent/conversation/ports.testKit.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	pendingId,
	type ConversationEvent,
	type PendingMessage,
	requestId,
} from "../../model/conversation.js";
import type { AgentId } from "../../model/ids.js";
import { Refusal } from "../../model/refusal.js";
import {
	settle,
	scriptedCli,
} from "../agent/conversation/conversation.testKit.js";
import {
	FakeHost,
	FakeMachine,
} from "../agent/conversation/fakeHost.testKit.js";
import type { RestartedCli } from "../agent/conversation/hostLink.js";
import { NO_GOAL_JUDGE } from "../agent/conversation/ports.testKit.js";
import {
	CONVERSATION_FAILURES,
	ConversationRefused,
} from "../agent/conversation/failures.js";
import { HostLinkFailure } from "../agent/conversation/hostFailure.js";
import { portFailure } from "../terminal/ports.js";
import type { ConversationServices } from "./engineAnswers.js";
import { fakeChannel, launcher } from "./engine.testKit.js";
import { HostStreams } from "./streamedHost.testKit.js";
import type { EnginePort } from "./enginePages.js";
import {
	errorFromWire,
	errorToWire,
	type EngineToPage,
	type PageToEngine,
} from "./protocol.js";
import { engineClient } from "./inMain.testKit.js";

const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1" as AgentId;

/** The permission fixture's CLI behind main's host, whose journal is a stream on its machine. */
function scriptedHost() {
	const host = new FakeHost();
	const streams = new HostStreams(host);
	scriptedCli(host);
	return Object.assign(host, { streams });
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

/** `machine`: this one, where an Agent opened with `hostHere` is. */
function wired(machine?: FakeMachine) {
	const { engines, launch } = launcher(
		undefined,
		machine === undefined ? undefined : () => machine,
	);
	const here = launcher();
	const client = engineClient({
		launch,
		here: here.launch,
		channel: fakeChannel,
	});
	const hosts: ReturnType<typeof scriptedHost>[] = [];
	// One CLI per open, as one host per Agent is: what main reaches of it.
	const hostNow = () => {
		const opened = hosts.at(-1);
		if (opened !== undefined) return opened;
		const host = scriptedHost();
		hosts.push(host);
		return host;
	};
	/** The held messages, as they are on disk. */
	const disk = memoryRecords<readonly PendingMessage[]>();
	const open = (here?: Partial<ConversationServices>) => {
		const conversation = client.conversation(AGENT, disk, () => undefined);
		conversation.open(
			{
				kind: "claude",
				bootId: "boot-a",
				started: {},
				hostHere: here !== undefined,
			},
			{
				prepareHost: () => Promise.reject(new Error("not on this machine")),
				cli: () => Promise.reject(new Error("not on this machine")),
				cliStarted: () => undefined,
				mayWrite: async () => undefined,
				replaceHost: () => Promise.reject(new Error("not on this machine")),
				host: () => hostNow(),
				journal: async () => ({
					runtime: hostNow().streams,
					directory: "/home/testuser/.devhub/agents/a",
				}),
				goalJudge: NO_GOAL_JUDGE,
				codex: () => undefined,
				asides: NO_FORK,
				...here,
			},
		);
		return conversation;
	};
	return {
		client,
		engines,
		/** The engine that runs in main. */
		here: here.engines,
		hosts,
		open,
		held: () => disk.get(AGENT) ?? [],
	};
}

describe("a conversation in the engine", () => {
	it("follows main's host and tells main its facts, not its transcript", async () => {
		const { client, open, engines } = wired();
		const named: [AgentId, string][] = [];
		client.onSession((agentId, session) => named.push([agentId, session]));
		const conversation = open();
		expect(conversation.facts().observation.status).not.toBe("idle");
		expect(conversation.facts().journalRead).toBe(false);
		await settle();
		expect(conversation.facts().journalRead).toBe(true);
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

	it("starts an Agent of this machine again as main composes its CLI, and hands that whole to a host in its place", async () => {
		const machine = new FakeMachine();
		scriptedCli(machine.host);
		const sessions: (readonly string[])[] = [];
		const replaced: unknown[] = [];
		const cli: RestartedCli = {
			file: "/bin/own-claude",
			args: ["--model", "m"],
			env: { CLAUDE_CONFIG_DIR: "/accounts/b" },
			secrets: { OWN_KEY: "/home/user/.devhub/secrets/a.OWN_KEY" },
			freshHost: true,
		};
		const conversation = wired(machine).open({
			prepareHost: async () => ({
				directory: "/home/user/.devhub/agents/a",
				codex: undefined,
			}),
			cli: async (session) => {
				sessions.push(session);
				return cli;
			},
			replaceHost: async (given) => {
				replaced.push(given);
			},
		});
		await settle();
		// No CLI answers in the host in its place: what it is asked for is all.
		conversation.restart().catch(() => undefined);
		await vi.waitFor(() => expect(replaced).toEqual([cli]));
		expect(sessions).toEqual([
			["--resume", "00000000-0000-4000-8000-000000000001"],
		]);
	});

	it("has told main what a command made of the conversation when it answers it", async () => {
		const { open } = wired();
		const conversation = open();
		await settle();
		await conversation.submit("Run pwd with Bash", []);
		await settle();
		expect(conversation.facts().observation.status).toBe("waiting");
		await conversation.command({
			kind: "answer",
			request: requestId("perm-1"),
			answer: { kind: "choice", choiceId: "allow", text: undefined },
		});
		expect(conversation.facts().observation.status).not.toBe("waiting");
	});

	it("says who goes on with it after a usage limit as main last said, a new engine too", async () => {
		const { client, engines, open, hosts } = wired();
		client.membersAre(new Set([AGENT]));
		const conversation = open();
		await settle();
		const host = hosts[0]!;
		// What else the engine asks of the CLI (its usage) is not the fixture's.
		host.onWrite = () => undefined;
		host.print({
			type: "assistant",
			message: {
				id: "msg_limit",
				role: "assistant",
				content: [{ type: "text", text: "You've hit your limit" }],
			},
			parent_tool_use_id: null,
			error: "rate_limit",
		});
		host.print({
			type: "rate_limit_event",
			rate_limit_info: {
				status: "rejected",
				resetsAt: Math.floor(Date.now() / 1000) + 3600,
				rateLimitType: "five_hour",
			},
		});
		host.print({
			type: "result",
			subtype: "success",
			num_turns: 1,
			is_error: true,
			result: "You've hit your limit",
		});
		await settle();
		const line = async () =>
			(await conversation.snapshot()).transcript.limitResume;
		expect(await line()).toEqual({ kind: "told" });
		expect(conversation.facts().observation.lastTurn?.stopped).toMatchObject({
			kind: "limit",
			over: false,
		});
		engines[0]!.die(9);
		await settle();
		expect(await line()).toEqual({ kind: "told" });
		// Its task is closed: nobody goes on with it (`[agents] resume_after_limit` is off).
		client.membersAre(new Set());
		await settle();
		expect(await line()).toBeUndefined();
		// The same again is no news.
		const told = engines.at(-1)!.seen.length;
		client.membersAre(new Set());
		expect(engines.at(-1)!.seen).toHaveLength(told);
	});

	it("closed while it waited for a host that never came ends without a failure", async () => {
		const failed = vi.spyOn(console, "error").mockImplementation(() => {});
		let refuse = (_error: unknown): void => undefined;
		const { open } = wired(new FakeMachine());
		const conversation = open({
			prepareHost: () =>
				new Promise((_resolve, reject) => {
					refuse = reject;
				}),
		});
		await settle();
		const closed = conversation.stop();
		refuse(new Refusal("closed before it had started"));
		await closed;
		await settle();
		expect(failed).not.toHaveBeenCalled();
		failed.mockRestore();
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
		expect(hosts[0]!.streams.all.map((each) => each.fromOffset)).toEqual([0]);
		const told = engines[0]!.seen.map((message) => message.type);
		expect(told).toContain("stream-port");
		expect(told).not.toContain("stream-end");
		// The bytes went on the port: nothing main sent the engine carried them.
		const sent = JSON.stringify(engines[0]!.seen);
		expect(hosts[0]!.journal.length).toBeGreaterThan(0);
		for (const { line } of hosts[0]!.journal)
			expect(sent).not.toContain(JSON.stringify(line).slice(1, -1));
	});

	it("is lost when its stream's process ends under it, and the round's reattach follows on from where it was", async () => {
		const { open, engines, hosts } = wired();
		const conversation = open();
		await settle();
		const reached = hosts[0]!.journal.at(-1)!.offset;
		hosts[0]!.streams.lose();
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
		expect(hosts[0]!.streams.all.map((each) => each.fromOffset)).toEqual([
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
		const host = scriptedHost();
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
			reason: {
				message:
					"マシンが時間内に応答しませんでした。 (terminal runtime timed out)",
				shown: "マシンが時間内に応答しませんでした。",
			},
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

	it("has stopped, and nothing went wrong, when the Agent is closed while it is opening", async () => {
		const { open, engines } = wired();
		const conversation = open();
		await conversation.stop();
		await settle();
		const refusals = engines[0]!.seen.flatMap((message) =>
			(message.type === "answer" && !message.ok) ||
			(message.type === "stream-end" && message.error !== undefined)
				? [message.error]
				: [],
		);
		expect(refusals.length).toBeGreaterThan(0);
		for (const refusal of refusals)
			expect(refusal).toMatchObject({
				kind: "named",
				name: "ConversationStopped",
			});
	});

	it("carries a call out and gives its failure back as the same kind of failure", async () => {
		const { open, hosts } = wired();
		const conversation = open();
		await settle();
		await conversation.submit("Run pwd with Bash", []);
		await settle();
		expect(hosts[0]!.inLog.map((each) => JSON.parse(each.line).type)).toEqual([
			"control_request",
			"control_request",
			"user",
		]);
		const { transcript } = await conversation.snapshot();
		expect(transcript.requests).toHaveLength(1);
		const refused = await conversation
			.startEditingPending(pendingId("nope"), "window")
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

	it("says whether a page still follows a conversation, after every event up to then", async () => {
		const { client, open } = wired();
		const conversation = open();
		const port = fakePort();
		client.attachPage(port);
		await settle();
		const follows = (rid: number) =>
			port.say({ type: "still-followed", agentId: AGENT, rid });
		follows(1);
		await settle();
		expect(port.received).toEqual([
			{ type: "still-followed", rid: 1, followed: false },
		]);
		port.say({ type: "attach", agentId: AGENT, rid: 2 });
		await settle();
		await conversation.submit("Run pwd with Bash", []);
		// The revision it is at as it answers is the one the attach gives.
		follows(3);
		port.say({ type: "attach", agentId: AGENT, rid: 4 });
		await settle();
		const answered = port.received.findIndex(
			(message) => message.type === "still-followed" && message.rid === 3,
		);
		expect(port.received[answered]).toMatchObject({ followed: true });
		const at = port.received[answered + 1];
		expect(at).toMatchObject({ type: "attached", rid: 4 });
		const before = port.received
			.slice(0, answered)
			.flatMap((message) => (message.type === "events" ? message.batch : []));
		expect(before.length).toBeGreaterThan(0);
		expect(before.at(-1)?.[1]).toBe((at as { revision: number }).revision);
		port.say({ type: "detach", agentId: AGENT });
		follows(5);
		await settle();
		expect(port.received.at(-1)).toEqual({
			type: "still-followed",
			rid: 5,
			followed: false,
		});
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
		await expect(held).rejects.toThrow(/起動し直しています/u);
		expect(conversation.facts().observation).toMatchObject({
			status: "unknown",
			failure: { code: "conversation_host_lost" },
		});
		expect(restarted).toBe(1);
		expect(engines).toHaveLength(2);
		expect(engines[1]!.seen.map((message) => message.type)).toEqual([
			"settings",
			"members",
			"open",
		]);
		await settle();
		// The new engine replayed the journal: the conversation is as it was.
		expect(conversation.facts().observation).toMatchObject({
			status: "idle",
			failure: undefined,
		});
		expect(conversation.facts().journalRead).toBe(true);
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
		expect(await conversation.submit("Run pwd with Bash", [])).toBe("written");
		await settle();
		// The permission request is open: the person's next words are held,
		// and main has them on disk before the submit settles.
		expect(await conversation.submit("and then ls", [])).toBe("waits");
		expect(held().map((each) => each.text)).toEqual(["and then ls"]);
		engines[0]!.die(9);
		await settle();
		expect(engines).toHaveLength(2);
		const { transcript } = await conversation.snapshot();
		expect(transcript.pending.map((each) => each.text)).toEqual([
			"and then ls",
		]);
	});

	it("ended by a quit leaves a message it had not answered held, once, for the next start", async () => {
		const { client, open, held } = wired();
		const conversation = open();
		await settle();
		const id = pendingId("held:late");
		const sent = conversation.send({ id, text: "one", images: [] });
		client.dispose();
		expect(await sent).toEqual({ revision: undefined });
		expect(held().map((each) => [each.id, each.text])).toEqual([[id, "one"]]);
	});

	it("loses no message it was sent and had not answered: main holds it, and the next one sends it once", async () => {
		const { engines, open, held, hosts } = wired();
		const conversation = open();
		await settle();
		const id = pendingId("held:late");
		const sent = conversation.send({
			id,
			text: "Run pwd with Bash",
			images: [],
		});
		// It ends before it has read the message.
		engines[0]!.die(9);
		// It is in what the next one shows, at no revision of the one asked.
		expect(await sent).toEqual({ revision: undefined });
		expect(held().map((each) => [each.id, each.text])).toEqual([
			[id, "Run pwd with Bash"],
		]);
		await settle();
		expect(engines).toHaveLength(2);
		expect(held()).toEqual([]);
		expect(
			hosts[0]!.inLog.filter((each) => each.line.includes("Run pwd with Bash")),
		).toHaveLength(1);
	});

	it("loses none of DevHub's words either: main holds them behind the person's, and lets go of what is taken back", async () => {
		const { engines, open, held, hosts } = wired();
		const conversation = open();
		await settle();
		const one = conversation.say({ text: "one", origin: "orchestrator" });
		const two = conversation.say({ text: "two", origin: "orchestrator" });
		const all = [
			conversation.send({
				id: pendingId("held:person"),
				text: "Run pwd with Bash",
				images: [],
			}),
			conversation.withdraw(one),
		];
		engines[0]!.die(9);
		expect(await Promise.all(all)).toEqual([{ revision: undefined }, true]);
		expect(held().map((each) => each.id)).toEqual(["held:person", two]);
		await settle();
		expect(engines).toHaveLength(2);
		expect(
			hosts[0]!.inLog.some((each) => each.line.includes("Run pwd with Bash")),
		).toBe(true);
		expect(held().map((each) => each.id)).toEqual([two]);
	});

	it("and is given up on hands its conversations to main, and says of none that it is started again", async () => {
		const { client, engines, here, hosts, held, open } = wired();
		let gaveUp = 0;
		client.onGaveUp(() => {
			gaveUp += 1;
		});
		let replaced = 0;
		client.onRestarted(() => {
			replaced += 1;
		});
		const conversation = open();
		await settle();
		engines[0]!.die(1);
		engines[1]!.die(1);
		await settle();
		const asked = conversation.snapshot();
		const id = pendingId("held:last");
		const sent = conversation.send({
			id,
			text: "Run pwd with Bash",
			images: [],
		});
		expect(gaveUp).toBe(0);
		engines[2]!.die(1);
		expect(gaveUp).toBe(1);
		// Pages attach again, to the engine in main.
		expect(replaced).toBe(3);
		expect(here).toHaveLength(1);
		expect(engines).toHaveLength(3);
		const refused: unknown = await asked.catch((error: unknown) => error);
		expect(String(refused)).toMatch(/DevHub 本体で続きます/u);
		const { failure } = conversation.facts().observation;
		expect(failure?.reason?.shown).toMatch(/DevHub 本体で続きます/u);
		for (const said of [String(refused), failure?.reason?.shown])
			expect(said).not.toMatch(/起動し直して/u);
		// The message it had not answered is main's to send.
		expect(await sent).toEqual({ revision: undefined });
		expect(held().map((each) => each.id)).toEqual([id]);
		// The same conversation goes on there, and sends it.
		await settle();
		expect(conversation.facts().observation.failure).toBeUndefined();
		expect((await conversation.snapshot()).transcript.entries).not.toEqual([]);
		expect(
			hosts[0]!.inLog.some((each) => each.line.includes("Run pwd with Bash")),
		).toBe(true);
		expect(held()).toEqual([]);
	});
});

describe("a failure crossing the wire", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it.each(Object.values(CONVERSATION_FAILURES))(
		"of a conversation is its own class on the far side, with words or none: %o",
		(Failure) => {
			for (const reason of ["Not now.", ""]) {
				const sent = new Failure(reason);
				const crossed = errorFromWire(structuredClone(errorToWire(sent)));
				expect(crossed).toBeInstanceOf(Failure);
				expect(crossed).toEqual(sent);
			}
		},
	);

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
		const sent = new ConversationRefused("Not now.", { reported: true });
		const refused = errorFromWire(structuredClone(errorToWire(sent)));
		expect(refused).toBeInstanceOf(ConversationRefused);
		expect(refused).toEqual(sent);
		expect(refused).toMatchObject({ wire: { reported: true } });
		const plain = errorFromWire(
			structuredClone(errorToWire(new TypeError("odd"))),
		);
		expect(plain).toMatchObject({ name: "TypeError", message: "odd" });
	});
});
