/**
 * One conversation, followed live and attached again after a restart.
 *
 * The host here is a fake with the real contract's shape — a journal that
 * grows, an `in.log` that records the offset each write followed — and a
 * scripted CLI behind it that prints the permission fixture's lines one
 * exchange at a time, checking each line DevHub writes against the one the
 * fixture recorded. The adapter is the real Claude adapter.
 */

import type { Clock } from "../../../model/clock.js";
import { SLEEP_OFF } from "./sleepPlan.js";
import { conversationWith } from "./ports.testKit.js";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
	liveTurn,
	settle,
	scriptedCli,
	turns,
	BRITTLE_LINE,
	recording,
	BrittleAdapter,
	drawnAs,
	answeringCli,
	ids,
} from "./conversation.testKit.js";
import { FakeHost } from "./fakeHost.testKit.js";
import {
	newPendingId,
	type Transcript,
	UNREAD_TRANSCRIPT,
} from "../../../model/conversation.js";
import { applyEvent } from "../../../model/transcriptFold.js";
import type { AgentConversation } from "./conversation.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { HandClock } from "./limitResume.testKit.js";
import { observeConversation } from "./reading.js";
import { HostLinkFailure } from "./hostFailure.js";
import { SendLedger } from "../../../model/sendLedger.js";
import { NOTICE_WORDS } from "../../../model/noticeWords.js";
import { noticeAccount } from "./noticeAccount.testKit.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../../model/scratch.testKit.js";
import { join } from "node:path";
import { CONFIG_SCHEMA_VERSION } from "../../../model/configTables/index.js";
import { RunningSettings } from "../../shell/runningSettings.js";
import { writeFileSync } from "node:fs";
import { ConfigStore } from "../../../model/configStore.js";
import { profileLocations, DEFAULT_PROFILE } from "../../../model/profile.js";
import {
	limitResumeSettingsOf,
	sleepSettingsOf,
} from "../../shell/agentConversations.js";
import { spelled } from "../../../model/tomlPath.js";

describe("a conversation followed live", () => {
	it("says another request and what was said last at rest in its facts, whatever its status", async () => {
		const host = new FakeHost();
		scriptedCli(host);
		const asked = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
		});
		asked.start();
		await settle();
		expect(asked.facts()).toMatchObject({ asking: [], lastAtRest: undefined });
		await asked.submit("Run pwd with Bash", []);
		await settle();
		expect(asked.facts()).toMatchObject({
			asking: ["perm-1"],
			lastAtRest: undefined,
		});
		await asked.stop();

		const { conversation } = await turns(["first"]);
		expect(conversation.facts().lastAtRest).toBe("turn:1");
		await conversation.submit("second", []);
		await settle();
		expect(conversation.facts()).toMatchObject({
			observation: { status: "idle" },
			lastAtRest: "turn:2",
		});
		await conversation.stop();
	});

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

		const again = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-b"),
		});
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
		const again: AgentConversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-b"),
			publish: () => {
				const reading = again.reading();
				seen.push({
					status: observeConversation(reading).status,
					restoring: reading.restoring === true,
					unread: reading.transcript.restoring && !again.facts().journalRead,
				});
			},
		});
		again.start();
		await settle();
		// The past turn ran again: working, and every reading of it restoring.
		expect(seen.some((one) => one.status === "working")).toBe(true);
		expect(
			seen
				.filter((one) => one.status === "working")
				.every((one) => one.restoring && one.unread),
		).toBe(true);
		expect(
			observeConversation(again.reading()).standing?.rereading,
		).toBeUndefined();
		expect(again.reading().restoring).toBeUndefined();
		// The page is told once the past is all read, and not before.
		expect(seen.at(-1)?.unread).toBe(false);
		expect(again.reading().transcript.restoring).toBe(false);
		expect(again.facts().journalRead).toBe(true);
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
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
		});
		conversation.start();
		await settle();
		await conversation.submit("Run pwd with Bash", []);
		await settle();
		await conversation.stop();

		const again = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-b"),
		});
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
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
		});
		conversation.start();
		await settle();
		const before = conversation.snapshot();
		host.refuseWrite = true;
		await expect(
			conversation.command({ kind: "mcp", request: { action: "refresh" } }),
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
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
		});
		conversation.start();
		await settle();
		const before = conversation.facts().written;
		host.onWrite = () => undefined;
		const first = await conversation.command({
			kind: "mcp",
			request: { action: "refresh" },
		});
		const second = await conversation.command({
			kind: "mcp",
			request: { action: "refresh" },
		});
		expect(first.written).toBe(before + 1);
		expect(second.written).toBe(first.written + 1);
		expect(conversation.facts().written).toBeGreaterThanOrEqual(second.written);
		await conversation.stop();
	});

	it("counted before a restart is counted again by the replay, so a receipt is still reached", async () => {
		const host = new FakeHost();
		scriptedCli(host);
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
		});
		conversation.start();
		await settle();
		host.onWrite = () => undefined;
		const receipt = await conversation.command({
			kind: "mcp",
			request: { action: "refresh" },
		});
		await conversation.stop();

		const again = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-b"),
		});
		again.start();
		await settle();
		expect(again.facts().written).toBe(receipt.written);
		await again.stop();
	});

	it("goes on counting a turn under way from when its message was sent", async () => {
		const host = new FakeHost();
		scriptedCli(host);
		const on = (boot: string, clock: Clock) =>
			conversationWith({
				host,
				adapter: new ClaudeAdapter(boot),
				clock,
				settings: () => ({ sleep: SLEEP_OFF }),
			});
		const sentAt = 1_800_000_000_000;
		const conversation = on("boot-a", new HandClock(sentAt));
		conversation.start();
		await settle();
		// The CLI thinks on, and prints nothing that says since when.
		host.onWrite = () => undefined;
		await conversation.submit("one", []);
		await conversation.stop();

		const again = on("boot-b", new HandClock(sentAt + 60_000));
		again.start();
		await settle();
		expect(again.reading().transcript.turnStartedAt).toBe(sentAt);
		await again.stop();
	});
});

