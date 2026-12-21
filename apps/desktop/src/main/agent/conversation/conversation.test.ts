/**
 * One conversation, followed live and attached again after a restart.
 *
 * The host here is a fake with the real contract's shape — a journal that
 * grows, an `in.log` that records the offset each write followed — and a
 * scripted CLI behind it that prints the permission fixture's lines one
 * exchange at a time, checking each line DevHub writes against the one the
 * fixture recorded. The adapter is the real Claude adapter.
 */

import { noHostInPlace } from "./hostGroups.testKit.js";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SendLedger } from "../../../model/sendLedger.js";
import {
	UNREAD_TRANSCRIPT,
	applyEvent,
	entryId,
	rewindTargets,
	requestId,
	type ConversationEvent,
	type Transcript,
	resumeAfterStopMessage,
} from "../../../model/conversation.js";
import { errorWire } from "../../../model/wire.js";
import { CONFIG_SCHEMA_VERSION, ConfigStore } from "../../../model/config.js";
import { DEFAULT_PROFILE, profileLocations } from "../../../model/profile.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../../model/testScratch.js";
import { RunningSettings } from "../../shell/runningSettings.js";
import {
	cacheKeepSettingsOf,
	limitResumeSettingsOf,
} from "../../shell/agentWiring.js";
import { CancellationToken, portFailure } from "../../terminal/ports.js";
import { signInFailure, unreachableFailure } from "../../runtime/ssh.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { ConversationRefused } from "./failures.js";
import { ProtocolMismatch, RESTART_MARK } from "./protocolAdapter.js";
import { observeConversation } from "./reading.js";
import {
	HandClock,
	memoryRecords,
	RESUME_OFF,
	RESUME_ON,
	resumeOff,
} from "./limitResumeTestKit.js";
import {
	RESET_MARGIN_MS,
	SOONEST_MS,
	type LimitResumeClock,
	type LimitResumeRecord,
	type LimitResumeSettings,
} from "./limitResume.js";
import {
	AgentConversation,
	SLEEP_MARK,
	hostOn,
	openedLater,
	type ConversationHost,
} from "./conversation.js";
import type { CacheKeepSettings } from "./cacheKeeper.js";
import {
	MAYBE_SENT,
	type HeldKeeping,
	type HeldRecord,
} from "./heldMessages.js";
import {
	HostLink,
	HostLinkFailure,
	type HostRuntime,
	type JournalLine,
	type LastActivity,
	type SentRecord,
} from "./hostLink.js";
import { SENT_LOG_SCRIPT, STREAM_EXIT } from "./hostScript.js";
import type {
	ByteStream,
	ExecRequest,
	ExecResult,
	StreamEnd,
	StreamRequest,
} from "../../runtime/runtime.js";
import { noticeAccount } from "./noticeAccount.testKit.js";
import { NOTICE_WORDS } from "../../../model/noticeWords.js";

