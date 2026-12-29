/**
 * A conversation whose link to its host fails: lost, followed again by the
 * round, given up on, and followed again when the person asks.
 */

import { HandClock } from "../../../model/clock.testKit.js";
import type { Clock } from "../../../model/clock.js";
import { sessionId } from "../../../model/ids.js";
import { SLEEP_OFF } from "./sleepPlan.js";
import { conversationWith } from "./ports.testKit.js";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
	settle,
	TRIES_AGAIN,
	NOT_READ,
	ownFailure,
	answeringCli,
} from "./conversation.testKit.js";
import { FakeHost, FakeMachine, type LinkCommand } from "./fakeHost.testKit.js";
import type { AgentConversation } from "./conversation.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { openedLater, SLEEP_MARK, hostOn } from "./conversationHost.js";
import { portFailure } from "../../terminal/ports.js";
import { bothRead } from "../../../model/refusal.js";
import {
	type ConversationEvent,
	entryId,
} from "../../../model/conversation.js";
import { HostLink } from "./hostLink.js";
import { noHostInPlace } from "./hostGroups.testKit.js";
import { HostLinkFailure } from "./hostFailure.js";
import { ConversationRefused } from "./failures.js";
import {
	signInFailure,
	unreachableFailure,
} from "../../runtime/sshFailures.js";

describe("a journal stream that is lost", () => {
	it("is read as lost, and attaching again continues from where it stopped", async () => {
		const host = new FakeHost();
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
		});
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
		const conversation = conversationWith({
			host: openedLater(() =>
				Promise.reject(new Error("the machine has no home")),
			),
			adapter: new ClaudeAdapter("boot-a"),
		});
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
		const conversation = conversationWith({
			host: openedLater(() => {
				opened += 1;
				return opened === 1
					? Promise.reject(portFailure("timed_out"))
					: Promise.resolve(host);
			}),
			adapter: new ClaudeAdapter("boot-a"),
		});
		conversation.start();
		await settle();
		expect(conversation.reading().crashed).toBeUndefined();
		expect(conversation.facts().observation.failure).toEqual({
			code: "conversation_host_lost",
			reason: {
				message: `DevHub はこのエージェントのホストを開けませんでした: マシンが時間内に応答しませんでした。 (terminal runtime timed out) ${TRIES_AGAIN}`,
				shown: `${NOT_READ}${TRIES_AGAIN}`,
			},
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
		const conversation = conversationWith({
			host: openedLater(() => {
				opened += 1;
				return Promise.resolve(host);
			}),
			adapter: new ClaudeAdapter("boot-a"),
		});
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
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
		});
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
	const TIMED_OUT = "マシンが時間内に応答しませんでした。";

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
		return conversationWith({ host, adapter: new ClaudeAdapter("boot-a") });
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
			reason: {
				message: `${TIMED_OUT} (terminal runtime timed out)`,
				shown: TIMED_OUT,
			},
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
				: portFailure("unavailable", {
						reason: bothRead("ssh: connection refused"),
					}),
		);
		const conversation = conversationOn(host);
		conversation.start();
		await settle();
		await conversation.followAgain();
		conversation.reattach();
		await settle();
		expect(conversation.facts().observation.failure).toEqual({
			code: "conversation_failed",
			reason: bothRead("マシンを使用できません。ssh: connection refused"),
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
			reason: ownFailure("a bug of DevHub's own"),
		});
		await expect(conversation.followAgain()).rejects.toThrow(
			/問題が起きたため、この会話を追うのをやめました/u,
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
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
			clock,
			settings: () => ({
				sleep: {
					autoCompact: false,
					leadSeconds: 60,
					minTokens: 20_000,
					sleepIdleAfterSeconds: 3600,
				},
			}),
		});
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
 * A case seen in use: a command DevHub ran on the host's machine that the
 * machine did not answer in time — opening the host, a read on attaching,
 * the idle record, the journal's end at the host's exit. It is the host lost,
 * as a write's is: said on the pane with its reason for as long as it lasts,
 * and followed again by the round, with no Retry and no "Conversation
 * stopped".
 */
