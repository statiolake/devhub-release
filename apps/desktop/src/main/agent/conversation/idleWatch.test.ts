/**
 * What a conversation does by the clock: it goes on after a usage limit,
 * compacts before its cache ends, and puts an idle CLI to sleep.
 */

import type { Clock } from "../../../model/clock.js";
import { RESET_MARGIN_MS } from "../../../model/conversationReadings.js";
import { conversationWith } from "./ports.testKit.js";
import { describe, it, expect } from "vitest";
import { type LimitResumeSettings, SOONEST_MS } from "./limitResume.js";
import { ownLineOf } from "./ownLines.js";
import {
	settle,
	answeringCli,
	endTurn,
	scriptedCli,
	AwakeClock,
} from "./conversation.testKit.js";
import { FakeHost } from "./fakeHost.testKit.js";
import { HandClock, RESUME_ON, RESUME_OFF } from "./limitResume.testKit.js";
import type { AgentConversation } from "./conversation.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import type { SleepSettings } from "./sleepPlan.js";
import { SLEEP_MARK } from "./conversationHost.js";
import { RESTART_MARK } from "./journalMarks.js";
import { observeConversation } from "./reading.js";
import { requestId } from "../../../model/conversation.js";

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
		settings: LimitResumeSettings = RESUME_ON,
	): Promise<AgentConversation> {
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot"),
			clock,
			settings: () => ({ limitResume: settings }),
		});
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
		const conversation = await following(host, clock, settings);
		cli.hold = true;
		await conversation.submit("go", []);
		await settle();
		printLimit(host, resetsAt);
		await settle();
		return { host, cli, clock, conversation };
	}

	const resume = (conversation: AgentConversation) =>
		conversation.reading().transcript.limitResume;
	/** What was decided about its stops, as the journal keeps it. */
	const kept = (host: FakeHost) =>
		host.inLog.flatMap(({ line }) => {
			const own = ownLineOf(line);
			return own?.type === "devhub_limit" ? [own.record.stop] : [];
		});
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
		const { host, clock, conversation } = await stopped();
		expect(resume(conversation)).toEqual({ kind: "scheduled", at: DUE });
		expect(kept(host)).toEqual([{ entry: "turn:1", at: DUE }]);

		clock.advance(DUE - BEFORE - 1);
		await settle();
		expect(written(host)).toEqual(["person go"]);

		clock.advance(1);
		await settle();
		expect(written(host)).toEqual(["person go", "after-limit 続けて"]);
		expect(resume(conversation)).toBeUndefined();
		expect(kept(host).at(-1)).toEqual({ entry: "turn:1" });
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

	describe("whose CLI is started again where that limit does not hold", () => {
		it("goes on at once, once, though the resume is off or was cancelled", async () => {
			for (const settings of [RESUME_ON, RESUME_OFF]) {
				const { host, clock, conversation } = await stopped(settings);
				await conversation.cancelLimitResume();
				await conversation.restart({ limitLifted: true });
				await settle();
				expect(written(host)).toEqual(["person go", "after-limit 続けて"]);
				expect(resume(conversation)).toBeUndefined();
				clock.advance(DUE - BEFORE);
				await settle();
				expect(written(host)).toHaveLength(2);
				await conversation.stop();
			}
		});

		it("stands stopped after any other restart", async () => {
			const { host, clock, conversation } = await stopped();
			await conversation.restart();
			await settle();
			clock.advance(DUE - BEFORE);
			await settle();
			expect(written(host)).toEqual(["person go"]);
			await conversation.stop();
		});

		it("is told only what the person wrote meanwhile", async () => {
			const { host, conversation } = await stopped();
			const restarted = conversation.restart({ limitLifted: true });
			await conversation.submit("never mind", []);
			await restarted;
			await settle();
			endTurn(host);
			await settle();
			expect(written(host)).toEqual(["person go", "person never mind"]);
			await conversation.stop();
		});

		it("is started again all the same when the words could not be written, which is said until it is dismissed", async () => {
			const { host, conversation } = await stopped();
			// The message, not the greeting before it.
			const write = host.write.bind(host);
			host.write = (line, afterOffset, at) => {
				host.refuseWrite = line.includes('"type":"user"');
				return write(line, afterOffset, at);
			};
			await conversation.restart({ limitLifted: true });
			await settle();
			expect(host.restarts).toHaveLength(1);
			expect(written(host)).toEqual(["person go"]);
			expect(resume(conversation)).toMatchObject({ kind: "failed" });
			conversation.reconsiderSleep();
			await conversation.showSignIn(undefined);
			expect(resume(conversation)).toMatchObject({ kind: "failed" });
			await conversation.cancelLimitResume();
			expect(resume(conversation)).toBeUndefined();
			await conversation.stop();
		});
	});

	it("is cancelled by the person's Cancel, and nothing is written", async () => {
		const { host, clock, conversation } = await stopped();
		await conversation.cancelLimitResume();
		expect(resume(conversation)).toBeUndefined();
		expect(kept(host).at(-1)).toEqual({ entry: "turn:1" });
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

	it("wakes a CLI that slept meanwhile, and is written once it is up", async () => {
		const { host, clock, conversation } = await stopped();
		await host.sleep([SLEEP_MARK]);
		await settle();
		expect(resume(conversation)).toEqual({ kind: "scheduled", at: DUE });
		clock.advance(DUE - BEFORE);
		await settle();
		expect(host.restarts).toHaveLength(1);
		expect(written(host)).toEqual(["person go", "after-limit 続けて"]);
		await conversation.stop();
	});

	it("is not written once the person spoke while the CLI was woken for it", async () => {
		const { host, cli, clock, conversation } = await stopped();
		await host.sleep([SLEEP_MARK]);
		await settle();
		cli.hold = false;
		clock.advance(DUE - BEFORE);
		const mine = conversation.submit("never mind", []);
		await settle();
		await mine;
		expect(host.restarts).toHaveLength(1);
		expect(written(host)).toEqual(["person go", "person never mind"]);
		expect(resume(conversation)).toBeUndefined();
		await conversation.stop();
	});

	it("stops timing when the conversation is no longer followed, and keeps what it decided", async () => {
		const { host, clock, conversation } = await stopped();
		await conversation.stop();
		expect(clock.pending).toBe(0);
		expect(kept(host).at(-1)?.at).toBe(DUE);
	});

	it("survives a restart of DevHub, at the same time", async () => {
		const { host, conversation } = await stopped();
		await conversation.stop();

		const clock = new HandClock(BEFORE + 60_000);
		const again = await following(host, clock);
		expect(resume(again)).toEqual({ kind: "scheduled", at: DUE });
		clock.advance(DUE - BEFORE - 60_000);
		await settle();
		expect(written(host)).toEqual(["person go", "after-limit 続けて"]);
		await again.stop();
	});

	it("is written soon after a restart of DevHub when its time passed meanwhile, once", async () => {
		const { host, conversation } = await stopped();
		await conversation.stop();

		const late = DUE + 3_600_000;
		const clock = new HandClock(late);
		const again = await following(host, clock);
		expect(resume(again)).toEqual({
			kind: "scheduled",
			at: late + SOONEST_MS,
		});
		clock.advance(SOONEST_MS);
		await settle();
		expect(written(host)).toEqual(["person go", "after-limit 続けて"]);
		await again.stop();

		const third = await following(host, new HandClock(late + 60_000));
		expect(resume(third)).toBeUndefined();
		await third.stop();
	});

	it("stays cancelled across a restart of DevHub", async () => {
		const { host, conversation } = await stopped();
		await conversation.cancelLimitResume();
		await conversation.stop();
		const clock = new HandClock(BEFORE);
		const again = await following(host, clock);
		expect(resume(again)).toBeUndefined();
		clock.advance(DUE - BEFORE);
		await settle();
		expect(written(host)).toEqual(["person go"]);
		await again.stop();
	});

	it("is not resumed for an earlier stop the replay passes on its way", async () => {
		const { host, clock, conversation } = await stopped();
		await conversation.submit("try again", []);
		await settle();
		printLimit(host, RESETS + 3600);
		await settle();
		const second = (RESETS + 3600) * 1000 + RESET_MARGIN_MS;
		expect(resume(conversation)).toEqual({ kind: "scheduled", at: second });
		await conversation.stop();

		const restarted = new HandClock(clock.now());
		const again = await following(host, restarted);
		expect(resume(again)).toEqual({ kind: "scheduled", at: second });
		restarted.advance(DUE - restarted.now());
		await settle();
		expect(written(host)).toEqual(["person go", "person try again"]);
		restarted.advance(second - restarted.now());
		await settle();
		expect(written(host)).toEqual([
			"person go",
			"person try again",
			"after-limit 続けて",
		]);
		await again.stop();
	});

	it("says so, and writes nothing, when CLI がリセット時刻を知らせていません。続けるにはメッセージを送ってください", async () => {
		const { host, clock, conversation } = await stopped(RESUME_ON, null);
		expect(resume(conversation)).toEqual({
			kind: "unscheduled",
			reason:
				"CLI がリセット時刻を知らせていません。続けるにはメッセージを送ってください",
		});
		expect(clock.pending).toBe(0);
		await conversation.cancelLimitResume();
		expect(resume(conversation)).toBeUndefined();
		clock.advance(DUE - BEFORE);
		await settle();
		expect(written(host)).toEqual(["person go"]);
		await conversation.stop();
	});

	it("is over in the journal too once the conversation went on, so a restart does not bring it back", async () => {
		const { host, clock, conversation } = await stopped();
		await conversation.submit("never mind", []);
		await settle();
		expect(kept(host)).toEqual([
			{ entry: "turn:1", at: DUE },
			{ entry: "turn:1" },
		]);
		await conversation.stop();
		const again = await following(host, clock);
		expect(resume(again)).toBeUndefined();
		await again.stop();
	});

	it("does nothing when Settings turn it off", async () => {
		const { host, clock, conversation } = await stopped(RESUME_OFF);
		expect(resume(conversation)).toBeUndefined();
		clock.advance(DUE - BEFORE);
		await settle();
		expect(written(host)).toEqual(["person go"]);
		await conversation.stop();
	});

	it("says why when the message could not be written, and does not try again", async () => {
		const { host, clock, conversation } = await stopped();
		host.refuseWrite = true;
		clock.advance(DUE - BEFORE);
		await settle();
		expect(resume(conversation)).toEqual({
			kind: "failed",
			failure: "エージェントの CLI はもう動いていません。",
		});
		expect(kept(host).at(-1)).toEqual({ entry: "turn:1" });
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
	const KEEP: SleepSettings = {
		autoCompact: true,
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
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot"),
			clock,
			settings: () => ({ sleep: KEEP }),
		});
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
		await again.submit("later", []);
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

	it("compacts with sleeping off (0), and keeps the CLI up", async () => {
		const host = new FakeHost();
		const cli = answeringCli(host);
		cli.usage = WARM;
		const clock = new HandClock(Date.now());
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot"),
			clock,
			settings: () => ({ sleep: { ...KEEP, sleepIdleAfterSeconds: 0 } }),
		});
		conversation.start();
		await settle();
		await conversation.submit("first", []);
		await settle();
		expect(conversation.reading().autoCompactAt).toBeDefined();
		expect(conversation.sleepDueAt()).toBeUndefined();
		clock.advance(241_000);
		await settle();
		expect(said(host).slice(0, 2)).toEqual(["first", "/compact"]);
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

describe("asleep after sitting idle for the limit", () => {
	// No compaction at all: the limit alone releases the CLI.
	const IDLE: SleepSettings = {
		autoCompact: false,
		leadSeconds: 60,
		minTokens: 20_000,
		sleepIdleAfterSeconds: 3600,
	};
	const HOUR = 3_600_000;

	async function following(
		host: FakeHost,
		clock: Clock,
		settings: SleepSettings = IDLE,
	) {
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
			clock,
			settings: () => ({ sleep: settings }),
		});
		conversation.start();
		await settle();
		return conversation;
	}

	/** One answered turn, no cache usage at all (a small context): never compacted. */
	async function answered<Held extends Clock = HandClock>(
		clock: Held = new HandClock(Date.now()) as unknown as Held,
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
		await conversation.submit("Run pwd with Bash", []);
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
			reason: {
				message:
					"待機中のこのエージェントの CLI を止めてメモリを空けられなかったため、CLI はまだ動いています: the fake host did not stop its CLI",
				shown:
					"待機中のこのエージェントの CLI を止めてメモリを空けられなかったため、CLI はまだ動いています: エージェントの CLI に書き込めませんでした。",
			},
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
			reason: {
				message:
					"DevHub はこのエージェントの CLI を止めましたが、CLI が始めたものの一部はまだ動いています: these processes it started are still running after SIGKILL: 4242",
				shown:
					"エージェントの CLI は止めましたが、CLI が始めたプロセスがまだ残っています。",
			},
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
	const COLD: SleepSettings = {
		autoCompact: false,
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

	async function cached(settings: SleepSettings = COLD) {
		const host = new FakeHost();
		const cli = answeringCli(host);
		cli.usage = SMALL;
		const clock = new HandClock(Date.now());
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot"),
			clock,
			settings: () => ({ sleep: settings }),
		});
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

	it("stops the CLI of a small conversation a minute before its cache expires, not before, and compacts nothing", async () => {
		const { host, clock, conversation } = await cached();
		await conversation.submit("first", []);
		await settle();
		const expiresAt =
			conversation.reading().transcript.usage?.promptCache?.expiresAt;
		expect(expiresAt).toBeDefined();
		expect(conversation.sleepDueAt()).toBe(expiresAt! - 60_000);
		expect(conversation.reading().autoCompactAt).toBeUndefined();
		await later(clock, 230_000);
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
		expect(conversation.sleepDueAt()).toBeUndefined();
		await later(clock, 24 * HOUR);
		expect(host.sleeps).toEqual([]);
		expect(clock.pending).toBe(0);
		await conversation.stop();
	});
});