const FIXTURE = readFileSync(
	join(
		dirname(fileURLToPath(import.meta.url)),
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

/** A journal and an `in.log`, with the host's contract and none of its processes. */
/** What a lost link's reading says after its reason, while the round follows it again. */
const TRIES_AGAIN =
	" DevHub は毎回試し直し、できるようになれば止まったところから続けます。";

/** No compaction and no sleep: nothing of the cache keeper's in the way. */
const CACHE_KEEP_NONE: CacheKeepSettings = {
	enabled: false,
	leadSeconds: 60,
	minTokens: 20_000,
	sleepIdleAfterSeconds: 0,
};

class FakeHost implements ConversationHost {
	readonly journal: JournalLine[] = [];
	readonly inLog: SentRecord[] = [];
	#size = 0;
	#wake: (() => void) | undefined;
	/** Called with each written line; a scripted CLI answers through `print`. */
	onWrite: (line: string) => void = () => undefined;
	/** Called for a restart, after the mark is in the journal as the real host puts it. */
	onRestart: (args: readonly string[]) => void = () => undefined;
	readonly restarts: {
		args: readonly string[];
		mark: readonly string[];
	}[] = [];
	/** The next restart fails. */
	refuseRestart = false;
	/** The next `lines` stream fails after this many lines, once. */
	failAfter: number | undefined;
	/** The next write fails. */
	refuseWrite = false;
	/** Writes return a turn of the event loop after the CLI has taken them, as a real exec does. */
	slowWrites = false;
	#losing = false;

	/** The stream following now fails, as one the machine stopped answering does. */
	lose(): void {
		this.#losing = true;
		this.#wake?.();
	}

	print(line: string): void {
		this.#size += Buffer.byteLength(`${line}\n`);
		this.journal.push({ line, offset: this.#size });
		this.#wake?.();
	}

	async *lines(
		fromOffset: number,
		cancel: CancellationToken,
		following?: () => void,
	): AsyncGenerator<JournalLine> {
		// Following at once, as `tail` is from past 0 (`HostLink.lines`).
		if (fromOffset > 0) following?.();
		let index = this.journal.findIndex((each) => each.offset > fromOffset);
		if (index < 0) index = this.journal.length;
		let delivered = 0;
		while (!cancel.isCancelled) {
			if (index < this.journal.length) {
				if (this.failAfter !== undefined && delivered === this.failAfter) {
					this.failAfter = undefined;
					throw new HostLinkFailure(
						"stream_lost",
						"the fake stream dropped",
						fromOffset,
					);
				}
				delivered += 1;
				yield this.journal[index++]!;
				continue;
			}
			await new Promise<void>((resolve) => {
				this.#wake = resolve;
				cancel.onCancelled(() => resolve());
			});
			if (this.#losing) {
				this.#losing = false;
				throw new HostLinkFailure(
					"stream_lost",
					"the fake stream dropped",
					fromOffset,
				);
			}
		}
	}

	async write(line: string, afterOffset: number): Promise<void> {
		await Promise.resolve();
		if (this.refuseWrite) {
			this.refuseWrite = false;
			throw new HostLinkFailure(
				"host_gone",
				"the fake host has ended",
				undefined,
			);
		}
		this.inLog.push({ afterOffset, line });
		this.onWrite(line);
		if (this.slowWrites) await new Promise((resolve) => setImmediate(resolve));
	}

	async restart(
		args: readonly string[],
		mark: readonly string[],
	): Promise<void> {
		await Promise.resolve();
		if (this.refuseRestart) {
			this.refuseRestart = false;
			throw new HostLinkFailure(
				"write_failed",
				"the fake host did not start its CLI again",
				undefined,
			);
		}
		this.restarts.push({ args, mark });
		for (const line of mark) this.print(line);
		this.onRestart(args);
	}

	/** The marks of each time the CLI was put to sleep. */
	readonly sleeps: (readonly string[])[] = [];

	/** The next sleep fails as a host that could not stop its CLI does. */
	refuseSleep = false;
	/** The next sleep stops the CLI, but says something it started is still running. */
	leaveRunning = false;
	/** How long ago, in seconds, the journal last changed (`lastActivity`). */
	age: number | undefined;

	async sleep(mark: readonly string[]): Promise<void> {
		await Promise.resolve();
		if (this.refuseSleep) {
			this.refuseSleep = false;
			throw new HostLinkFailure(
				"write_failed",
				"the fake host did not stop its CLI",
				undefined,
			);
		}
		this.sleeps.push(mark);
		for (const line of mark) this.print(line);
		if (this.leaveRunning) {
			this.leaveRunning = false;
			throw new HostLinkFailure(
				"left_running",
				"these processes it started are still running after SIGKILL: 4242",
				undefined,
			);
		}
	}

	/**
	 * DevHub's idle record as the host keeps it (`markIdle`): the offset, and
	 * how many seconds ago it names. `elapse` ages it with the journal.
	 */
	idle: { offset: number; age: number } | undefined;
	/** Each `markIdle`: the journal offset, and how long ago. */
	readonly marks: { offset: number; ago: number }[] = [];

	async lastActivity(): Promise<LastActivity | undefined> {
		if (this.journal.length === 0) return undefined;
		return { journalAge: this.age ?? 0, idle: this.idle };
	}

	async markIdle(offset: number, ago: number): Promise<void> {
		await Promise.resolve();
		this.marks.push({ offset, ago });
		this.idle = { offset, age: ago };
	}

	/**
	 * `seconds` pass on the host while no DevHub follows it: its records age,
	 * and so does the journal, unless something wrote to it since (`age`).
	 */
	elapse(seconds: number): void {
		this.age = (this.age ?? 0) + seconds;
		if (this.idle !== undefined)
			this.idle = { ...this.idle, age: this.idle.age + seconds };
	}

	async sentLog(): Promise<readonly SentRecord[]> {
		return [...this.inLog];
	}

	async journalSize(): Promise<number> {
		return this.#size;
	}
}

/** Prints the fixture's CLI lines up to the next line DevHub is to write, and checks that line when it comes. */
function scriptedCli(host: FakeHost): { readonly remaining: () => number } {
	let next = 0;
	let uuid: string | undefined;
	const printUntilDevHub = () => {
		while (next < FIXTURE.length && FIXTURE[next]!.side === "received") {
			const line = FIXTURE[next]!.line;
			const message = JSON.parse(line);
			host.print(
				message.isReplay === true ? JSON.stringify({ ...message, uuid }) : line,
			);
			next += 1;
		}
	};
	host.onWrite = (line) => {
		const expected = FIXTURE[next];
		if (expected?.side !== "sent")
			throw new Error(`the CLI did not expect a line, got ${line}`);
		const message = JSON.parse(line);
		const recorded = JSON.parse(expected.line);
		if (message.type === "user") {
			expect(message.uuid).toEqual(expect.any(String));
			uuid = message.uuid;
			recorded.uuid = uuid;
		}
		expect(message).toEqual(recorded);
		next += 1;
		printUntilDevHub();
	};
	return { remaining: () => FIXTURE.length - next };
}

async function settle(): Promise<void> {
	for (let turn = 0; turn < 50; turn += 1)
		await new Promise((resolve) => setImmediate(resolve));
}

function recording(): {
	readonly events: { revision: number; event: ConversationEvent }[];
	readonly publish: (revision: number, event: ConversationEvent) => void;
} {
	const events: { revision: number; event: ConversationEvent }[] = [];
	return {
		events,
		publish: (revision, event) => events.push({ revision, event }),
	};
}

/** The permission fixture, lived through: greeted, asked, allowed. */
async function liveTurn(): Promise<{
	host: FakeHost;
	conversation: AgentConversation;
	events: ReturnType<typeof recording>["events"];
}> {
	const host = new FakeHost();
	const cli = scriptedCli(host);
	const { events, publish } = recording();
	const conversation = new AgentConversation(
		host,
		new ClaudeAdapter("boot-a"),
		publish,
		resumeOff(),
	);
	conversation.start();
	await settle();
	await conversation.command({
		kind: "send",
		images: [],
		text: "Run pwd with Bash",
		origin: "person",
	});
	await settle();
	expect(
		conversation.reading().transcript.requests.map((each) => each.id),
	).toEqual(["perm-1"]);
	await conversation.command({
		kind: "answer",
		request: requestId("perm-1"),
		answer: { kind: "choice", choiceId: "allow", text: undefined },
	});
	await settle();
	expect(cli.remaining()).toBe(0);
	return { host, conversation, events };
}

describe("a conversation followed live", () => {
	it("greets the CLI, takes its lines and DevHub's in their order, and ends idle", async () => {
		const { host, conversation } = await liveTurn();
		const { transcript, lost } = conversation.reading();
		expect(lost).toBeUndefined();
		expect(transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(transcript.requests).toEqual([]);
		const sent = host.inLog
			.map(({ line }) => JSON.parse(line))
			.find((message) => message.type === "user");
		expect(transcript.entries.map((each) => each.id)).toEqual([
			`user:${sent.uuid}`,
			"assistant:msg_01:0",
			"tool:toolu_01",
			"assistant:msg_02:0",
			"turn:1",
		]);
		// Each write names how far into the journal the conversation was.
		const after = (text: string) =>
			host.journal.find((each) => each.line.includes(text))!.offset;
		expect(host.inLog.map((each) => each.afterOffset)).toEqual([
			0,
			after('"commands"'),
			after('"subtype":"init"'),
			after("can_use_tool"),
			after('"type":"result"'),
		]);
		await conversation.stop();
	});

	it("publishes every event numbered, and they fold to the transcript it holds", async () => {
		const { conversation, events } = await liveTurn();
		expect(events.map((each) => each.revision)).toEqual(
			events.map((_, index) => index + 1),
		);
		const folded = events.reduce<Transcript>(
			(transcript, { event }) => applyEvent(transcript, event),
			// What it starts from: nothing of its past read yet.
			UNREAD_TRANSCRIPT,
		);
		const { asOf, ...held } = conversation.snapshot().transcript;
		// Stamped with when it was read, which no event says.
		expect(asOf).toEqual(expect.any(Number));
		expect(folded).toEqual(held);
		expect(conversation.snapshot().revision).toBe(events.length);
		await conversation.stop();
	});
});

describe("a conversation attached again after DevHub restarts", () => {
	it("replays to the transcript the live conversation had, without greeting the CLI again", async () => {
		const { host, conversation } = await liveTurn();
		const live = conversation.reading().transcript;
		await conversation.stop();
		const writes = host.inLog.length;

		const again = new AgentConversation(
			host,
			new ClaudeAdapter("boot-b"),
			() => undefined,
			resumeOff(),
		);
		again.start();
		await settle();
		expect(again.reading().transcript).toEqual(live);
		expect(host.inLog).toHaveLength(writes);
		await again.stop();
	});

	it("reads as restoring while it replays the past, so its turns are not work", async () => {
		const { host, conversation } = await liveTurn();
		await conversation.stop();
		const seen: {
			status: string;
			restoring: boolean;
			/** What the page is told: its past is not all there yet. */
			unread: boolean;
		}[] = [];
		const again: AgentConversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot-b"),
			() => {
				const reading = again.reading();
				seen.push({
					status: observeConversation(reading).status,
					restoring: reading.restoring === true,
					unread: reading.transcript.restoring,
				});
			},
			resumeOff(),
		);
		again.start();
		await settle();
		// The past turn ran again: working, and every reading of it restoring.
		expect(seen.some((one) => one.status === "working")).toBe(true);
		expect(
			seen
				.filter((one) => one.status === "working")
				.every((one) => one.restoring && one.unread),
		).toBe(true);
		expect(observeConversation(again.reading()).maintenance).toBeUndefined();
		expect(again.reading().restoring).toBeUndefined();
		// The page is told once the past is all read, and not before.
		expect(seen.at(-1)?.unread).toBe(false);
		expect(again.reading().transcript.restoring).toBe(false);
		await again.stop();
	});

	it("is not restoring on its first launch", async () => {
		const { conversation } = await liveTurn();
		expect(conversation.reading().restoring).toBeUndefined();
		expect(conversation.reading().transcript.restoring).toBe(false);
		await conversation.stop();
	});

	it("replays a request as still open when DevHub had not answered it", async () => {
		const host = new FakeHost();
		scriptedCli(host);
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await settle();
		await conversation.command({
			kind: "send",
			images: [],
			text: "Run pwd with Bash",
			origin: "person",
		});
		await settle();
		await conversation.stop();

		const again = new AgentConversation(
			host,
			new ClaudeAdapter("boot-b"),
			() => undefined,
			resumeOff(),
		);
		again.start();
		await settle();
		expect(again.reading().transcript.requests.map((each) => each.id)).toEqual([
			"perm-1",
		]);
		await again.stop();
	});
});

describe("a command", () => {
	it("that could not be written is refused and leaves no trace", async () => {
		const host = new FakeHost();
		scriptedCli(host);
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await settle();
		const before = conversation.snapshot();
		host.refuseWrite = true;
		await expect(
			conversation.command({
				kind: "send",
				images: [],
				text: "Run pwd with Bash",
				origin: "person",
			}),
		).rejects.toThrow(HostLinkFailure);
		// The same, but for when it was read.
		const after = conversation.snapshot();
		expect({
			...after,
			transcript: { ...after.transcript, asOf: before.transcript.asOf },
		}).toEqual(before);
		await conversation.stop();
	});

	it("that was written answers with the facts' write count, which only rises", async () => {
		const host = new FakeHost();
		scriptedCli(host);
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await settle();
		const before = conversation.facts().written;
		host.onWrite = () => undefined;
		const first = await conversation.command({
			kind: "send",
			images: [],
			text: "one",
			origin: "injection",
		});
		const second = await conversation.command({
			kind: "send",
			images: [],
			text: "two",
			origin: "injection",
		});
		expect(first.written).toBe(before + 1);
		expect(second.written).toBe(first.written + 1);
		expect(conversation.facts().written).toBeGreaterThanOrEqual(second.written);
		await conversation.stop();
	});

	it("counted before a restart is counted again by the replay, so a receipt is still reached", async () => {
		const host = new FakeHost();
		scriptedCli(host);
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await settle();
		host.onWrite = () => undefined;
		const receipt = await conversation.command({
			kind: "send",
			images: [],
			text: "one",
			origin: "injection",
		});
		await conversation.stop();

		const again = new AgentConversation(
			host,
			new ClaudeAdapter("boot-b"),
			() => undefined,
			resumeOff(),
		);
		again.start();
		await settle();
		expect(again.facts().written).toBe(receipt.written);
		await again.stop();
	});
});

describe("a message DevHub injects", () => {
	it("is written under the adapter's id, and the facts the orchestrator reads say it is sending", async () => {
		const host = new FakeHost();
		scriptedCli(host);
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await settle();
		// The CLI takes it in silence: what matters is the line and the facts.
		host.onWrite = () => undefined;
		await conversation.command({
			kind: "send",
			images: [],
			text: "Run pwd with Bash",
			origin: "injection",
		});
		expect(JSON.parse(host.inLog.at(-1)!.line)).toMatchObject({
			devhub_origin: "injection",
		});
		expect(
			conversation.snapshot().transcript.sending.map((one) => one.id),
		).toEqual(["sent:1"]);
		await conversation.stop();
	});
});

describe("the account of what DevHub wrote, broken", () => {
	it("is said by the one fold that keeps it, the adapter's: one notice for each log line, and the turn goes on", async () => {
		const { conversation } = await turns([]);
		const errors: string[] = [];
		const warnings: string[] = [];
		const error = console.error;
		const warn = console.warn;
		console.error = (line: string) => errors.push(line);
		console.warn = (line: string) => warnings.push(line);
		// The ledger loses count while the turn goes: no message it holds is an entry.
		const lost = vi
			.spyOn(SendLedger.prototype, "isEntered")
			.mockReturnValue(false);
		try {
			await conversation.submit("look", []);
			await settle();
		} finally {
			lost.mockRestore();
			console.error = error;
			console.warn = warn;
		}
		const logged = warnings.filter((line) =>
			line.includes("the send ledger broke"),
		);
		// Both checks the ledger lost count on broke it: each is logged once.
		expect(logged).toEqual([
			expect.stringMatching(
				/^\[devhub\] claude [^:]*: the send ledger broke: it refused \(message sent:1 left sending/u,
			),
			expect.stringMatching(
				/^\[devhub\] claude [^:]*: the send ledger broke: it refused \(turn turn:1 answers message sent:1, which is no entry\)/u,
			),
		]);
		expect(errors).toEqual([]);
		// And said once: a notice for each line logged, nothing more.
		const { entries } = conversation.reading().transcript;
		const said = entries.flatMap((entry) =>
			entry.kind === "notice" &&
			entry.text === NOTICE_WORDS.ledgerBroke("Claude").text
				? [noticeAccount(entry)]
				: [],
		);
		expect(said).toEqual(
			logged.map((line) => line.replace(/^\[devhub\] /u, "")),
		);
		// The lines went through: the answer and the turn's end are there.
		expect(entries.map((entry) => entry.kind)).toEqual(
			expect.arrayContaining(["user", "assistant", "turn-end"]),
		);
		expect(
			entries.flatMap((entry) =>
				entry.kind === "turn-end" ? [entry.answers] : [],
			),
		).toEqual([["sent:1"]]);
		await conversation.stop();
	});
});

describe("a setting chosen", () => {
	it("writes the lines that set it and takes them back as sent, so the CLI's answer is expected", async () => {
		const host = new FakeHost();
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await settle();
		await conversation.configure("model", "opus");
		expect(JSON.parse(host.inLog.at(-1)!.line)).toEqual({
			type: "control_request",
			request_id: "boot-a:2",
			request: { subtype: "set_model", model: "opus" },
		});
		host.print(
			JSON.stringify({
				type: "control_response",
				response: { subtype: "success", request_id: "boot-a:2" },
			}),
		);
		await settle();
		expect(conversation.reading().transcript.session.model.current).toBe(
			"opus",
		);
		await conversation.stop();
	});
});

describe("a line printed while DevHub's write is still in flight", () => {
	it("is fed only after that write has been taken back as sent, so an answer never precedes its question", async () => {
		const host = new FakeHost();
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await settle();
		// The CLI answers inside the write, before the write has returned: the
		// journal has the answer before the caller could have called `sent`.
		host.slowWrites = true;
		host.onWrite = (line) => {
			const { request_id } = JSON.parse(line) as { request_id: string };
			host.print(
				JSON.stringify({
					type: "control_response",
					response: { subtype: "success", request_id },
				}),
			);
		};
		await conversation.configure("mode", "plan");
		await settle();
		const { transcript } = conversation.reading();
		expect(transcript.state.phase).not.toBe("broken");
		expect(transcript.session.mode.current).toBe("plan");
		await conversation.stop();
	});
});

describe("a line the adapter cannot read", () => {
	it("is skipped by Claude's adapter: said once, and the conversation goes on", async () => {
		const { host, conversation } = await turns(["first"]);
		host.print(BRITTLE_LINE);
		await settle();
		const { transcript } = conversation.reading();
		expect(transcript.state).toMatchObject({ phase: "ready" });
		expect(transcript.entries.at(-1)).toMatchObject({
			kind: "notice",
			level: "warning",
			detail: expect.stringContaining(
				"assistant.message.content: expected an array",
			) as string,
		});
		await conversation.submit("second", []);
		await settle();
		expect(
			conversation
				.reading()
				.transcript.entries.filter((each) => each.kind === "turn-end"),
		).toHaveLength(2);
		await conversation.stop();
	});

	it("breaks the conversation where it lands when an adapter throws: shown, and no further input taken", async () => {
		const host = new FakeHost();
		const { events, publish } = recording();
		const conversation = new AgentConversation(
			host,
			new BrittleAdapter("boot-a"),
			publish,
			resumeOff(),
		);
		conversation.start();
		await settle();
		host.print(BRITTLE_LINE);
		await settle();
		const { state } = conversation.reading().transcript;
		expect(state).toEqual({
			phase: "broken",
			failure: {
				code: "protocol_mismatch",
				detail: "assistant.message.content: expected an array",
			},
		});
		expect(events.at(-1)?.event).toEqual({ type: "state", state });
		expect(
			await drawnAs(conversation.command({ kind: "interrupt" })),
		).toMatchObject({
			code: "conversation_stopped",
			detail: expect.stringMatching(
				/もう入力を受け付けません: assistant.message.content/,
			) as string,
		});
		await conversation.stop();
	});
});

describe("a journal stream that is lost", () => {
	it("is read as lost, and attaching again continues from where it stopped", async () => {
		const host = new FakeHost();
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		host.failAfter = 1;
		host.print(
			JSON.stringify({
				type: "system",
				subtype: "init",
				session_id: "s",
				cwd: "/w",
				model: "m",
			}),
		);
		host.print(JSON.stringify({ type: "hologram" }));
		conversation.start();
		await settle();
		expect(conversation.reading().lost?.code).toBe("stream_lost");
		expect(conversation.reading().transcript.session.sessionId).toBe("s");
		expect(conversation.reading().transcript.entries).toEqual([]);

		conversation.reattach();
		await settle();
		expect(conversation.reading().lost).toBeUndefined();
		// The second line, once — neither lost nor repeated.
		expect(
			conversation.reading().transcript.entries.map((each) => each.kind),
		).toEqual(["notice"]);
		await conversation.stop();
	});
});

describe("a host that could not be opened", () => {
	it("is this Agent's failure, read from its conversation, and not a round's", async () => {
		const conversation = new AgentConversation(
			openedLater(() => Promise.reject(new Error("the machine has no home"))),
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await settle();
		expect(conversation.reading().crashed?.message).toBe(
			"the machine has no home",
		);
		await conversation.stop();
	});

	it("is lost while its machine does not answer, and opened by the round's next attach", async () => {
		const host = new FakeHost();
		let opened = 0;
		const conversation = new AgentConversation(
			openedLater(() => {
				opened += 1;
				return opened === 1
					? Promise.reject(portFailure("timed_out"))
					: Promise.resolve(host);
			}),
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await settle();
		expect(conversation.reading().crashed).toBeUndefined();
		expect(conversation.facts().observation.failure).toEqual({
			code: "conversation_host_lost",
			detail: `DevHub はこのエージェントのホストを開けませんでした: マシンが時間内に応答しませんでした。terminal runtime timed out${TRIES_AGAIN}`,
		});
		conversation.reattach();
		host.print(JSON.stringify({ type: "hologram" }));
		await settle();
		expect(opened).toBe(2);
		expect(conversation.facts().observation.failure).toBeUndefined();
		expect(
			conversation.reading().transcript.entries.map((each) => each.kind),
		).toEqual(["notice"]);
		await conversation.stop();
	});

	it("is opened once, by the first thing that needs it", async () => {
		const host = new FakeHost();
		let opened = 0;
		const conversation = new AgentConversation(
			openedLater(() => {
				opened += 1;
				return Promise.resolve(host);
			}),
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await settle();
		host.print(JSON.stringify({ type: "hologram" }));
		await settle();
		expect(opened).toBe(1);
		expect(conversation.reading().transcript.entries).toHaveLength(1);
		await conversation.stop();
	});
});

describe("a failure that is neither the host's nor the protocol's", () => {
	it("stops the conversation and is read as a failure of this Agent, not of the round", async () => {
		const host = new FakeHost();
		host.sentLog = () => Promise.reject(new TypeError("a bug of DevHub's own"));
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await settle();
		const reading = conversation.reading();
		expect(reading.crashed).toBeInstanceOf(TypeError);
		expect(reading.crashed?.message).toBe("a bug of DevHub's own");
		// It does not start again on its own, and it takes no input.
		conversation.reattach();
		await expect(conversation.command({ kind: "interrupt" })).rejects.toThrow(
			/a bug of DevHub's own/,
		);
		await conversation.stop();
	});
});

/**
 * DevHub stopped following because a machine's failure reached the
 * conversation other than through the host's link, which takes the ones it
 * meets as its own (`linkFailure`: lost, and followed again by the round —
 * "a command the machine did not answer", below). The fake host here hands
 * one on as it is. Retry (`followAgain`) clears it, and the round's
 * `reattach` — the one place that follows again — does the rest.
 */
describe("following again after the machine failed it", () => {
	const TIMED_OUT =
		"マシンが時間内に応答しませんでした。terminal runtime timed out";

	/** A host whose input log cannot be read the first `times` it is asked. */
	function timingOut(times: number, failure = () => portFailure("timed_out")) {
		const host = new FakeHost();
		const read = host.sentLog.bind(host);
		let left = times;
		host.sentLog = () => {
			if (left === 0) return read();
			left -= 1;
			return Promise.reject(failure());
		};
		return host;
	}

	function conversationOn(host: FakeHost): AgentConversation {
		return new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
	}

	const kinds = (conversation: AgentConversation) =>
		conversation.reading().transcript.entries.map((each) => each.kind);

	it("is offered for it, and clears the failure without following until the round does", async () => {
		const host = timingOut(1);
		const conversation = conversationOn(host);
		conversation.start();
		await settle();
		expect(conversation.facts().observation.failure).toEqual({
			code: "conversation_failed",
			detail: TIMED_OUT,
			retryable: true,
		});
		// The round alone does not follow a conversation that stopped.
		conversation.reattach();
		await settle();
		expect(conversation.reading().crashed).toBeDefined();

		await conversation.followAgain();
		expect(conversation.facts().observation.failure).toBeUndefined();
		host.print(JSON.stringify({ type: "hologram" }));
		await settle();
		expect(kinds(conversation)).toEqual([]);

		conversation.reattach();
		await settle();
		expect(conversation.reading().crashed).toBeUndefined();
		expect(kinds(conversation)).toEqual(["notice"]);
		// Followed once: a later round leaves a followed conversation alone.
		conversation.reattach();
		host.print(JSON.stringify({ type: "hologram-2" }));
		await settle();
		expect(kinds(conversation)).toEqual(["notice", "notice"]);
		await conversation.stop();
	});

	it("comes back with the new reason when following fails again", async () => {
		let failures = 0;
		const host = timingOut(2, () =>
			++failures === 1
				? portFailure("timed_out")
				: portFailure("unavailable", { detail: "ssh: connection refused" }),
		);
		const conversation = conversationOn(host);
		conversation.start();
		await settle();
		await conversation.followAgain();
		conversation.reattach();
		await settle();
		expect(conversation.facts().observation.failure).toEqual({
			code: "conversation_failed",
			detail: "マシンを使用できません。ssh: connection refused",
			retryable: true,
		});
		// And it can be asked again.
		await conversation.followAgain();
		conversation.reattach();
		await settle();
		expect(conversation.facts().observation.failure).toBeUndefined();
		await conversation.stop();
	});

	it("is not offered for DevHub's own failure, and refused when asked", async () => {
		const host = new FakeHost();
		host.sentLog = () => Promise.reject(new TypeError("a bug of DevHub's own"));
		const conversation = conversationOn(host);
		conversation.start();
		await settle();
		expect(conversation.facts().observation.failure).toEqual({
			code: "conversation_failed",
			detail: "a bug of DevHub's own",
		});
		await expect(conversation.followAgain()).rejects.toThrow(
			/DevHub 自身の失敗でこの会話を追うのをやめました/u,
		);
		expect(conversation.reading().crashed?.message).toBe(
			"a bug of DevHub's own",
		);
		await conversation.stop();
	});

	it("asks nothing of a conversation nothing stopped", async () => {
		const host = new FakeHost();
		const conversation = conversationOn(host);
		conversation.start();
		await settle();
		await conversation.followAgain();
		conversation.reattach();
		host.print(JSON.stringify({ type: "hologram" }));
		await settle();
		expect(kinds(conversation)).toEqual(["notice"]);
		await conversation.stop();
	});

	it("does not bring back a conversation that was stopped", async () => {
		const host = timingOut(1);
		const conversation = conversationOn(host);
		conversation.start();
		await settle();
		await conversation.stop();
		await expect(conversation.followAgain()).rejects.toThrow(
			/DevHub はもうこの会話を追っていません/u,
		);
		conversation.reattach();
		host.print(JSON.stringify({ type: "hologram" }));
		await settle();
		expect(kinds(conversation)).toEqual([]);
	});

	it("puts an idle CLI to sleep in its time again, though no line comes to say it is idle", async () => {
		const host = new FakeHost();
		answeringCli(host);
		// The first record fails once everything the CLI said has been read.
		const recorded = host.markIdle.bind(host);
		let refuse: ((failure: Error) => void) | undefined;
		host.markIdle = (offset, ago) =>
			refuse === undefined
				? new Promise<void>((_resolve, reject) => {
						refuse = reject;
					})
				: recorded(offset, ago);
		const clock = new HandClock(Date.now());
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
			{
				settings: () => ({
					enabled: false,
					leadSeconds: 60,
					minTokens: 20_000,
					sleepIdleAfterSeconds: 3600,
				}),
				clock,
			},
		);
		conversation.start();
		await settle();
		expect(conversation.sleepDueAt()).toBeDefined();
		refuse!(portFailure("timed_out"));
		await settle();
		expect(conversation.reading().crashed).toBeDefined();
		expect(conversation.sleepDueAt()).toBeUndefined();
		await conversation.followAgain();
		conversation.reattach();
		await settle();
		expect(conversation.sleepDueAt()).toBeDefined();
		clock.advance(3_600_000);
		await settle();
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		await conversation.stop();
	});

	it("follows with one loop after a failure outside the loop, once that loop has ended", async () => {
		const host = new FakeHost();
		answeringCli(host);
		// How many streams of the journal are open at once: never two.
		const follow = host.lines.bind(host);
		let open = 0;
		let most = 0;
		host.lines = async function* (fromOffset, cancel) {
			open += 1;
			most = Math.max(most, open);
			try {
				yield* follow(fromOffset, cancel);
			} finally {
				open -= 1;
			}
		};
		let refuse: ((failure: Error) => void) | undefined;
		host.markIdle = () =>
			new Promise<void>((_resolve, reject) => {
				refuse ??= reject;
			});
		const conversation = conversationOn(host);
		conversation.start();
		await settle();
		const entries = kinds(conversation).length;
		expect(refuse).toBeDefined();
		refuse!(portFailure("timed_out"));
		while (conversation.reading().crashed === undefined)
			await Promise.resolve();
		// Asked, and a round, while the loop the failure cancelled is still unwinding.
		void conversation.followAgain();
		conversation.reattach();
		await settle();
		conversation.reattach();
		await settle();
		host.print(JSON.stringify({ type: "hologram" }));
		await settle();
		expect(conversation.reading().crashed).toBeUndefined();
		// The line, once: one loop feeds the adapter.
		expect(kinds(conversation).slice(entries)).toEqual(["notice"]);
		expect(most).toBe(1);
		await conversation.stop();
	});

	it("is stopped only once the idle record it began writing is written", async () => {
		const host = new FakeHost();
		answeringCli(host);
		let write: (() => void) | undefined;
		host.markIdle = () =>
			new Promise<void>((resolve) => {
				write ??= resolve;
			});
		const conversation = conversationOn(host);
		conversation.start();
		await settle();
		expect(write).toBeDefined();
		let stopped = false;
		const stopping = conversation.stop().then(() => {
			stopped = true;
		});
		await settle();
		expect(stopped).toBe(false);
		write!();
		await stopping;
		expect(stopped).toBe(true);
	});
});

/**
 * A machine for a real `HostLink`: every command it is asked to run answered
 * as the host's scripts would, unless `refuse` names a failure for it; the
 * journal a stream of what is `print`ed.
 */
class FakeMachine implements HostRuntime {
	readonly where = " on the fake";
	readonly written: SentRecord[] = [];
	#journal = Buffer.alloc(0);
	readonly #streams: {
		readonly push: (chunk: Buffer) => void;
		readonly end: (end: StreamEnd) => void;
	}[] = [];
	/** Every command asked, by what it read or wrote ("sent-log", "write", ...). */
	readonly asked: string[] = [];
	/**
	 * What the next commands meet instead of an answer: a failure, or a
	 * promise that settles when the test says.
	 */
	refuse: (what: string) => Promise<never> | undefined = () => undefined;
	/** How many streams of the journal were started. */
	streams = 0;
	/** New streams neither follow nor fail, as an ssh slow to connect, until `loseStreams`. */
	holdStreams = false;

	/** Every stream now fails, as one whose ssh went away does. */
	loseStreams(): void {
		for (const stream of this.#streams.splice(0))
			stream.end({
				code: 255,
				signal: null,
				stderr: Buffer.from("ssh: connection lost\n"),
			});
	}

	print(line: string): void {
		const bytes = Buffer.from(`${line}\n`);
		this.#journal = Buffer.concat([this.#journal, bytes]);
		for (const stream of this.#streams) stream.push(bytes);
	}

	/** The host is over: every stream ends as `STREAM_SCRIPT` does then. */
	endHost(): void {
		for (const stream of this.#streams.splice(0))
			stream.end({
				code: STREAM_EXIT.hostOver,
				signal: null,
				stderr: Buffer.alloc(0),
			});
		this.#over = true;
	}

	#over = false;

	static what(argv: readonly string[]): string {
		const [, , script = "", name] = argv;
		if (name === "devhub-agent-write") return "write";
		if (script === SENT_LOG_SCRIPT) return "sent-log";
		if (script.includes("wc -c <")) return "journal-size";
		if (script.includes("tail -c")) return "journal-end";
		if (script.includes("idle.new")) return "mark-idle";
		if (script.includes("stat -c")) return "last-activity";
		return "other";
	}

	exec(request: ExecRequest): Promise<ExecResult> {
		const what = FakeMachine.what(request.argv);
		this.asked.push(what);
		const refused = this.refuse(what);
		if (refused !== undefined) return refused;
		const answer = (stdout: string | Buffer): Promise<ExecResult> =>
			Promise.resolve({
				code: 0,
				signal: null,
				stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout),
				stderr: Buffer.alloc(0),
			});
		switch (what) {
			case "write": {
				const text = Buffer.from(request.stdin!).toString("utf8");
				const space = text.indexOf(" ");
				this.written.push({
					afterOffset: Number(text.slice(0, space)),
					line: text.slice(space + 1, -1),
				});
				return answer("");
			}
			case "sent-log":
				return answer(
					this.written
						.map((each) => `${String(each.afterOffset)} ${each.line}\n`)
						.join(""),
				);
			case "journal-size":
				return answer(`${String(this.#journal.byteLength)}\n`);
			case "journal-end":
				return answer(this.#journal.subarray(Number(request.argv[5]) - 1));
			default:
				return answer("");
		}
	}

	spawnStream(request: StreamRequest): ByteStream {
		this.streams += 1;
		// As `STREAM_SCRIPT` does: from the newline before the offset, and no
		// `tail` at all for a host that is over.
		const from = Number(request.argv[5]);
		const held = this.holdStreams;
		const chunks: Buffer[] =
			this.#over || held
				? []
				: [Buffer.from(this.#journal.subarray(Math.max(0, from - 1)))];
		let wake: (() => void) | undefined;
		let over = false;
		let settle: (end: StreamEnd) => void = () => undefined;
		const ended = new Promise<StreamEnd>((resolve) => (settle = resolve));
		const end = (outcome: StreamEnd) => {
			over = true;
			settle(outcome);
			wake?.();
		};
		const stream = {
			push: (chunk: Buffer) => {
				if (held) return;
				chunks.push(chunk);
				wake?.();
			},
			end,
		};
		if (this.#over)
			queueMicrotask(() =>
				stream.end({
					code: STREAM_EXIT.hostOver,
					signal: null,
					stderr: Buffer.alloc(0),
				}),
			);
		else this.#streams.push(stream);
		const kill = () => {
			const at = this.#streams.indexOf(stream);
			if (at >= 0) this.#streams.splice(at, 1);
			if (!over)
				end({ code: null, signal: "SIGTERM", stderr: Buffer.alloc(0) });
		};
		request.cancel.onCancelled(kill);
		return {
			stdout: (async function* () {
				for (;;) {
					const chunk = chunks.shift();
					if (chunk !== undefined) {
						if (chunk.byteLength > 0) yield chunk;
						continue;
					}
					if (over) return;
					await new Promise<void>((resolve) => (wake = resolve));
				}
			})(),
			ended,
			kill,
		};
	}
}

/**
 * The owner's case: a command DevHub ran on the host's machine that the
 * machine did not answer in time — opening the host, a read on attaching,
 * the idle record, the journal's end at the host's exit. It is the host lost,
 * as a write's is: said on the pane with its reason for as long as it lasts,
 * and followed again by the round, with no Retry and no "Conversation
 * stopped".
 */
describe("a command the machine did not answer", () => {
	const TIMED_OUT =
		"マシンが時間内に応答しませんでした。terminal runtime timed out";
	const STATE = "/state/a";
	const SENT_LOG_LOST = `エージェントホスト (the fake の ${STATE}) で入力ログの読み取りができませんでした: ${TIMED_OUT}`;

	function conversationOn(
		machine: FakeMachine,
		clock: LimitResumeClock = new HandClock(Date.now()),
		published: (event: ConversationEvent) => void = () => undefined,
	): AgentConversation {
		return new AgentConversation(
			hostOn(
				new HostLink(machine, STATE, { pollTenths: 1 }),
				() => ({
					file: "claude",
					args: [],
				}),
				noHostInPlace,
			),
			new ClaudeAdapter("boot-a"),
			(_revision, event) => published(event),
			resumeOff(),
			{ settings: () => CACHE_KEEP_NONE, clock },
		);
	}

	/** `what` fails the first `times` it is asked, and is answered after. */
	function timesOut(
		machine: FakeMachine,
		what: string,
		times = 1,
		failure: () => Error = () => portFailure("timed_out"),
	): void {
		let left = times;
		machine.refuse = (asked) => {
			if (asked !== what || left === 0) return undefined;
			left -= 1;
			return Promise.reject(failure());
		};
	}

	/** What the console said meanwhile, by how. */
	function said(): {
		readonly warned: string[];
		readonly told: string[];
		readonly restore: () => void;
	} {
		const warned: string[] = [];
		const told: string[] = [];
		const { warn, info } = console;
		console.warn = (...args: unknown[]) => warned.push(args.join(" "));
		console.info = (...args: unknown[]) => told.push(args.join(" "));
		return {
			warned,
			told,
			restore: () => {
				console.warn = warn;
				console.info = info;
			},
		};
	}

	let console_: ReturnType<typeof said>;
	beforeEach(() => {
		console_ = said();
	});
	afterEach(() => {
		console_.restore();
	});

	const kinds = (conversation: AgentConversation) =>
		conversation.reading().transcript.entries.map((each) => each.kind);

	const failureOf = (work: Promise<unknown>) =>
		work.then(
			() => undefined,
			(failure: unknown) => failure,
		);

	it("is the link's failure when the machine failed it, read or write alike, and anything else is not", async () => {
		const machine = new FakeMachine();
		const link = new HostLink(machine, STATE);
		for (const code of ["timed_out", "unavailable", "failed"] as const) {
			timesOut(machine, "sent-log", 1, () => portFailure(code));
			const read = await failureOf(link.sentLog());
			expect(read).toBeInstanceOf(HostLinkFailure);
			expect(read).toMatchObject({ code: "read_failed" });
			expect((read as Error).message).toContain(
				`エージェントホスト (the fake の ${STATE}) で入力ログの読み取りができませんでした: `,
			);
		}
		timesOut(machine, "mark-idle");
		expect(await failureOf(link.markIdle(0, 0))).toMatchObject({
			code: "write_failed",
			message: `エージェントホスト (the fake の ${STATE}) でエージェントが待機に入った時刻の記録ができませんでした: ${TIMED_OUT}`,
		});
		timesOut(machine, "write");
		expect(await failureOf(link.write("x", 0))).toMatchObject({
			code: "write_failed",
			message: `エージェントホスト (the fake の ${STATE}) は行を受け取りませんでした: ${TIMED_OUT}`,
		});
		// Not the machine's: DevHub's own, handed on as it is.
		for (const own of [
			() => portFailure("cancelled"),
			() => portFailure("root_missing"),
			() => new TypeError("a bug of DevHub's own"),
		]) {
			const failure = own();
			machine.refuse = () => Promise.reject(failure);
			expect(await failureOf(link.journalSize())).toBe(failure);
			expect(await failureOf(link.write("x", 0))).toBe(failure);
		}
	});

	it("is lost with its reason, said in the log, and the round's next attach follows on, with no Retry", async () => {
		const machine = new FakeMachine();
		timesOut(machine, "sent-log");
		const conversation = conversationOn(machine);
		conversation.start();
		await settle();
		expect(conversation.reading().crashed).toBeUndefined();
		expect(conversation.facts().observation).toEqual({
			status: "unknown",
			activity: undefined,
			failure: {
				code: "conversation_host_lost",
				detail: `${SENT_LOG_LOST}${TRIES_AGAIN}`,
			},
		});
		expect(console_.warned.join("\n")).toContain(
			`(attempt 1; DevHub follows it again each round): ${SENT_LOG_LOST}`,
		);

		conversation.reattach();
		await settle();
		expect(conversation.facts().observation.failure).toBeUndefined();
		expect(conversation.reading().crashed).toBeUndefined();
		expect(console_.told.join("\n")).toContain(
			`is read again, after 1 failed attempt(s): ${SENT_LOG_LOST}`,
		);
		machine.print(JSON.stringify({ type: "hologram" }));
		await settle();
		expect(kinds(conversation)).toEqual(["notice"]);
		// Greeted once: the attach that failed wrote nothing.
		expect(machine.written).toHaveLength(1);
		await conversation.stop();
	});

	it("writes nothing before attaching has read the input log, whatever asks", async () => {
		const machine = new FakeMachine();
		timesOut(machine, "sent-log");
		const conversation = conversationOn(machine);
		conversation.start();
		await settle();
		const unread =
			/DevHub はこの会話をまだホストから読めていないため、何も送れません。読み直しは毎回続けます: .*入力ログの読み取りができませんでした/u;
		await expect(conversation.command({ kind: "interrupt" })).rejects.toThrow(
			unread,
		);
		await expect(conversation.configure("model", "m")).rejects.toThrow(unread);
		await expect(conversation.rewind(entryId("e-1"))).rejects.toThrow(unread);
		await expect(conversation.resumeSession("s-2", [])).rejects.toThrow(unread);
		await expect(conversation.restart()).rejects.toThrow(unread);
		// The person's message is held, not written, while the CLI is not
		// known to be ready — and cannot be sent at once.
		await conversation.submit("hello", []);
		const held = conversation.reading().transcript.pending;
		expect(held).toHaveLength(1);
		await expect(conversation.sendPendingNow(held[0]!.id)).rejects.toThrow(
			unread,
		);
		expect(machine.written).toEqual([]);
		await conversation.stop();
	});

	it("says host files gone in their own words, and not that it tries again", async () => {
		const machine = new FakeMachine();
		const gone = "このエージェントのホストの状態が見つかりません。";
		machine.refuse = (asked) =>
			asked === "sent-log"
				? Promise.reject(new HostLinkFailure("state_missing", gone, undefined))
				: undefined;
		const conversation = conversationOn(machine);
		conversation.start();
		await settle();
		expect(conversation.facts().observation.failure).toEqual({
			code: "conversation_host_lost",
			detail: gone,
		});
		const refused = await failureOf(
			conversation.command({ kind: "interrupt" }),
		);
		expect(refused).toBeInstanceOf(ConversationRefused);
		expect((refused as ConversationRefused).wire.detail).toBe(gone);
		await conversation.stop();
	});

	it("stays lost, told once, every round while the machine keeps not answering", async () => {
		const machine = new FakeMachine();
		// Each read of the input log waits for the test to time it out, as a
		// machine that does not answer keeps DevHub waiting for its deadline.
		let answering = false;
		let timeOut = () => {};
		machine.refuse = (asked) =>
			asked === "sent-log" && !answering
				? new Promise<never>((_resolve, reject) => {
						timeOut = () => reject(portFailure("timed_out"));
					})
				: undefined;
		const published: ConversationEvent[] = [];
		const conversation = conversationOn(
			machine,
			new HandClock(Date.now()),
			(event) => published.push(event),
		);
		conversation.start();
		await settle();
		timeOut();
		await settle();
		const lost = conversation.facts().observation;
		expect(lost.failure?.code).toBe("conversation_host_lost");
		const told = published.length;
		for (let round = 0; round < 3; round += 1) {
			// The round follows again; while that waits on the machine, and once
			// it has failed again, the reading is the same lost one.
			conversation.reattach();
			expect(conversation.facts().observation).toEqual(lost);
			await settle();
			conversation.reattach();
			expect(conversation.facts().observation).toEqual(lost);
			timeOut();
			await settle();
			expect(conversation.facts().observation).toEqual(lost);
		}
		expect(conversation.reading().crashed).toBeUndefined();
		// The same reason again is nothing new: not told, not said again.
		expect(published).toHaveLength(told);
		expect(
			console_.warned.filter((line) => line.includes("cannot be read")),
		).toHaveLength(1);
		answering = true;
		conversation.reattach();
		await settle();
		expect(conversation.facts().observation.failure).toBeUndefined();
		expect(console_.told.join("\n")).toContain("after 4 failed attempt(s)");
		await conversation.stop();
	});

	it("does not blink: a stream that is slow to fail reads as lost until it fails, and found once it follows", async () => {
		const machine = new FakeMachine();
		const conversation = conversationOn(machine);
		conversation.start();
		await settle();
		machine.print(JSON.stringify({ type: "hologram" }));
		await settle();
		// The stream is lost; the next ones neither follow nor fail for a while
		// (an ssh that is slow to connect), then fail.
		machine.holdStreams = true;
		machine.loseStreams();
		await settle();
		const lost = conversation.facts().observation;
		expect(lost.failure?.code).toBe("conversation_host_lost");
		for (let round = 0; round < 4; round += 1) {
			conversation.reattach();
			await settle();
			expect(conversation.facts().observation).toEqual(lost);
		}
		machine.loseStreams();
		await settle();
		expect(conversation.facts().observation).toEqual(lost);
		// The machine is back: the next stream follows, with no new line.
		machine.holdStreams = false;
		conversation.reattach();
		await settle();
		expect(conversation.facts().observation.failure).toBeUndefined();
		expect(kinds(conversation)).toEqual(["notice"]);
		await conversation.stop();
	});

	it("reads the journal's end again at the round when it timed out at the host's exit", async () => {
		const machine = new FakeMachine();
		const conversation = conversationOn(machine);
		conversation.start();
		await settle();
		machine.print(JSON.stringify({ type: "hologram" }));
		await settle();
		expect(kinds(conversation)).toEqual(["notice"]);
		timesOut(machine, "journal-end");
		machine.endHost();
		await settle();
		expect(conversation.reading().crashed).toBeUndefined();
		expect(conversation.facts().observation.failure).toEqual({
			code: "conversation_host_lost",
			detail: `エージェントホスト (the fake の ${STATE}) でジャーナルの末尾の読み取りができませんでした: ${TIMED_OUT}${TRIES_AGAIN}`,
		});
		conversation.reattach();
		await settle();
		expect(conversation.facts().observation.failure).toBeUndefined();
		// Nothing read twice.
		expect(kinds(conversation)).toEqual(["notice"]);
		await conversation.stop();
	});

	it("gives up, with Retry and how many times it tried, on a read that fails every time", async () => {
		const machine = new FakeMachine();
		const conversation = conversationOn(machine);
		conversation.start();
		await settle();
		// The host is over, and the end of its journal cannot be read: every
		// attempt reads as the same lost one, and none of them as found.
		timesOut(machine, "journal-end", Number.POSITIVE_INFINITY, () =>
			portFailure("failed", { detail: "spawn EMFILE" }),
		);
		machine.endHost();
		await settle();
		let rounds = 1;
		while (conversation.reading().crashed === undefined && rounds < 1000) {
			expect(conversation.facts().observation.failure?.code).toBe(
				"conversation_host_lost",
			);
			conversation.reattach();
			await settle();
			rounds += 1;
		}
		expect(rounds).toBe(60);
		const failure = conversation.facts().observation.failure;
		expect(failure).toMatchObject({
			code: "conversation_failed",
			retryable: true,
		});
		expect(failure?.detail).toContain(
			"60 回、同じ失敗で追い直せなかったため、DevHub はこの会話を追うのをやめました",
		);
		expect(failure?.detail).toContain("spawn EMFILE");
		// Retry starts the count again.
		await conversation.followAgain();
		conversation.reattach();
		await settle();
		expect(conversation.reading().crashed).toBeUndefined();
		expect(conversation.facts().observation.failure?.code).toBe(
			"conversation_host_lost",
		);
		await conversation.stop();
	});

	it("gives up on a read the machine does not answer for five minutes, not on one late failure", async () => {
		const machine = new FakeMachine();
		const clock = new HandClock(Date.now());
		timesOut(machine, "sent-log", Number.POSITIVE_INFINITY);
		const conversation = conversationOn(machine, clock);
		conversation.start();
		await settle();
		// A Mac asleep for an hour: one more failure is not five minutes of them.
		clock.advance(3_600_000);
		conversation.reattach();
		await settle();
		expect(conversation.reading().crashed).toBeUndefined();
		for (let attempt = 3; attempt <= 5; attempt += 1) {
			clock.advance(20_000);
			conversation.reattach();
			await settle();
		}
		// Five attempts over an hour and a minute: given up.
		expect(conversation.facts().observation.failure).toMatchObject({
			code: "conversation_failed",
			retryable: true,
		});
		expect(conversation.facts().observation.failure?.detail).toContain(
			"5 回、同じ失敗で追い直せなかった",
		);
		await conversation.stop();
	});

	it("follows on without Retry after a blip of a few failures", async () => {
		const machine = new FakeMachine();
		const conversation = conversationOn(machine);
		conversation.start();
		await settle();
		timesOut(machine, "journal-end", 10);
		machine.endHost();
		await settle();
		for (let round = 0; round < 10; round += 1) {
			conversation.reattach();
			await settle();
		}
		expect(conversation.reading().crashed).toBeUndefined();
		expect(conversation.facts().observation.failure).toBeUndefined();
		await conversation.stop();
	});

	it("stays lost, saying the sign-in, while the machine's sign-in stands, and follows on once it goes through", async () => {
		// The failure SSH throws for a Tailscale sign-in that did not finish,
		// not a code made up here: it is not given up on, however long it
		// stands, because it lasts until the person signs in again.
		const machine = new FakeMachine();
		const clock = new HandClock(Date.now());
		const conversation = conversationOn(machine, clock);
		conversation.start();
		await settle();
		timesOut(machine, "journal-end", Number.POSITIVE_INFINITY, () =>
			signInFailure(
				"tailnet-box",
				"tailscale: failed to fetch next SSH action",
			),
		);
		machine.endHost();
		await settle();
		for (let round = 0; round < 100; round += 1) {
			expect(conversation.reading().crashed).toBeUndefined();
			const failure = conversation.facts().observation.failure;
			expect(failure?.code).toBe("conversation_host_lost");
			expect(failure?.detail).toContain(
				"エージェントホスト (the fake の /state/a) でジャーナルの末尾の読み取りができませんでした: tailnet-box への接続を中止しました: Tailscale のサインインが完了しませんでした（tailscale: failed to fetch next SSH action）。お知らせから再サインインしてください。 マシンに再びサインインすれば、DevHub は止まったところから続けます。",
			);
			expect(failure?.detail).toContain("マシンに再びサインインすれば");
			clock.advance(20_000);
			conversation.reattach();
			await settle();
		}
		// Signed in again: the next round reads the host, from where it stopped.
		machine.refuse = () => undefined;
		conversation.reattach();
		await settle();
		expect(conversation.reading().crashed).toBeUndefined();
		expect(conversation.facts().observation.failure).toBeUndefined();
		await conversation.stop();
	});

	it("follows a host the machine cannot reach again by itself, and gives up on it as on any lost link", async () => {
		// `unreachableFailure` is what SSH throws for a host that does not
		// answer; it is the link lost, not DevHub's own failure.
		const machine = new FakeMachine();
		const conversation = conversationOn(machine);
		conversation.start();
		await settle();
		timesOut(machine, "journal-end", Number.POSITIVE_INFINITY, () =>
			unreachableFailure(
				"build-box",
				"ssh: connect to host build-box port 22: Connection refused\n",
			),
		);
		machine.endHost();
		await settle();
		let rounds = 1;
		while (conversation.reading().crashed === undefined && rounds < 1000) {
			expect(conversation.facts().observation.failure?.code).toBe(
				"conversation_host_lost",
			);
			conversation.reattach();
			await settle();
			rounds += 1;
		}
		expect(rounds).toBe(60);
		expect(conversation.facts().observation.failure).toMatchObject({
			code: "conversation_failed",
			retryable: true,
		});
		expect(conversation.facts().observation.failure?.detail).toContain(
			"0 秒のあいだに 60 回、同じ失敗で追い直せなかったため、DevHub はこの会話を追うのをやめました: エージェントホスト (the fake の /state/a) でジャーナルの末尾の読み取りができませんでした: build-box に到達できません: ssh: connect to host build-box port 22: Connection refused。",
		);
		await conversation.stop();
	});

	it("does not crash when a write meets the machine's sign-in standing", async () => {
		const machine = new FakeMachine();
		timesOut(machine, "write", 1, () =>
			signInFailure("tailnet-box", "the person cancelled it"),
		);
		const conversation = conversationOn(machine);
		conversation.start();
		await settle();
		expect(conversation.reading().crashed).toBeUndefined();
		expect(conversation.facts().observation.failure?.code).not.toBe(
			"conversation_failed",
		);
		await conversation.stop();
	});

	it("crashes, and is not lost, when a write fails for a reason not the machine's", async () => {
		const machine = new FakeMachine();
		timesOut(machine, "write", 1, () => new TypeError("a bug of DevHub's own"));
		const conversation = conversationOn(machine);
		conversation.start();
		await settle();
		expect(conversation.reading().lost).toBeUndefined();
		expect(conversation.facts().observation.failure).toEqual({
			code: "conversation_failed",
			detail: "a bug of DevHub's own",
		});
		await conversation.stop();
	});

	it("says in the log that the machine did not take the idle record, and goes on following", async () => {
		const host = new FakeHost();
		answeringCli(host);
		const machine = new FakeMachine();
		const link = new HostLink(machine, STATE);
		timesOut(machine, "mark-idle");
		host.markIdle = (offset, ago) => link.markIdle(offset, ago);
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await settle();
		expect(machine.asked).toContain("mark-idle");
		expect(conversation.reading().crashed).toBeUndefined();
		expect(conversation.reading().lost).toBeUndefined();
		expect(console_.warned.join("\n")).toContain(
			`idle time will count from its journal's last change after a restart of DevHub: エージェントホスト (the fake の ${STATE}) でエージェントが待機に入った時刻の記録ができませんでした: ${TIMED_OUT}`,
		);
		await conversation.stop();
	});
});

describe("a reply the protocol demands", () => {
	it("is not written again when the line that demanded it is replayed", async () => {
		const host = new FakeHost();
		const hook = JSON.stringify({
			type: "control_request",
			request_id: "c1",
			request: { subtype: "hook_callback" },
		});
		const live = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		live.start();
		await settle();
		host.print(hook);
		await settle();
		await live.stop();
		const written = host.inLog.length;

		const again = new AgentConversation(
			host,
			new ClaudeAdapter("boot-b"),
			() => undefined,
			resumeOff(),
		);
		again.start();
		await settle();
		expect(host.inLog).toHaveLength(written);
		await again.stop();
	});

	it("is written when DevHub stopped before it answered", async () => {
		const host = new FakeHost();
		const live = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		live.start();
		await settle();
		await live.stop();
		// Printed while no DevHub was following: nobody has answered it yet.
		host.print(
			JSON.stringify({
				type: "control_request",
				request_id: "c2",
				request: { subtype: "hook_callback" },
			}),
		);

		const again = new AgentConversation(
			host,
			new ClaudeAdapter("boot-b"),
			() => undefined,
			resumeOff(),
		);
		again.start();
		await settle();
		expect(JSON.parse(host.inLog.at(-1)!.line)).toMatchObject({
			response: { subtype: "error", request_id: "c2" },
		});
		await again.stop();
	});

	it("is written at once", async () => {
		const host = new FakeHost();
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await settle();
		host.print(
			JSON.stringify({
				type: "control_request",
				request_id: "c1",
				request: { subtype: "hook_callback" },
			}),
		);
		await settle();
		expect(JSON.parse(host.inLog.at(-1)!.line)).toMatchObject({
			type: "control_response",
			response: { subtype: "error", request_id: "c1" },
		});
		await conversation.stop();
	});
});

/**
 * A Claude new enough to resume at a message, answering each message with
 * one line of its own; `hold` keeps it from ending the turn.
 */
function answeringCli(
	host: FakeHost,
	version = "2.1.282",
): { hold: boolean; usage?: unknown; replay?: boolean } {
	const cli: { hold: boolean; usage?: unknown; replay?: boolean } = {
		hold: false,
	};
	let said = 0;
	let started = false;
	const print = (value: unknown) => host.print(JSON.stringify(value));
	host.onWrite = (line) => {
		const message = JSON.parse(line) as {
			type: string;
			uuid?: string;
			request_id?: string;
			request?: { subtype: string };
			message?: { content: string };
		};
		if (message.type === "control_request") {
			print({
				type: "control_response",
				response: {
					subtype: "success",
					request_id: message.request_id,
					response:
						message.request?.subtype === "mcp_status"
							? { mcpServers: [] }
							: { commands: [], models: [] },
				},
			});
			return;
		}
		if (message.type !== "user") return;
		said += 1;
		if (!started || cli.replay) {
			started = true;
			print({
				type: "system",
				subtype: "init",
				session_id: "s-1",
				cwd: "/home/testuser/project",
				model: "claude-sonnet-5",
				permissionMode: "default",
				slash_commands: [],
				claude_code_version: version,
			});
		}
		print({
			type: "user",
			message: {
				role: "user",
				content: cli.replay
					? message.message!.content.trim()
					: message.message!.content,
			},
			parent_tool_use_id: null,
			session_id: "s-1",
			uuid: cli.replay ? message.uuid : `u${said}`,
			...(cli.replay ? { isReplay: true } : {}),
		});
		print({
			type: "assistant",
			message: {
				id: `msg_${said}`,
				role: "assistant",
				content: [{ type: "text", text: `answer ${said}` }],
				...(cli.usage === undefined ? {} : { usage: cli.usage }),
			},
			parent_tool_use_id: null,
			session_id: "s-1",
			uuid: `a${said}`,
		});
		if (cli.hold) return;
		print({
			type: "result",
			num_turns: 1,
			subtype: "success",
			is_error: false,
			duration_ms: 100,
			result: "done",
			session_id: "s-1",
		});
	};
	host.onRestart = () => {
		started = false;
	};
	return cli;
}

/**
 * A Claude adapter that throws, as an adapter that does not step past a line
 * would, for the line `BRITTLE_LINE`: the conversation's own handling of a
 * throw, which Claude's adapter no longer makes for anything the CLI prints.
 */
class BrittleAdapter extends ClaudeAdapter {
	override received(line: string) {
		if (line === BRITTLE_LINE)
			throw new ProtocolMismatch(
				"assistant.message.content",
				"an array",
				undefined,
			);
		return super.received(line);
	}
}

const BRITTLE_LINE =
	'{"type":"assistant","message":{"id":"m","content":"not an array"}}';

async function turns(
	texts: readonly string[],
	version?: string,
	adapter: ClaudeAdapter = new ClaudeAdapter("boot-a"),
	held?: HeldKeeping,
): Promise<{
	host: FakeHost;
	conversation: AgentConversation;
	cli: ReturnType<typeof answeringCli>;
}> {
	const host = new FakeHost();
	const cli = answeringCli(host, version);
	const conversation = new AgentConversation(
		host,
		adapter,
		() => undefined,
		resumeOff(),
		undefined,
		held,
	);
	conversation.start();
	await settle();
	for (const text of texts) {
		await conversation.submit(text, []);
		await settle();
	}
	return { host, conversation, cli };
}

const ids = (conversation: AgentConversation) =>
	conversation.reading().transcript.entries.map((each) => each.id);

const endTurn = (host: FakeHost) =>
	host.print(
		JSON.stringify({
			type: "result",
			num_turns: 1,
			subtype: "success",
			is_error: false,
			duration_ms: 100,
			result: "done",
			session_id: "s-1",
		}),
	);

describe("rewinding", () => {
	it("goes back to before an earlier message, dropping every turn from it on, and replays to the same after a restart of DevHub", async () => {
		const { host, conversation } = await turns(["first", "second", "third"]);
		expect([...rewindTargets(conversation.reading().transcript)]).toEqual([
			"user:u1",
			"user:u2",
			"user:u3",
		]);

		expect(await conversation.rewind(entryId("user:u2"))).toBe("rewound");
		await settle();
		expect(host.restarts).toEqual([
			{
				args: ["--resume", "s-1", "--resume-session-at", "a1"],
				mark: [JSON.stringify({ type: "devhub_rewind", message: "user:u2" })],
			},
		]);
		expect(ids(conversation)).toEqual([
			"user:u1",
			"assistant:msg_1:0",
			"turn:1",
		]);
		await conversation.submit("second, better", []);
		await settle();
		expect(ids(conversation)).toEqual([
			"user:u1",
			"assistant:msg_1:0",
			"turn:1",
			"user:u4",
			"assistant:msg_4:0",
			"turn:4",
		]);
		const live = conversation.reading().transcript;
		await conversation.stop();

		const writes = host.inLog.length;
		const again = new AgentConversation(
			host,
			new ClaudeAdapter("boot-b"),
			() => undefined,
			resumeOff(),
		);
		again.start();
		await settle();
		expect(again.reading().transcript).toEqual(live);
		expect(host.inLog).toHaveLength(writes);
		await again.stop();
	});

	it("refuses while a turn runs, saying to stop it first, and writes nothing", async () => {
		const { host, conversation, cli } = await turns(["first", "second"]);
		cli.hold = true;
		await conversation.submit("third", []);
		await settle();
		const writes = host.inLog.length;
		expect(
			await drawnAs(conversation.rewind(entryId("user:u1"))),
		).toMatchObject({
			code: "conversation_refused",
			detail: expect.stringContaining(
				"止めてから巻き戻してください。",
			) as string,
		});
		expect(host.inLog).toHaveLength(writes);
		expect(host.restarts).toEqual([]);
		await conversation.stop();
	});

	it("refuses when the CLI cannot take turns back", async () => {
		const { host, conversation } = await turns(["first", "second"], "2.1.0");
		expect(
			await drawnAs(conversation.rewind(entryId("user:u2"))),
		).toMatchObject({
			code: "conversation_refused",
			detail: expect.stringContaining(
				"このエージェントの CLI はターンを取り消せない",
			) as string,
		});
		expect(host.restarts).toEqual([]);
		await conversation.stop();
	});

	it("refuses while messages of the person's are held", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("held", []);
		// Its write fails as the turn ends: idle, with a message held.
		host.refuseWrite = true;
		endTurn(host);
		await settle();
		expect(conversation.reading().transcript.pending).toHaveLength(1);
		expect(
			await drawnAs(conversation.rewind(entryId("user:u1"))),
		).toMatchObject({
			code: "conversation_refused",
			detail: expect.stringContaining(
				"送るか取り除いてから巻き戻してください。",
			) as string,
		});
		await conversation.stop();
	});

	it("is the rewind's failure when the host does not start the CLI again, and leaves the conversation usable", async () => {
		const { host, conversation } = await turns(["first", "second"]);
		host.refuseRestart = true;
		await expect(conversation.rewind(entryId("user:u2"))).rejects.toThrow(
			"the fake host did not start its CLI again",
		);
		expect(ids(conversation)).toContain("user:u2");
		await conversation.submit("third", []);
		await settle();
		expect(ids(conversation)).toContain("user:u3");
		await conversation.stop();
	});

	it("holds the person's words while the CLI is started again, and refuses every other input", async () => {
		const { host, conversation } = await turns(["first", "second"]);
		// The host takes the restart, but no new CLI answers yet.
		const answer = host.onWrite;
		host.onWrite = () => undefined;
		const rewind = conversation.rewind(entryId("user:u2"));
		await settle();
		expect(
			await drawnAs(conversation.command({ kind: "interrupt" })),
		).toMatchObject({
			code: "conversation_refused",
			detail: expect.stringContaining("会話を巻き戻しています。") as string,
		});
		await conversation.submit("meanwhile", []);
		expect(
			conversation.reading().transcript.pending.map((each) => each.text),
		).toEqual(["meanwhile"]);
		// The new CLI answers the greeting it was sent: the rewind is over, and
		// the held message is written.
		host.onWrite = answer;
		const greeting = host.inLog.at(-1)!.line;
		answer(greeting);
		expect(await rewind).toBe("rewound");
		await settle();
		expect(conversation.reading().transcript.pending).toEqual([]);
		expect(
			conversation
				.reading()
				.transcript.entries.flatMap((each) =>
					each.kind === "user" ? [each.text] : [],
				),
		).toEqual(["first", "meanwhile"]);
		await conversation.stop();
	});

	it("rejects when the conversation stops before the CLI has taken the turns back", async () => {
		const { host, conversation } = await turns(["first", "second"]);
		host.onWrite = () => undefined;
		const rewind = conversation.rewind(entryId("user:u2"));
		await settle();
		await conversation.stop();
		expect(await drawnAs(rewind)).toMatchObject({
			code: "conversation_stopped",
			detail: "CLI がターンを取り消す前に会話が止まりました。",
		});
	});
});

describe("restarting a conversation its CLI stopped", () => {
	it("starts the CLI again on the same session once it was signed out, goes on with the refused turn, and takes input again", async () => {
		const { host, conversation } = await turns(["first"]);
		host.print(
			JSON.stringify({
				type: "assistant",
				message: {
					id: "msg_auth",
					role: "assistant",
					content: [
						{ type: "text", text: "Invalid API key · Please run /login" },
					],
				},
				parent_tool_use_id: null,
				session_id: "s-1",
				error: "authentication_failed",
			}),
		);
		endTurn(host);
		await settle();
		expect(conversation.reading().transcript.state).toMatchObject({
			phase: "broken",
			failure: { code: "not_signed_in" },
		});
		await conversation.restart();
		await settle();
		expect(host.restarts).toEqual([
			{ args: ["--resume", "s-1"], mark: [RESTART_MARK] },
		]);
		// Nothing is lost: the new CLI is told to go on from where the
		// provider refused it, as DevHub's words for the person.
		expect(
			conversation
				.reading()
				.transcript.entries.flatMap((each) =>
					each.kind === "user" ? [[each.text, each.origin]] : [],
				),
		).toEqual([
			["first", "person"],
			[resumeAfterStopMessage("sign_in"), "after-stop"],
		]);
		expect(conversation.reading().transcript.state).toEqual({
			phase: "ready",
			turn: "none",
		});
		await conversation.submit("again", []);
		await settle();
		expect(
			conversation
				.reading()
				.transcript.entries.flatMap((each) =>
					each.kind === "user" ? [each.text] : [],
				),
		).toEqual(["first", resumeAfterStopMessage("sign_in"), "again"]);
		await conversation.stop();
	});

	it("stands stopped again when the CLI started again is still not signed in: the refusal is read afresh", async () => {
		const { host, conversation } = await turns(["first"]);
		const refuse = () =>
			host.print(
				JSON.stringify({
					type: "assistant",
					message: {
						id: `msg_auth_${String(host.journal.length)}`,
						role: "assistant",
						content: [{ type: "text", text: "OAuth token has expired" }],
					},
					parent_tool_use_id: null,
					session_id: "s-1",
					error: "authentication_failed",
				}),
			);
		refuse();
		endTurn(host);
		await settle();
		const write = host.onWrite;
		host.onWrite = (line) => {
			const message = JSON.parse(line) as {
				type: string;
				uuid?: string;
				message?: { content: string };
			};
			if (message.type !== "user") return write(line);
			// The new CLI refuses the turn it is told to go on with.
			host.print(
				JSON.stringify({
					type: "user",
					message: { role: "user", content: message.message!.content },
					parent_tool_use_id: null,
					session_id: "s-1",
					uuid: "u-again",
				}),
			);
			refuse();
			endTurn(host);
		};
		await conversation.restart();
		await settle();
		expect(conversation.reading().transcript.state).toMatchObject({
			phase: "broken",
			failure: { code: "not_signed_in" },
		});
		await conversation.stop();
	});

	it("goes on with a turn that failed for any other reason once its CLI is started again", async () => {
		const { host, conversation } = await turns(["first"]);
		const write = host.onWrite;
		let refused = false;
		host.onWrite = (line) => {
			const message = JSON.parse(line) as {
				type: string;
				message?: { content: string };
			};
			if (message.type !== "user" || refused) return write(line);
			refused = true;
			// The provider fails the turn: a result that is an error.
			host.print(
				JSON.stringify({
					type: "user",
					message: { role: "user", content: message.message!.content },
					parent_tool_use_id: null,
					session_id: "s-1",
					uuid: "u-fail",
				}),
			);
			host.print(
				JSON.stringify({
					type: "result",
					num_turns: 1,
					subtype: "error_during_execution",
					is_error: true,
					duration_ms: 100,
					result: "API Error: 500 Internal server error",
					session_id: "s-1",
				}),
			);
		};
		await conversation.submit("second", []);
		await settle();
		expect(conversation.reading().transcript.state).toEqual({
			phase: "ready",
			turn: "none",
		});
		expect(conversation.facts().observation.stop).toMatchObject({
			kind: "failed",
		});
		await conversation.restart();
		await settle();
		expect(
			conversation
				.reading()
				.transcript.entries.flatMap((each) =>
					each.kind === "user" ? [[each.text, each.origin]] : [],
				)
				.at(-1),
		).toEqual([resumeAfterStopMessage("failed"), "after-stop"]);
		expect(conversation.facts().observation.stop).toBeUndefined();
		await conversation.stop();
	});

	it("writes nothing more after a restart of a conversation that was not stopped for want of a sign-in", async () => {
		const { conversation } = await turns(["first"]);
		await conversation.restart();
		await settle();
		expect(
			conversation
				.reading()
				.transcript.entries.flatMap((each) =>
					each.kind === "user" ? [each.text] : [],
				),
		).toEqual(["first"]);
		await conversation.stop();
	});

	it("is refused, saying why, once DevHub stopped reading the journal", async () => {
		const { host, conversation } = await turns(
			["first"],
			undefined,
			new BrittleAdapter("boot-a"),
		);
		host.print(BRITTLE_LINE);
		await settle();
		expect(await drawnAs(conversation.restart())).toMatchObject({
			code: "conversation_stopped",
			detail: expect.stringMatching(
				/再び始めた CLI を追えません: assistant.message.content/,
			) as string,
		});
		expect(host.restarts).toEqual([]);
		await conversation.stop();
	});
});

describe("going on with another session", () => {
	it("refuses while a turn runs, saying to stop it first", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		expect(
			await drawnAs(conversation.resumeSession("s-other", [])),
		).toMatchObject({
			code: "conversation_refused",
			detail: expect.stringContaining(
				"止めてから別のセッションに移ってください。",
			) as string,
		});
		expect(host.restarts).toEqual([]);
		await conversation.stop();
	});

	it("rejects, as the conversation having stopped, when it stops before the CLI is on the other session", async () => {
		const { host, conversation } = await turns(["first"]);
		host.onWrite = () => undefined;
		const resumed = conversation.resumeSession("s-other", []);
		await settle();
		await conversation.stop();
		expect(await drawnAs(resumed)).toMatchObject({
			code: "conversation_stopped",
			detail: expect.stringContaining(
				"セッション s-other に移る前に会話が止まりました",
			) as string,
		});
	});
});

/**
 * Where a test keeps held messages: as main's file would, with each keep
 * seen beside how many lines the host had been written by then.
 */
function heldFile(kept: readonly HeldRecord[] = []): HeldKeeping & {
	records: readonly HeldRecord[];
	readonly keeps: { records: readonly HeldRecord[]; written: number }[];
	host?: FakeHost;
	refuse?: boolean;
} {
	const file = {
		records: kept,
		keeps: [] as { records: readonly HeldRecord[]; written: number }[],
		host: undefined as FakeHost | undefined,
		refuse: false,
		get kept() {
			return file.records;
		},
		keep: async (records: readonly HeldRecord[]) => {
			await Promise.resolve();
			if (file.refuse) throw new Error("the disk is full");
			file.records = records;
			file.keeps.push({ records, written: file.host?.inLog.length ?? 0 });
		},
	};
	return file;
}

/** A DevHub opened again on `host`, holding what `held` kept. */
async function openedAgain(
	host: FakeHost,
	held: HeldKeeping,
): Promise<AgentConversation> {
	const again = new AgentConversation(
		host,
		new ClaudeAdapter("boot-b"),
		() => undefined,
		resumeOff(),
		undefined,
		held,
	);
	again.start();
	await settle();
	return again;
}

describe("the person's messages, held across a restart of DevHub", () => {
	const pending = (conversation: AgentConversation) =>
		conversation.reading().transcript.pending.map((each) => each.text);
	const writtenTexts = (host: FakeHost) =>
		host.inLog.flatMap((each) => {
			const line = JSON.parse(each.line) as {
				type: string;
				message?: { content: unknown };
			};
			return line.type === "user" ? [line.message!.content] : [];
		});

	it("are kept as they change, held again by a DevHub opened again, and written once, when the Agent is idle now", async () => {
		const file = heldFile();
		const { host, conversation, cli } = await turns(
			["first"],
			undefined,
			undefined,
			file,
		);
		file.host = host;
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		await conversation.submit("fourth", []);
		const [, fourth] = conversation.reading().transcript.pending;
		await conversation.editPending(fourth!.id, "fourth, reworded");
		expect(file.records.map((each) => each.text)).toEqual([
			"third",
			"fourth, reworded",
		]);
		await conversation.stop();

		const again = await openedAgain(host, file);
		// The replay passed the first turn's end, an idle Agent then: nothing
		// was written for it, as the turn running now is still running.
		expect(pending(again)).toEqual(["third", "fourth, reworded"]);
		expect(writtenTexts(host)).toEqual(["first", "second"]);

		endTurn(host);
		await settle();
		expect(writtenTexts(host)).toEqual(["first", "second", "third"]);
		expect(pending(again)).toEqual(["fourth, reworded"]);
		endTurn(host);
		await settle();
		expect(writtenTexts(host)).toEqual([
			"first",
			"second",
			"third",
			"fourth, reworded",
		]);
		expect(pending(again)).toEqual([]);
		expect(file.records).toEqual([]);
		await again.stop();
	});

	it("are written by a DevHub opened again on an Agent that is idle now", async () => {
		const file = heldFile();
		const { host, conversation, cli } = await turns(
			["first"],
			undefined,
			undefined,
			file,
		);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		await conversation.stop();
		// The turn ended while no DevHub followed the host.
		endTurn(host);

		const again = await openedAgain(host, file);
		expect(writtenTexts(host)).toEqual(["first", "second", "third"]);
		expect(pending(again)).toEqual([]);
		await again.stop();
	});

	it("mark one as being written before its line is written, and let it go only after", async () => {
		const file = heldFile();
		const { host, conversation, cli } = await turns(
			["first"],
			undefined,
			undefined,
			file,
		);
		file.host = host;
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		const before = host.inLog.length;
		file.keeps.length = 0;
		endTurn(host);
		await settle();
		expect(file.keeps).toEqual([
			{
				records: [expect.objectContaining({ text: "third", writing: true })],
				written: before,
			},
			{ records: [], written: before + 1 },
		]);
		await conversation.stop();
	});

	it("hold one whose write was not seen to end saying it may have been sent, and never write it by itself", async () => {
		const { host, conversation } = await turns(["first"]);
		await conversation.stop();
		const file = heldFile([
			{ id: "held:a", text: "maybe sent", images: [], writing: true },
		]);
		const again = await openedAgain(host, file);
		expect(again.reading().transcript.pending).toEqual([
			{
				id: "held:a",
				text: "maybe sent",
				images: [],
				failure: MAYBE_SENT,
				editing: false,
			},
		]);
		expect(writtenTexts(host)).toEqual(["first"]);
		// The person, having read the conversation, sends it again.
		await again.sendPendingNow(again.reading().transcript.pending[0]!.id);
		await settle();
		expect(writtenTexts(host)).toEqual(["first", "maybe sent"]);
		expect(file.records).toEqual([]);
		await again.stop();
	});

	it("refuse a message that could not be kept, holding nothing", async () => {
		const file = heldFile();
		const { conversation, cli } = await turns(
			["first"],
			undefined,
			undefined,
			file,
		);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		file.refuse = true;
		await expect(conversation.submit("third", [])).rejects.toThrow(
			"the disk is full",
		);
		expect(pending(conversation)).toEqual([]);
		await conversation.stop();
	});
});

describe("the person's messages, held", () => {
	const pending = (conversation: AgentConversation) =>
		conversation.reading().transcript.pending.map((each) => each.text);
	const said = (conversation: AgentConversation) =>
		conversation
			.reading()
			.transcript.entries.flatMap((each) =>
				each.kind === "user" ? [each.text] : [],
			);

	it.each(["idle", "busy"] as const)(
		"matches a UUID echo for a message submitted while %s",
		async (state) => {
			const { host, conversation, cli } = await turns(["first"]);
			cli.replay = true;
			if (state === "busy") {
				cli.hold = true;
				await conversation.submit("start a turn", []);
				await settle();
			}
			const writes = host.inLog.length;
			const text = "  keep these spaces  ";
			await conversation.submit(text, []);
			if (state === "busy") {
				expect(host.inLog).toHaveLength(writes);
				expect(pending(conversation)).toEqual([text]);
				cli.hold = false;
				endTurn(host);
			}
			await settle();
			const sent = host.inLog
				.slice(writes)
				.map(({ line }) => JSON.parse(line))
				.filter((message) => message.type === "user");
			expect(sent).toEqual([
				expect.objectContaining({
					uuid: expect.any(String),
					message: { role: "user", content: text },
				}),
			]);
			const transcript = conversation.reading().transcript;
			expect(
				transcript.entries.filter((entry) => entry.kind === "user"),
			).toEqual([
				expect.objectContaining({ origin: "person", text: "first" }),
				...(state === "busy"
					? [
							expect.objectContaining({
								origin: "person",
								text: "start a turn",
							}),
						]
					: []),
				expect.objectContaining({
					id: `user:${sent[0].uuid}`,
					origin: "person",
					text,
					send: expect.any(String),
				}),
			]);
			expect(transcript.pending).toEqual([]);
			expect(transcript.sending).toEqual([]);
			await conversation.stop();
		},
	);

	it("are written one per turn as each turn ends, as the person left them", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		const writes = host.inLog.length;
		await conversation.submit("third", []);
		await conversation.submit("fourth", []);
		await conversation.submit("fifth", []);
		expect(host.inLog).toHaveLength(writes);
		expect(pending(conversation)).toEqual(["third", "fourth", "fifth"]);

		const [third, fourth] = conversation.reading().transcript.pending;
		await conversation.editPending(third!.id, "third, reworded");
		await conversation.removePending(fourth!.id);
		expect(pending(conversation)).toEqual(["third, reworded", "fifth"]);

		endTurn(host);
		await settle();
		expect(said(conversation)).toEqual(["first", "second", "third, reworded"]);
		expect(pending(conversation)).toEqual(["fifth"]);
		endTurn(host);
		await settle();
		expect(said(conversation)).toEqual([
			"first",
			"second",
			"third, reworded",
			"fifth",
		]);
		expect(pending(conversation)).toEqual([]);
		await conversation.stop();
	});

	it("keep the images attached to them, through a change of their words, and are written with them", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		const image = {
			mediaType: "image/png",
			source: { kind: "data", base64: "AAAA" },
			label: "shot.png",
		} as const;
		await conversation.submit("look at this", [image]);
		const [held] = conversation.reading().transcript.pending;
		expect(held!.images).toEqual([image]);
		await conversation.editPending(held!.id, "look at this one");
		expect(conversation.reading().transcript.pending[0]!.images).toEqual([
			image,
		]);
		const writes = host.inLog.length;
		endTurn(host);
		await settle();
		const written = JSON.parse(host.inLog[writes]!.line) as {
			message: { content: unknown };
		};
		expect(written.message.content).toEqual([
			{
				type: "image",
				source: { type: "base64", media_type: "image/png", data: "AAAA" },
			},
			{ type: "text", text: "look at this one" },
		]);
		await conversation.stop();
	});

	it("is written into the running turn when the person says now", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("steer this way", []);
		const [held] = conversation.reading().transcript.pending;
		await conversation.sendPendingNow(held!.id);
		expect(JSON.parse(host.inLog.at(-1)!.line)).toMatchObject({
			type: "user",
			priority: "next",
			message: { content: "steer this way" },
		});
		expect(pending(conversation)).toEqual([]);
		await settle();
		expect(said(conversation)).toContain("steer this way");
		await conversation.stop();
	});

	it("stays held, saying why, when its write fails, and is written when the person tries again", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		host.refuseWrite = true;
		endTurn(host);
		await settle();
		const [held] = conversation.reading().transcript.pending;
		expect(held).toMatchObject({
			text: "third",
			failure: "the fake host has ended",
		});
		await conversation.sendPendingNow(held!.id);
		await settle();
		expect(pending(conversation)).toEqual([]);
		expect(said(conversation)).toContain("third");
		await conversation.stop();
	});

	it("goes on with the next once the person takes back one whose write failed, the Agent idle", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		await conversation.submit("fourth", []);
		host.refuseWrite = true;
		endTurn(host);
		await settle();
		const [third] = conversation.reading().transcript.pending;
		expect(third).toMatchObject({ text: "third", failure: expect.any(String) });
		// Nothing runs, and no turn will end to write it: taking the failed
		// one back is what lets the next go.
		await conversation.removePending(third!.id);
		await settle();
		expect(pending(conversation)).toEqual([]);
		expect(said(conversation)).toEqual(["first", "second", "fourth"]);
		await conversation.stop();
	});

	it("is not written while the person edits it, and is written as saved once they do", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		const [third] = conversation.reading().transcript.pending;
		await conversation.startEditingPending(third!.id);
		expect(conversation.reading().transcript.pending[0]).toMatchObject({
			editing: true,
		});
		const messages = () =>
			host.inLog.filter((each) => JSON.parse(each.line).type === "user");
		const writes = messages().length;
		endTurn(host);
		await settle();
		expect(messages()).toHaveLength(writes);
		expect(pending(conversation)).toEqual(["third"]);
		expect(await drawnAs(conversation.sendPendingNow(third!.id))).toMatchObject(
			{
				code: "conversation_refused",
				detail: expect.stringContaining("編集中です") as string,
			},
		);

		await conversation.editPending(third!.id, "third, reworded");
		await settle();
		expect(said(conversation)).toEqual(["first", "second", "third, reworded"]);
		expect(pending(conversation)).toEqual([]);
		await conversation.stop();
	});

	it("is written unchanged once the person gives the edit up, or the page lets go of it", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		await conversation.submit("fourth", []);
		const [third, fourth] = conversation.reading().transcript.pending;
		await conversation.startEditingPending(third!.id);
		await conversation.startEditingPending(fourth!.id);
		endTurn(host);
		await settle();
		expect(pending(conversation)).toEqual(["third", "fourth"]);

		await conversation.stopEditingPending(third!.id);
		await settle();
		expect(said(conversation)).toEqual(["first", "second", "third"]);
		endTurn(host);
		await settle();
		expect(pending(conversation)).toEqual(["fourth"]);

		conversation.stopEditingAll();
		await settle();
		expect(said(conversation)).toEqual(["first", "second", "third", "fourth"]);
		await conversation.stop();
	});

	it("says a held message is gone when it was already written", async () => {
		const { conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		const [held] = conversation.reading().transcript.pending;
		await conversation.removePending(held!.id);
		expect(
			await drawnAs(conversation.editPending(held!.id, "x")),
		).toMatchObject({
			code: "conversation_refused",
			detail: expect.stringContaining(
				"そのメッセージはもう待っていません",
			) as string,
		});
		await conversation.stop();
	});
});

/**
 * What a refusal is drawn as: its own code and the sentence it was written
 * in, never the app shell's catch-all, which is for what DevHub did not
 * expect.
 */
async function drawnAs(settled: Promise<unknown>) {
	return errorWire(
		await settled.then(
			() => {
				throw new Error("it did not fail");
			},
			(failure: unknown) => failure,
		),
	);
}

describe("a turn a usage limit stopped", () => {
	/** When the five-hour window resets, in epoch seconds as the CLI says it. */
	const RESETS = 1_800_000_000;
	const DUE = RESETS * 1000 + RESET_MARGIN_MS;
	/** An hour before the reset. */
	const BEFORE = RESETS * 1000 - 3_600_000;

	/** What the CLI prints when a limit stops the turn under way; `null`, a refusal that names no reset. */
	const printLimit = (host: FakeHost, resetsAt: number | null) => {
		host.print(
			JSON.stringify({
				type: "rate_limit_event",
				rate_limit_info: {
					status: "rejected",
					...(resetsAt === null ? {} : { resetsAt }),
					rateLimitType: "five_hour",
				},
				session_id: "s-1",
			}),
		);
		host.print(
			JSON.stringify({
				type: "assistant",
				message: {
					id: "msg_limit",
					role: "assistant",
					content: [{ type: "text", text: "You've hit your limit" }],
				},
				parent_tool_use_id: null,
				session_id: "s-1",
				error: "rate_limit",
			}),
		);
		host.print(
			JSON.stringify({
				type: "result",
				num_turns: 1,
				subtype: "success",
				is_error: true,
				duration_ms: 100,
				result: "You've hit your limit",
				session_id: "s-1",
			}),
		);
	};

	/** One DevHub's conversation on `host`, going on after a limit as `settings` say. */
	async function following(
		host: FakeHost,
		clock: HandClock,
		records: ReturnType<typeof memoryRecords<LimitResumeRecord>>,
		settings: LimitResumeSettings = RESUME_ON,
	): Promise<AgentConversation> {
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot"),
			() => undefined,
			{
				settings: () => settings,
				record: {
					get: () => records.get("agent"),
					set: (record) => records.set("agent", record),
				},
				clock,
			},
		);
		conversation.start();
		await settle();
		return conversation;
	}

	/** A conversation whose first turn a limit stopped. */
	async function stopped(
		settings: LimitResumeSettings = RESUME_ON,
		resetsAt: number | null = RESETS,
	) {
		const host = new FakeHost();
		const cli = answeringCli(host);
		const clock = new HandClock(BEFORE);
		const records = memoryRecords();
		const conversation = await following(host, clock, records, settings);
		cli.hold = true;
		await conversation.submit("go", []);
		await settle();
		printLimit(host, resetsAt);
		await settle();
		return { host, cli, clock, records, conversation };
	}

	const resume = (conversation: AgentConversation) =>
		conversation.reading().transcript.limitResume;
	/** The user messages written to the CLI, with whom they were written for. */
	const written = (host: FakeHost) =>
		host.inLog.flatMap(({ line }) => {
			const message = JSON.parse(line) as {
				type: string;
				devhub_origin?: string;
				message?: { content: string };
			};
			return message.type === "user"
				? [`${message.devhub_origin} ${message.message!.content}`]
				: [];
		});

	it("is gone on with once the limit has reset, by a message written for the person", async () => {
		const { host, clock, records, conversation } = await stopped();
		expect(resume(conversation)).toEqual({ kind: "scheduled", at: DUE });
		expect(records.get("agent")).toMatchObject({ entry: "turn:1", at: DUE });

		clock.advance(DUE - BEFORE - 1);
		await settle();
		expect(written(host)).toEqual(["person go"]);

		clock.advance(1);
		await settle();
		expect(written(host)).toEqual(["person go", "after-limit 続けて"]);
		expect(resume(conversation)).toBeUndefined();
		expect(records.get("agent")?.at).toBeUndefined();
		expect(
			conversation
				.reading()
				.transcript.entries.filter((each) => each.kind === "user"),
		).toMatchObject([
			{ text: "go", origin: "person" },
			{ text: "続けて", origin: "after-limit" },
		]);
		await conversation.stop();
	});

	it("writes the words Settings give", async () => {
		const { host, clock, conversation } = await stopped({
			enabled: true,
			message: "Please continue",
		});
		clock.advance(DUE - BEFORE);
		await settle();
		expect(written(host).at(-1)).toBe("after-limit Please continue");
		await conversation.stop();
	});

	it("is cancelled by the person's Cancel, and nothing is written", async () => {
		const { host, clock, records, conversation } = await stopped();
		await conversation.cancelLimitResume();
		expect(resume(conversation)).toBeUndefined();
		expect(clock.pending).toBe(0);
		expect(records.get("agent")?.at).toBeUndefined();
		clock.advance(DUE - BEFORE);
		await settle();
		expect(written(host)).toEqual(["person go"]);
		await conversation.stop();
	});

	it("is cancelled by the person's own words", async () => {
		const { host, clock, conversation } = await stopped();
		await conversation.submit("never mind", []);
		await settle();
		expect(resume(conversation)).toBeUndefined();
		expect(clock.pending).toBe(0);
		clock.advance(DUE - BEFORE);
		await settle();
		expect(written(host)).toEqual(["person go", "person never mind"]);
		await conversation.stop();
	});

	it("is cancelled by a turn the Agent starts on its own", async () => {
		const { host, clock, conversation } = await stopped();
		host.print(
			JSON.stringify({
				type: "assistant",
				message: {
					id: "msg_own",
					role: "assistant",
					content: [{ type: "text", text: "A background task finished." }],
				},
				parent_tool_use_id: null,
				session_id: "s-1",
			}),
		);
		await settle();
		expect(resume(conversation)).toBeUndefined();
		expect(clock.pending).toBe(0);
		clock.advance(DUE - BEFORE);
		await settle();
		expect(written(host)).toEqual(["person go"]);
		await conversation.stop();
	});

	it("stops timing when the conversation is no longer followed, and keeps what it decided", async () => {
		const { clock, records, conversation } = await stopped();
		await conversation.stop();
		expect(clock.pending).toBe(0);
		expect(records.get("agent")?.at).toBe(DUE);
	});

	it("survives a restart of DevHub, at the same time", async () => {
		const { host, records, conversation } = await stopped();
		await conversation.stop();

		const clock = new HandClock(BEFORE + 60_000);
		const again = await following(host, clock, records);
		expect(resume(again)).toEqual({ kind: "scheduled", at: DUE });
		clock.advance(DUE - BEFORE - 60_000);
		await settle();
		expect(written(host)).toEqual(["person go", "after-limit 続けて"]);
		await again.stop();
	});

	it("is written soon after a restart of DevHub when its time passed meanwhile, once", async () => {
		const { host, records, conversation } = await stopped();
		await conversation.stop();

		const late = DUE + 3_600_000;
		const clock = new HandClock(late);
		const again = await following(host, clock, records);
		expect(resume(again)).toEqual({
			kind: "scheduled",
			at: late + SOONEST_MS,
		});
		clock.advance(SOONEST_MS);
		await settle();
		expect(written(host)).toEqual(["person go", "after-limit 続けて"]);
		await again.stop();

		const third = await following(host, new HandClock(late + 60_000), records);
		expect(resume(third)).toBeUndefined();
		await third.stop();
	});

	it("stays cancelled across a restart of DevHub", async () => {
		const { host, records, conversation } = await stopped();
		await conversation.cancelLimitResume();
		await conversation.stop();
		const clock = new HandClock(BEFORE);
		const again = await following(host, clock, records);
		expect(resume(again)).toBeUndefined();
		expect(clock.pending).toBe(0);
		await again.stop();
	});

	it("is not resumed for an earlier stop the replay passes on its way", async () => {
		const { host, clock, records, conversation } = await stopped();
		await conversation.submit("try again", []);
		await settle();
		printLimit(host, RESETS + 3600);
		await settle();
		const second = (RESETS + 3600) * 1000 + RESET_MARGIN_MS;
		expect(resume(conversation)).toEqual({ kind: "scheduled", at: second });
		await conversation.stop();

		const restarted = new HandClock(clock.now());
		const again = await following(host, restarted, records);
		expect(resume(again)).toEqual({ kind: "scheduled", at: second });
		expect(restarted.pending).toBe(1);
		restarted.advance(second - restarted.now());
		await settle();
		expect(written(host)).toEqual([
			"person go",
			"person try again",
			"after-limit 続けて",
		]);
		await again.stop();
	});

	it("says so, and writes nothing, when the CLI did not say when the limit resets", async () => {
		const { host, clock, conversation } = await stopped(RESUME_ON, null);
		expect(resume(conversation)).toEqual({
			kind: "unscheduled",
			reason: "the CLI did not say when the limit resets",
		});
		expect(clock.pending).toBe(0);
		await conversation.cancelLimitResume();
		expect(resume(conversation)).toBeUndefined();
		clock.advance(DUE - BEFORE);
		await settle();
		expect(written(host)).toEqual(["person go"]);
		await conversation.stop();
	});

	it("does nothing when Settings turn it off", async () => {
		const { clock, conversation } = await stopped(RESUME_OFF);
		expect(resume(conversation)).toBeUndefined();
		expect(clock.pending).toBe(0);
		await conversation.stop();
	});

	it("says why when the message could not be written, and does not try again", async () => {
		const { host, clock, records, conversation } = await stopped();
		host.refuseWrite = true;
		clock.advance(DUE - BEFORE);
		await settle();
		expect(resume(conversation)).toEqual({
			kind: "failed",
			failure: "the fake host has ended",
		});
		expect(records.get("agent")?.at).toBeUndefined();
		expect(clock.pending).toBe(0);
		clock.advance(3_600_000);
		await settle();
		expect(written(host)).toEqual(["person go"]);
		await conversation.cancelLimitResume();
		expect(resume(conversation)).toBeUndefined();
		await conversation.stop();
	});
});

describe("asleep after the compaction before the cache expires", () => {
	const KEEP: CacheKeepSettings = {
		enabled: true,
		leadSeconds: 60,
		minTokens: 20_000,
		sleepIdleAfterSeconds: 3600,
	};
	/** A response that wrote 30,000 tokens to the 5-minute cache. */
	const WARM = {
		input_tokens: 10,
		cache_creation_input_tokens: 30_000,
		cache_read_input_tokens: 0,
		output_tokens: 10,
		cache_creation: {
			ephemeral_5m_input_tokens: 30_000,
			ephemeral_1h_input_tokens: 0,
		},
	};

	/** One DevHub's conversation on `host`, keeping the cache on `clock`. */
	async function following(host: FakeHost, clock: HandClock) {
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot"),
			() => undefined,
			resumeOff(),
			{ settings: () => KEEP, clock },
		);
		conversation.start();
		await settle();
		return conversation;
	}

	/** A conversation of one turn whose cache is warm, the clock up to its compaction. */
	async function warm() {
		const host = new FakeHost();
		const cli = answeringCli(host);
		cli.usage = WARM;
		const clock = new HandClock(Date.now());
		const conversation = await following(host, clock);
		await conversation.submit("first", []);
		await settle();
		const compact = async () => {
			clock.advance(241_000);
			await settle();
		};
		return { host, cli, conversation, compact };
	}

	const said = (host: FakeHost) =>
		host.inLog.flatMap(({ line }) => {
			const sent = JSON.parse(line) as {
				type: string;
				message?: { content: string };
			};
			return sent.type === "user" ? [sent.message!.content] : [];
		});

	it("stops the CLI once the compaction ends, and starts it again on the same session for the next message", async () => {
		const { host, conversation, compact } = await warm();
		await compact();
		expect(said(host)).toEqual(["first", "/compact"]);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		expect(host.restarts).toEqual([]);
		await conversation.submit("again", []);
		await settle();
		expect(host.restarts).toEqual([
			{ args: ["--resume", "s-1"], mark: [RESTART_MARK] },
		]);
		expect(said(host)).toEqual(["first", "/compact", "again"]);
		const { transcript } = conversation.reading();
		expect(transcript.session.sessionId).toBe("s-1");
		expect(transcript.state).toEqual({ phase: "ready", turn: "none" });
		await conversation.stop();
	});

	it("is asleep for a DevHub that attaches again, which starts it again for a command", async () => {
		const { host, conversation, compact } = await warm();
		await compact();
		await conversation.stop();
		const again = await following(host, new HandClock(Date.now()));
		expect(host.restarts).toEqual([]);
		await again.command({
			kind: "send",
			text: "later",
			images: [],
			origin: "person",
		});
		await settle();
		expect(host.restarts).toHaveLength(1);
		expect(said(host)).toEqual(["first", "/compact", "later"]);
		await again.stop();
	});

	it("keeps the CLI up when a message came in during the compaction", async () => {
		const { host, cli, conversation, compact } = await warm();
		cli.hold = true;
		await compact();
		await conversation.submit("meanwhile", []);
		cli.hold = false;
		endTurn(host);
		await settle();
		expect(said(host)).toEqual(["first", "/compact", "meanwhile"]);
		expect(host.sleeps).toEqual([]);
		await conversation.stop();
	});

	it("keeps the CLI up while an MCP sign-in runs", async () => {
		const { host, conversation, compact } = await warm();
		await conversation.showSignIn({
			server: "docs",
			phase: "running",
			output: "",
			callback: undefined,
			failure: undefined,
		});
		await compact();
		expect(said(host)).toEqual(["first", "/compact"]);
		expect(host.sleeps).toEqual([]);
		await conversation.stop();
	});
});

/**
 * A clock whose timers count only the time the machine was awake, as a Mac's
 * do: `sleep` moves the time of day on and no timer with it.
 */
class AwakeClock implements LimitResumeClock {
	#now: number;
	#awake = 0;
	#timers: { at: number; then: () => void; off: boolean }[] = [];

	constructor(now: number) {
		this.#now = now;
	}

	now(): number {
		return this.#now;
	}

	after(ms: number, then: () => void): () => void {
		const timer = { at: this.#awake + ms, then, off: false };
		this.#timers.push(timer);
		return () => {
			timer.off = true;
		};
	}

	/** The machine sleeps for `ms`. */
	sleep(ms: number): void {
		this.#now += ms;
	}

	/** The machine is awake for `ms`, calling every timer that comes due. */
	advance(ms: number): void {
		this.#now += ms;
		this.#awake += ms;
		for (;;) {
			const due = this.#timers
				.filter((each) => !each.off && each.at <= this.#awake)
				.sort((a, b) => a.at - b.at)[0];
			if (due === undefined) return;
			due.off = true;
			due.then();
		}
	}
}

describe("asleep after sitting idle for the limit", () => {
	// No compaction at all: the limit alone releases the CLI.
	const IDLE: CacheKeepSettings = {
		enabled: false,
		leadSeconds: 60,
		minTokens: 20_000,
		sleepIdleAfterSeconds: 3600,
	};
	const HOUR = 3_600_000;

	async function following(
		host: FakeHost,
		clock: LimitResumeClock,
		settings: CacheKeepSettings = IDLE,
	) {
		const conversation = new AgentConversation(
			host,
			// The boot the permission fixture's request ids name.
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
			{ settings: () => settings, clock },
		);
		conversation.start();
		await settle();
		return conversation;
	}

	/** One answered turn, no cache usage at all (a small context): never compacted. */
	async function answered<Clock extends LimitResumeClock = HandClock>(
		clock: Clock = new HandClock(Date.now()) as unknown as Clock,
	) {
		const host = new FakeHost();
		const cli = answeringCli(host);
		const conversation = await following(host, clock);
		await conversation.submit("first", []);
		await settle();
		return { host, cli, clock, conversation };
	}

	const later = async (clock: { advance(ms: number): void }, ms: number) => {
		clock.advance(ms);
		await settle();
	};

	it("stops the CLI of a small conversation an hour after its turn, and not before; the next message starts it again", async () => {
		const { host, clock, conversation } = await answered();
		expect(
			conversation.reading().transcript.usage?.promptCache,
		).toBeUndefined();
		await later(clock, HOUR - 1000);
		expect(host.sleeps).toEqual([]);
		await later(clock, 1000);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		expect(observeConversation(conversation.reading()).status).toBe("idle");
		await conversation.submit("again", []);
		await settle();
		expect(host.restarts).toEqual([
			{ args: ["--resume", "s-1"], mark: [RESTART_MARK] },
		]);
		await conversation.stop();
	});

	it("counts the hour on through a link lost and found again, and keeps the host's record", async () => {
		const { host, clock, conversation } = await answered();
		const due = conversation.sleepDueAt();
		expect(due).toBeDefined();
		const marks = [...host.marks];
		await later(clock, HOUR / 2);
		host.lose();
		await settle();
		expect(conversation.reading().lost?.code).toBe("stream_lost");
		// Nothing is put to sleep while the host cannot be reached.
		expect(conversation.sleepDueAt()).toBeUndefined();
		conversation.reattach();
		await settle();
		conversation.reattach();
		await settle();
		expect(conversation.reading().lost).toBeUndefined();
		expect(conversation.sleepDueAt()).toBe(due);
		expect(host.marks).toEqual(marks);
		await later(clock, HOUR / 2);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		await conversation.stop();
	});

	it("stops the CLI of an Agent never sent a message, as one never focused", async () => {
		const host = new FakeHost();
		answeringCli(host);
		const clock = new HandClock(Date.now());
		const conversation = await following(host, clock);
		expect(conversation.reading().transcript.state).toEqual({
			phase: "ready",
			turn: "none",
		});
		await later(clock, HOUR);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		await conversation.stop();
	});

	it("acts on a timer that comes hours late, as after the Mac slept", async () => {
		const { host, clock, conversation } = await answered();
		await later(clock, 9 * HOUR);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		await conversation.stop();
	});

	it("stops the CLI whose last turn ended in an error", async () => {
		const host = new FakeHost();
		const cli = answeringCli(host);
		cli.hold = true;
		const clock = new HandClock(Date.now());
		const conversation = await following(host, clock);
		await conversation.submit("first", []);
		await settle();
		host.print(
			JSON.stringify({
				type: "result",
				num_turns: 1,
				subtype: "error_during_execution",
				is_error: true,
				duration_ms: 100,
				session_id: "s-1",
			}),
		);
		await settle();
		expect(conversation.reading().transcript.state).toEqual({
			phase: "ready",
			turn: "none",
		});
		await later(clock, HOUR);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		await conversation.stop();
	});

	it("keeps up a CLI waiting on the person's answer however long, and stops it an hour after it is answered", async () => {
		const host = new FakeHost();
		const cli = scriptedCli(host);
		const clock = new HandClock(Date.now());
		const conversation = await following(host, clock);
		await conversation.command({
			kind: "send",
			images: [],
			text: "Run pwd with Bash",
			origin: "person",
		});
		await settle();
		await later(clock, 5 * HOUR);
		expect(host.sleeps).toEqual([]);
		expect(observeConversation(conversation.reading()).status).toBe("waiting");
		await conversation.command({
			kind: "answer",
			request: requestId("perm-1"),
			answer: { kind: "choice", choiceId: "allow", text: undefined },
		});
		await settle();
		expect(cli.remaining()).toBe(0);
		await later(clock, HOUR - 1000);
		expect(host.sleeps).toEqual([]);
		await later(clock, 1000);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		await conversation.stop();
	});

	it("stops it again an hour after it was started again for something that took no turn", async () => {
		const { host, clock, conversation } = await answered();
		await later(clock, HOUR);
		expect(host.sleeps).toHaveLength(1);
		await conversation.restart();
		await settle();
		expect(host.restarts).toHaveLength(1);
		await later(clock, HOUR);
		expect(host.sleeps).toHaveLength(2);
		await conversation.stop();
	});

	it("counts the hour from the journal's last change for a DevHub that attaches again", async () => {
		const first = await answered();
		await first.conversation.stop();

		// Idle for two hours when DevHub comes back: asleep at once.
		const host = first.host;
		host.elapse(2 * 3600);
		const clock = new HandClock(Date.now());
		const again = await following(host, clock);
		await later(clock, 0);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		await again.stop();
	});

	it("leaves the rest of the hour to a DevHub that attaches again sooner", async () => {
		const first = await answered();
		await first.conversation.stop();
		const host = first.host;
		host.elapse(600);
		const clock = new HandClock(Date.now());
		const again = await following(host, clock);
		await later(clock, HOUR - 600_000 - 1000);
		expect(host.sleeps).toEqual([]);
		await later(clock, 1000);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		await again.stop();
	});

	it("says so on the Agent when the CLI could not be stopped, and tries again in the next idle period", async () => {
		const { host, clock, conversation } = await answered();
		host.refuseSleep = true;
		await later(clock, HOUR);
		expect(host.sleeps).toEqual([]);
		expect(observeConversation(conversation.reading()).failure).toEqual({
			code: "conversation_release_failed",
			detail:
				"待機中のこのエージェントの CLI を止めてメモリを空けられなかったため、CLI はまだ動いています: the fake host did not stop its CLI",
		});
		// Not tried again and again while it sits.
		await later(clock, 3 * HOUR);
		expect(host.sleeps).toEqual([]);
		await conversation.submit("again", []);
		await settle();
		expect(observeConversation(conversation.reading()).failure).toBeUndefined();
		await later(clock, HOUR);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		await conversation.stop();
	});

	it("says what a stop of the CLI left running, asleep all the same", async () => {
		const { host, clock, conversation } = await answered();
		host.leaveRunning = true;
		await later(clock, HOUR);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		expect(observeConversation(conversation.reading()).failure).toEqual({
			code: "conversation_release_failed",
			detail:
				"DevHub はこのエージェントの CLI を止めましたが、CLI が始めたものの一部はまだ動いています: these processes it started are still running after SIGKILL: 4242",
		});
		await conversation.stop();
	});

	it("counts from when it became idle across restarts of DevHub before the hour, whatever moved the journal since", async () => {
		const first = await answered();
		await first.conversation.stop();
		const host = first.host;
		// DevHub away for 30 minutes; the CLI's own lines and what DevHub
		// wrote on attaching moved the journal meanwhile.
		host.elapse(30 * 60);
		host.age = 0;
		const second = new HandClock(Date.now());
		const again = await following(host, second);
		await later(second, 10 * 60_000);
		expect(host.sleeps).toEqual([]);
		await again.stop();
		// Away 10 more minutes, the journal moved again: 20 minutes are left.
		host.elapse(10 * 60);
		host.age = 0;
		const third = new HandClock(Date.now());
		const last = await following(host, third);
		await later(third, 20 * 60_000 - 1000);
		expect(host.sleeps).toEqual([]);
		await later(third, 1000);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		await last.stop();
	});

	it("is put to sleep at once by a DevHub restarted after the hour, attached again and never shown, though the journal moved since", async () => {
		const first = await answered();
		await first.conversation.stop();
		const host = first.host;
		host.elapse(2 * 3600);
		host.age = 0;
		// Followed as the round follows every GUI Agent it finds: no page,
		// no message, nothing asked of it.
		const clock = new HandClock(Date.now());
		const again = await following(host, clock);
		await later(clock, 0);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		expect(observeConversation(again.reading())).toMatchObject({
			status: "idle",
			asleep: true,
		});
		await again.stop();
	});

	it("records when it became idle on the host, once per idle period, for a DevHub attaching later", async () => {
		const { host, conversation } = await answered();
		const end = host.journal.findIndex((each) =>
			each.line.includes('"type":"result"'),
		);
		expect(host.marks).toEqual([
			// Never sent a message: idle once the greeting was answered.
			{ offset: expect.any(Number), ago: 0 },
			// Then from the line that ended its turn.
			{ offset: host.journal[end - 1]!.offset, ago: 0 },
		]);
		await conversation.stop();
	});

	it("falls back on the journal's last change, and records it, when no DevHub recorded this idle period", async () => {
		const first = await answered();
		await first.conversation.stop();
		const host = first.host;
		// An idle record of an earlier period, from before this turn.
		host.idle = { offset: 0, age: 5 * 3600 };
		host.age = 20 * 60;
		const clock = new HandClock(Date.now());
		const again = await following(host, clock);
		expect(host.marks.at(-1)).toEqual({
			offset: host.idle.offset,
			ago: 20 * 60,
		});
		await later(clock, 40 * 60_000 - 1000);
		expect(host.sleeps).toEqual([]);
		await later(clock, 1000);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		await again.stop();
	});

	it("is put to sleep by the clock, though its timer did not count the time the Mac slept", async () => {
		const clock = new AwakeClock(Date.now());
		const { host, conversation } = await answered(clock);
		clock.sleep(3 * HOUR);
		await later(clock, 60_000);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		await conversation.stop();
	});

	it("keeps up a CLI the CLI's own list has working in the background, and stops it an hour after the list empties, whatever its call still says", async () => {
		const host = new FakeHost();
		const cli = answeringCli(host);
		const clock = new HandClock(Date.now());
		const conversation = await following(host, clock);
		cli.hold = true;
		await conversation.submit("Start the dev server", []);
		await settle();
		const print = (value: unknown) => host.print(JSON.stringify(value));
		print({
			type: "assistant",
			message: {
				id: "msg_bg",
				role: "assistant",
				content: [
					{
						type: "tool_use",
						id: "toolu_bg",
						name: "Bash",
						input: { command: "npm run dev", run_in_background: true },
					},
				],
			},
			parent_tool_use_id: null,
			session_id: "s-1",
			uuid: "a-bg",
		});
		const listed = (tasks: unknown[]) =>
			print({
				type: "system",
				subtype: "background_tasks_changed",
				session_id: "s-1",
				uuid: `l-${String(tasks.length)}`,
				tasks,
			});
		listed([
			{
				task_id: "b1",
				task_type: "local_bash",
				description: "Start the dev server",
			},
		]);
		print({
			type: "user",
			message: {
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "toolu_bg",
						content: "Command running in background with ID: b1",
						is_error: false,
					},
				],
			},
			parent_tool_use_id: null,
			session_id: "s-1",
			uuid: "u-bg",
			tool_use_result: {
				stdout: "",
				stderr: "",
				interrupted: false,
				backgroundTaskId: "b1",
			},
		});
		print({
			type: "result",
			num_turns: 1,
			subtype: "success",
			is_error: false,
			duration_ms: 100,
			result: "started",
			session_id: "s-1",
		});
		await settle();
		expect(observeConversation(conversation.reading()).status).toBe(
			"background",
		);
		await later(clock, 3 * HOUR);
		expect(host.sleeps).toEqual([]);
		// The task ended, and the CLI said so only in its list: no
		// notification ever came for the call.
		listed([]);
		await settle();
		expect(
			conversation
				.reading()
				.transcript.entries.find((each) => each.id === "tool:toolu_bg"),
		).toMatchObject({ background: { state: "running" } });
		expect(observeConversation(conversation.reading()).status).toBe("idle");
		await later(clock, HOUR - 1000);
		expect(host.sleeps).toEqual([]);
		await later(clock, 1000);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		// Asleep, nothing the stopped CLI ran is drawn as running, here and
		// for a DevHub that reads the journal again.
		const call = (reading: { transcript: { entries: readonly unknown[] } }) =>
			reading.transcript.entries.find(
				(each) => (each as { id: string }).id === "tool:toolu_bg",
			);
		expect(call(conversation.reading())).toMatchObject({
			background: { state: "unknown" },
		});
		await conversation.stop();
		const again = await following(host, new HandClock(Date.now()));
		expect(call(again.reading())).toMatchObject({
			background: { state: "unknown" },
		});
		expect(observeConversation(again.reading())).toMatchObject({
			status: "idle",
			asleep: true,
		});
		await again.stop();
	});

	it("never stops it with the limit at 0", async () => {
		const host = new FakeHost();
		answeringCli(host);
		const clock = new HandClock(Date.now());
		const conversation = await following(host, clock, {
			...IDLE,
			sleepIdleAfterSeconds: 0,
		});
		await conversation.submit("first", []);
		await settle();
		await later(clock, 24 * HOUR);
		expect(host.sleeps).toEqual([]);
		expect(clock.pending).toBe(0);
		await conversation.stop();
	});
});

describe("asleep once the prompt cache goes cold", () => {
	// No compaction: the cache's end alone, well before the hour.
	const COLD: CacheKeepSettings = {
		enabled: false,
		leadSeconds: 60,
		minTokens: 20_000,
		sleepIdleAfterSeconds: 3600,
	};
	const HOUR = 3_600_000;
	/** A response that wrote 3,000 tokens to the 5-minute cache: a small context. */
	const SMALL = {
		input_tokens: 10,
		cache_creation_input_tokens: 3_000,
		cache_read_input_tokens: 0,
		output_tokens: 10,
		cache_creation: {
			ephemeral_5m_input_tokens: 3_000,
			ephemeral_1h_input_tokens: 0,
		},
	};

	async function cached(settings: CacheKeepSettings = COLD) {
		const host = new FakeHost();
		const cli = answeringCli(host);
		cli.usage = SMALL;
		const clock = new HandClock(Date.now());
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot"),
			() => undefined,
			resumeOff(),
			{ settings: () => settings, clock },
		);
		conversation.start();
		await settle();
		return { host, cli, clock, conversation };
	}

	const later = async (clock: HandClock, ms: number) => {
		clock.advance(ms);
		await settle();
	};

	const said = (host: FakeHost) =>
		host.inLog.flatMap(({ line }) => {
			const sent = JSON.parse(line) as {
				type: string;
				message?: { content: string };
			};
			return sent.type === "user" ? [sent.message!.content] : [];
		});

	it("stops the CLI of a small conversation when its cache expires, not before, and compacts nothing", async () => {
		const { host, clock, conversation } = await cached();
		await conversation.submit("first", []);
		await settle();
		const expiresAt =
			conversation.reading().transcript.usage?.promptCache?.expiresAt;
		expect(expiresAt).toBeDefined();
		expect(conversation.sleepDueAt()).toBe(expiresAt);
		await later(clock, 290_000);
		expect(host.sleeps).toEqual([]);
		await later(clock, 15_000);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		expect(said(host)).toEqual(["first"]);
		await conversation.submit("again", []);
		await settle();
		expect(host.restarts).toEqual([
			{ args: ["--resume", "s-1"], mark: [RESTART_MARK] },
		]);
		await conversation.stop();
	});

	it("stops it as soon as it is idle when the cache went cold during the turn", async () => {
		const { host, cli, clock, conversation } = await cached();
		cli.hold = true;
		await conversation.submit("first", []);
		await settle();
		await later(clock, 400_000);
		expect(host.sleeps).toEqual([]);
		cli.hold = false;
		endTurn(host);
		await settle();
		await later(clock, 0);
		expect(host.sleeps).toEqual([[SLEEP_MARK]]);
		await conversation.stop();
	});

	it("leaves one started again for something that took no turn to the limit, not the same cache again", async () => {
		const { host, clock, conversation } = await cached();
		await conversation.submit("first", []);
		await settle();
		await later(clock, 305_000);
		expect(host.sleeps).toHaveLength(1);
		await conversation.restart();
		await settle();
		expect(host.restarts).toHaveLength(1);
		await later(clock, 60_000);
		expect(host.sleeps).toHaveLength(1);
		await later(clock, HOUR);
		expect(host.sleeps).toHaveLength(2);
		await conversation.stop();
	});

	it("never stops it at 0, its cache cold or not", async () => {
		const { host, clock, conversation } = await cached({
			...COLD,
			sleepIdleAfterSeconds: 0,
		});
		await conversation.submit("first", []);
		await settle();
		await later(clock, 24 * HOUR);
		expect(host.sleeps).toEqual([]);
		await conversation.stop();
	});
});

describe("a settings file DevHub cannot use", () => {
	// The settings a GUI Agent's conversation asks on every change —
	// `[agents]`' usage-limit and cache settings — come from the one object
	// that owns the file, as `wireAgents` hands them over. A file DevHub
	// cannot use used to make those questions throw, and the conversation
	// took that for a failure it did not expect and stopped following.
	let directory: string;
	let file: string;

	beforeEach(() => {
		directory = makeScratchDir("conversation-settings");
		file = join(directory, "settings.toml");
	});

	afterEach(() => {
		removeScratchDir(directory);
	});

	const VERSION = `version = ${String(CONFIG_SCHEMA_VERSION)}`;
	const BROKEN = `${VERSION}\n[general]\ndefault_view = "sideways"\n[appearance]\nmode = "dusk"\n`;

	async function settingsFrom(text: string): Promise<RunningSettings> {
		writeFileSync(file, text, "utf8");
		return RunningSettings.load(
			new ConfigStore({ file }),
			profileLocations(DEFAULT_PROFILE, directory),
		);
	}

	function following(settings: RunningSettings): {
		readonly host: FakeHost;
		readonly conversation: AgentConversation;
	} {
		const host = new FakeHost();
		answeringCli(host);
		const records = memoryRecords();
		const conversation = new AgentConversation(
			host,
			new ClaudeAdapter("boot-a"),
			() => undefined,
			{
				settings: () => limitResumeSettingsOf(settings.config),
				record: {
					get: () => records.get("agent"),
					set: (record) => records.set("agent", record),
				},
				clock: new HandClock(0),
			},
			{ settings: () => cacheKeepSettingsOf(settings.config) },
		);
		conversation.start();
		return { host, conversation };
	}

	it("edited in while a conversation is following: it keeps following", async () => {
		const settings = await settingsFrom(`${VERSION}\n`);
		const { conversation } = following(settings);
		await settle();
		await conversation.submit("first", []);
		await settle();

		writeFileSync(file, BROKEN, "utf8");
		const refused: string[] = [];
		settings.subscribe({ refused: (notice) => refused.push(notice.code) });
		await settings.check();
		expect(refused).toEqual(["settings_refused"]);

		await conversation.submit("second", []);
		await settle();
		const reading = conversation.reading();
		expect(reading.crashed).toBeUndefined();
		expect(reading.lost).toBeUndefined();
		expect(ids(conversation)).toEqual([
			"user:u1",
			"assistant:msg_1:0",
			"turn:1",
			"user:u2",
			"assistant:msg_2:0",
			"turn:2",
		]);
		await conversation.stop();
	});

	it("broken when DevHub started: a conversation starts and follows on the defaults", async () => {
		const settings = await settingsFrom(BROKEN);
		expect(settings.launchRefusal?.code).toBe("settings_refused");
		const { conversation } = following(settings);
		await settle();
		await conversation.submit("first", []);
		await settle();
		expect(conversation.reading().crashed).toBeUndefined();
		expect(ids(conversation)).toEqual([
			"user:u1",
			"assistant:msg_1:0",
			"turn:1",
		]);
		await conversation.stop();
	});
});