describe("a command the machine did not answer", () => {
	const TIMED_OUT =
		"マシンが時間内に応答しませんでした。 (terminal runtime timed out)";
	const STATE = "/state/a";
	const SENT_LOG_LOST = `エージェントホスト (the fake の ${STATE}) で入力ログの読み取りができませんでした: ${TIMED_OUT}`;

	function conversationOn(
		machine: FakeMachine,
		clock: Clock = new HandClock(Date.now()),
		published: (event: ConversationEvent) => void = () => undefined,
	): AgentConversation {
		return conversationWith({
			host: hostOn(
				new HostLink(machine, STATE, { pollTenths: 1 }),
				() => ({
					file: "claude",
					args: [],
					env: {},
				}),
				noHostInPlace,
			),
			adapter: new ClaudeAdapter("boot-a"),
			publish: (_revision, event) => published(event),
			clock,
			settings: () => ({ sleep: SLEEP_OFF }),
		});
	}

	/** `what` fails the first `times` it is asked, and is answered after. */
	function timesOut(
		machine: FakeMachine,
		what: LinkCommand,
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
			timesOut(machine, "sentLog", 1, () => portFailure(code));
			const read = await failureOf(link.sentLog());
			expect(read).toBeInstanceOf(HostLinkFailure);
			expect(read).toMatchObject({ code: "read_failed" });
			expect((read as Error).message).toContain(
				`エージェントホスト (the fake の ${STATE}) で入力ログの読み取りができませんでした: `,
			);
		}
		timesOut(machine, "markIdle");
		expect(await failureOf(link.markIdle(0, 0))).toMatchObject({
			code: "write_failed",
			message: `エージェントホスト (the fake の ${STATE}) でエージェントが待機に入った時刻の記録ができませんでした: ${TIMED_OUT}`,
		});
		timesOut(machine, "write");
		expect(await failureOf(link.write("x", 0))).toMatchObject({
			code: "write_unanswered",
			message: `エージェントホスト (the fake の ${STATE}) は行を受け取ったかどうかを答えませんでした: ${TIMED_OUT}`,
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
		timesOut(machine, "sentLog");
		const conversation = conversationOn(machine);
		conversation.start();
		await settle();
		expect(conversation.reading().crashed).toBeUndefined();
		expect(conversation.facts().observation).toEqual({
			status: "unknown",
			standing: { at: "unread" },
			activity: undefined,
			failure: {
				code: "conversation_host_lost",
				reason: {
					message: `${SENT_LOG_LOST} ${TRIES_AGAIN}`,
					shown: `${NOT_READ}${TRIES_AGAIN}`,
				},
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
		machine.host.print(JSON.stringify({ type: "hologram" }));
		await settle();
		expect(kinds(conversation)).toEqual(["notice"]);
		// Greeted once: the attach that failed wrote nothing.
		expect(machine.host.inLog).toHaveLength(1);
		await conversation.stop();
	});

	it("writes nothing before attaching has read the input log, whatever asks", async () => {
		const machine = new FakeMachine();
		timesOut(machine, "sentLog");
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
		await expect(
			conversation.resumeSession(sessionId("s-2"), []),
		).rejects.toThrow(unread);
		await expect(conversation.restart()).rejects.toThrow(unread);
		// The person's message is held, not written, while the CLI is not
		// known to be ready — and cannot be sent at once.
		await conversation.submit("hello", []);
		const held = conversation.reading().transcript.pending;
		expect(held).toHaveLength(1);
		await expect(conversation.sendPendingNow(held[0]!.id)).rejects.toThrow(
			unread,
		);
		expect(machine.host.inLog).toEqual([]);
		await conversation.stop();
	});

	it("says host files gone in their own words, and not that it tries again", async () => {
		const machine = new FakeMachine();
		const gone = "このエージェントのホストの状態が見つかりません。";
		// What is left to do with it, since nothing brings it back.
		const shown = expect.stringMatching(
			/^エージェントの CLI の記録がなくなっているため、.*そのセッションを新しいエージェントで再開してください。$/u,
		) as string;
		machine.refuse = (asked) =>
			asked === "sentLog"
				? Promise.reject(new HostLinkFailure("state_missing", gone, undefined))
				: undefined;
		const conversation = conversationOn(machine);
		conversation.start();
		await settle();
		expect(conversation.facts().observation.failure).toEqual({
			code: "conversation_host_lost",
			reason: { message: gone, shown },
		});
		const refused = await failureOf(
			conversation.command({ kind: "interrupt" }),
		);
		expect(refused).toBeInstanceOf(ConversationRefused);
		expect((refused as ConversationRefused).wire).toMatchObject({
			detail: shown,
			technical: gone,
		});
		await conversation.stop();
	});

	it("stays lost, told once, every round while the machine keeps not answering", async () => {
		const machine = new FakeMachine();
		// Each read of the input log waits for the test to time it out, as a
		// machine that does not answer keeps DevHub waiting for its deadline.
		let answering = false;
		let timeOut = () => {};
		machine.refuse = (asked) =>
			asked === "sentLog" && !answering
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
		machine.host.print(JSON.stringify({ type: "hologram" }));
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
		machine.host.print(JSON.stringify({ type: "hologram" }));
		await settle();
		expect(kinds(conversation)).toEqual(["notice"]);
		timesOut(machine, "journalEnd");
		machine.endHost();
		await settle();
		expect(conversation.reading().crashed).toBeUndefined();
		expect(conversation.facts().observation.failure).toEqual({
			code: "conversation_host_lost",
			reason: {
				message: `エージェントホスト (the fake の ${STATE}) でジャーナルの末尾の読み取りができませんでした: ${TIMED_OUT} ${TRIES_AGAIN}`,
				shown: `${NOT_READ}${TRIES_AGAIN}`,
			},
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
		timesOut(machine, "journalEnd", Number.POSITIVE_INFINITY, () =>
			portFailure("failed", { reason: bothRead("spawn EMFILE") }),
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
		expect(failure?.reason?.shown).toContain(
			"60 回、同じ失敗で追い直せなかったため、DevHub はこの会話を追うのをやめました",
		);
		expect(failure?.reason?.shown).toContain(NOT_READ);
		expect(failure?.reason?.shown).not.toContain("spawn EMFILE");
		expect(failure?.reason?.message).toContain("spawn EMFILE");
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
		timesOut(machine, "sentLog", Number.POSITIVE_INFINITY);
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
		expect(conversation.facts().observation.failure?.reason?.shown).toContain(
			"5 回、同じ失敗で追い直せなかった",
		);
		await conversation.stop();
	});

	it("follows on without Retry after a blip of a few failures", async () => {
		const machine = new FakeMachine();
		const conversation = conversationOn(machine);
		conversation.start();
		await settle();
		timesOut(machine, "journalEnd", 10);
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
		timesOut(machine, "journalEnd", Number.POSITIVE_INFINITY, () =>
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
			expect(failure?.reason?.message).toContain(
				"tailscale: failed to fetch next SSH action",
			);
			expect(failure?.reason?.shown).not.toContain("failed to fetch");
			expect(failure?.reason?.shown).toContain(
				"エージェントのマシンにサインインできていないため、CLI に届きません。サインインし直してください。マシンに再びサインインすれば、DevHub は止まったところから続けます。",
			);
			expect(failure?.reason?.message).toContain(
				"マシンに再びサインインすれば",
			);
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
		timesOut(machine, "journalEnd", Number.POSITIVE_INFINITY, () =>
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
		const gaveUp =
			"0 秒のあいだに 60 回、同じ失敗で追い直せなかったため、DevHub はこの会話を追うのをやめました";
		const { message, shown } =
			conversation.facts().observation.failure!.reason!;
		expect(message).toContain(
			`${gaveUp}: エージェントホスト (the fake の /state/a) でジャーナルの末尾の読み取りができませんでした: build-box に到達できません`,
		);
		expect(message).toContain(
			"ssh: connect to host build-box port 22: Connection refused",
		);
		expect(shown).toBe(`${gaveUp}。${NOT_READ}`);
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
			reason: ownFailure("a bug of DevHub's own"),
		});
		await conversation.stop();
	});

	it("says in the log that the machine did not take the idle record, and goes on following", async () => {
		const host = new FakeHost();
		answeringCli(host);
		const machine = new FakeMachine();
		const link = new HostLink(machine, STATE);
		timesOut(machine, "markIdle");
		host.markIdle = (offset, ago) => link.markIdle(offset, ago);
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
		});
		conversation.start();
		await settle();
		expect(machine.asked).toContain("markIdle");
		expect(conversation.reading().crashed).toBeUndefined();
		expect(conversation.reading().lost).toBeUndefined();
		expect(console_.warned.join("\n")).toContain(
			`idle time will count from its journal's last change after a restart of DevHub: エージェントホスト (the fake の ${STATE}) でエージェントが待機に入った時刻の記録ができませんでした: ${TIMED_OUT}`,
		);
		await conversation.stop();
	});
});