describe("a message DevHub injects", () => {
	it("is written under the adapter's id, and the facts the orchestrator reads say it is sending", async () => {
		const host = new FakeHost();
		scriptedCli(host);
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
		});
		conversation.start();
		await settle();
		// The CLI takes it in silence: what matters is the line and the facts.
		host.onWrite = () => undefined;
		await conversation.given({
			id: newPendingId(),
			text: "Run pwd with Bash",
			images: [],
			state: { kind: "waiting" },
			devhub: { origin: "injection" },
		});
		await settle();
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
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
		});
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
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
		});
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
		const conversation = conversationWith({
			host,
			adapter: new BrittleAdapter("boot-a"),
			publish,
		});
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

describe("a reply the protocol demands", () => {
	it("is not written again when the line that demanded it is replayed", async () => {
		const host = new FakeHost();
		const hook = JSON.stringify({
			type: "control_request",
			request_id: "c1",
			request: { subtype: "hook_callback" },
		});
		const live = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
		});
		live.start();
		await settle();
		host.print(hook);
		await settle();
		await live.stop();
		const written = host.inLog.length;

		const again = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-b"),
		});
		again.start();
		await settle();
		expect(host.inLog).toHaveLength(written);
		await again.stop();
	});

	it("is written when DevHub stopped before it answered", async () => {
		const host = new FakeHost();
		const live = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
		});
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

		const again = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-b"),
		});
		again.start();
		await settle();
		expect(JSON.parse(host.inLog.at(-1)!.line)).toMatchObject({
			response: { subtype: "error", request_id: "c2" },
		});
		await again.stop();
	});

	it("is written at once", async () => {
		const host = new FakeHost();
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
		});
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
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
			clock: new HandClock(0),
			settings: () => ({
				limitResume: limitResumeSettingsOf(settings.config),
				sleep: sleepSettingsOf(settings.config),
			}),
		});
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
		const leftOut: string[][] = [];
		settings.subscribe({
			leftOut: (entries) =>
				leftOut.push(entries.map(({ path }) => spelled(path ?? []))),
		});
		await settings.check();
		expect(leftOut).toEqual([["general.default_view", "appearance.mode"]]);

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
		expect(settings.leftOut().map(({ path }) => spelled(path ?? []))).toEqual([
			"general.default_view",
			"appearance.mode",
		]);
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
