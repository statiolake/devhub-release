/**
 * An Agent whose program ended (the machine restarted, its tmux server was
 * killed, its CLI exited or crashed) is asleep, and woken as any sleeping
 * Agent is ("Asleep" in `conversation.ts`, `hostOver.ts`).
 *
 * The host is the fake one (`fakeHost.testKit.ts`): its journal outlives it,
 * and a start of the CLI puts another in its place. A test ends it (`end`),
 * and makes a second conversation on it for a DevHub that starts again.
 */

import { conversationWith } from "./ports.testKit.js";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	EMPTY_TRANSCRIPT,
	newPendingId,
	workState,
	type Transcript,
	type PendingMessage,
} from "../../../model/conversation.js";
import { applyEvent } from "../../../model/transcriptFold.js";
import { NOTICE_WORDS } from "../../../model/noticeWords.js";
import { AcpAdapter } from "./acp/adapter.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import {
	claudeAnswer,
	claudeEcho,
	claudeInit,
	claudeResult,
	type WrittenToClaude,
} from "./claudeCli.testKit.js";
import type { AgentConversation } from "./conversation.js";
import { ENDED_WRITE } from "./heldMessages.js";
import { HostLinkFailure } from "./hostFailure.js";
import { FakeHost } from "./fakeHost.testKit.js";
import { overMark, overOf, type HostEnding } from "./hostOver.js";
import { SLEEP_LINE } from "./hostScript.js";
import { PROGRAM_GONE } from "./limitResume.js";
import { HandClock, RESUME_ON } from "./limitResume.testKit.js";
import type { GoalJudge } from "./goalKeeper.js";
import { RESTART_MARK } from "./journalMarks.js";
import { type AdapterStep, type ProtocolAdapter } from "./protocolAdapter.js";
import { SLEEP_OFF } from "./sleepPlan.js";

const VANISHED: HostEnding = { kind: "vanished", stderrTail: "" };
const exited = (code: number, stderrTail = ""): HostEnding => ({
	kind: "exited",
	code,
	stderrTail,
});

async function settle(): Promise<void> {
	for (let turn = 0; turn < 50; turn += 1)
		await new Promise((resolve) => setImmediate(resolve));
}

/** A Claude host whose program can end, and be started again. */
class Host extends FakeHost {
	/** The messages the CLI was written, in order. */
	readonly messages: string[] = [];
	/** The session each start of the CLI again was on. */
	get starts(): readonly (readonly string[])[] {
		return this.restarts.map((each) => each.args);
	}
	/** The CLI takes a message and does not end its turn. */
	hold = false;
	/** The CLI says nothing of a message it was written. */
	mute = false;
	/** Each CLI started from now ends so before it is ready. */
	startsEnd: HostEnding | undefined;
	/** It ends so just as it is written to, once. */
	endsAtWrite: HostEnding | undefined;

	override async write(
		line: string,
		afterOffset: number,
		at: number,
	): Promise<void> {
		if (this.endsAtWrite !== undefined) {
			this.end(this.endsAtWrite);
			this.endsAtWrite = undefined;
		}
		await super.write(line, afterOffset, at);
	}

	override onWrite = (line: string): void => {
		const message = JSON.parse(line) as WrittenToClaude;
		if (message.type === "control_request") this.print(claudeAnswer(message));
		if (message.type !== "user") return;
		const text = message.message!.content;
		this.messages.push(text);
		if (this.mute) return;
		this.print(claudeInit());
		this.print(claudeEcho(text, message.uuid, true));
		if (!this.hold) this.print(claudeResult());
	};

	override onRestart = (): void => {
		if (this.startsEnd !== undefined) this.end(this.startsEnd);
	};
}

const open: AgentConversation[] = [];
afterEach(async () => {
	for (const each of open.splice(0)) await each.stop();
});

/** One DevHub's conversation on `host`, holding what `held` keeps. */
async function following(
	host: Host,
	held: { now: readonly PendingMessage[] } = { now: [] },
	more: {
		clock?: HandClock;
	} = {},
): Promise<AgentConversation> {
	const conversation = conversationWith({
		host,
		adapter: new ClaudeAdapter("boot"),
		clock: more.clock ?? new HandClock(Date.now()),
		settings: () => ({
			limitResume: RESUME_ON,
			sleep: SLEEP_OFF,
			loop: { maxRuns: 100, maxDays: 7 },
		}),
		held: {
			kept: held.now,
			keep: async (next) => {
				held.now = next;
			},
		},
	});
	open.push(conversation);
	conversation.start();
	await settle();
	return conversation;
}

const say = (conversation: AgentConversation, text: string) =>
	conversation.send({ id: newPendingId(), text, images: [] });

const notices = (transcript: Transcript) =>
	transcript.entries.flatMap((each) =>
		each.kind === "notice" ? [each.text] : [],
	);
const words = (transcript: Transcript) =>
	transcript.entries.flatMap((each) =>
		each.kind === "user" ? [each.text] : [],
	);
const CUT = NOTICE_WORDS.turnCut("Claude").text;

/** Idle after one turn, on session `s-1`. */
async function idle() {
	const host = new Host();
	const held = { now: [] as readonly PendingMessage[] };
	const conversation = await following(host, held);
	await say(conversation, "first");
	await settle();
	expect(conversation.facts().observation.status).toBe("idle");
	return { host, held, conversation };
}

describe("an idle Agent whose program ended", () => {
	it("is asleep, with nothing said of it, and the next message resumes its session once", async () => {
		const { host, conversation } = await idle();
		const before = notices(conversation.reading().transcript);
		host.end(VANISHED);
		await settle();
		expect(conversation.reading()).toMatchObject({
			asleep: true,
			lost: undefined,
			crashed: undefined,
		});
		expect(conversation.facts().observation).toMatchObject({
			status: "idle",
			asleep: true,
			lastTurn: { outcome: "completed" },
		});
		expect(notices(conversation.reading().transcript)).toEqual(before);
		expect(host.starts).toEqual([]);

		await say(conversation, "second");
		await say(conversation, "third");
		await settle();
		expect(host.starts).toEqual([["--resume", "s-1"]]);
		expect(host.messages).toEqual(["first", "second", "third"]);
		expect(conversation.reading().asleep).toBeUndefined();
	});

	it("is not started by a DevHub that starts again, and is woken there", async () => {
		const { host, conversation } = await idle();
		await conversation.stop();
		host.end(VANISHED);
		const again = await following(host);
		await settle();
		expect(again.reading().asleep).toBe(true);
		expect(words(again.reading().transcript)).toEqual(["first"]);
		expect(host.starts).toEqual([]);
		await again.submit("second", []);
		await settle();
		expect(host.starts).toEqual([["--resume", "s-1"]]);
		expect(host.messages).toEqual(["first", "second"]);
	});

	it("is asleep the same when it slept before the machine went down", async () => {
		const { host, conversation } = await idle();
		await host.sleep([`${SLEEP_LINE}}`]);
		await settle();
		await conversation.stop();
		host.end(VANISHED);
		const again = await following(host);
		expect(again.reading().asleep).toBe(true);
		expect(host.journal.filter((each) => overOf(each.line))).toEqual([]);
		await say(again, "second");
		await settle();
		expect(host.messages).toEqual(["first", "second"]);
	});

	it("says a crash, and not a stop from outside or an exit of 0", async () => {
		for (const [ending, said] of [
			[exited(0), false],
			[exited(143), false],
			[exited(129), false],
			[exited(1, "boom"), true],
			[exited(137), true],
		] as const) {
			const { host, conversation } = await idle();
			host.end(ending);
			await settle();
			expect(
				notices(conversation.reading().transcript).includes(
					NOTICE_WORDS.programCrashed("Claude").text,
				),
			).toBe(said);
			expect(conversation.reading().asleep).toBe(true);
			expect(conversation.facts().observation.failure).toBeUndefined();
		}
	});

	it("is greeted as a new session when it never took a turn", async () => {
		const host = new Host();
		host.end(VANISHED);
		const conversation = await following(host);
		expect(host.inLog).toEqual([]);
		expect(conversation.reading().asleep).toBe(true);
		await say(conversation, "first");
		await settle();
		expect(host.starts).toEqual([[]]);
		expect(host.messages).toEqual(["first"]);
	});
});

describe("an Agent whose program ended in the middle of a turn", () => {
	it("says the turn was cut, does not go on with it, and sends nothing twice", async () => {
		const { host, held, conversation } = await idle();
		host.hold = true;
		await say(conversation, "long work");
		await settle();
		await say(conversation, "and then this");
		await settle();
		expect(conversation.facts().observation.status).toBe("working");
		await conversation.stop();
		host.end(VANISHED);
		host.hold = false;

		// Twice: a DevHub that starts again after that reads the same.
		for (let start = 0; start < 2; start += 1) {
			const again = await following(host, held);
			await settle();
			const { transcript } = again.reading();
			// At its prompt, waiting on the person for what it holds.
			expect(again.facts().observation).toMatchObject({
				status: "waiting",
				asleep: true,
				lastTurn: { outcome: "interrupted", stopped: { kind: "cut" } },
			});
			expect(notices(transcript).filter((each) => each === CUT)).toHaveLength(
				1,
			);
			expect(transcript.pending).toMatchObject([
				{ text: "and then this", state: { kind: "waiting" } },
			]);
			expect(transcript.unasked).toBe(true);
			expect(again.facts().unasked).toBe(true);
			expect(host.starts).toEqual([]);
			await again.stop();
		}
		const again = await following(host, held);
		await say(again, "go on");
		await settle();
		expect(host.starts).toEqual([["--resume", "s-1"]]);
		expect(host.messages).toEqual([
			"first",
			"long work",
			"and then this",
			"go on",
		]);
		expect(again.reading().transcript.pending).toEqual([]);
		expect(again.facts().unasked).toBe(false);
	});

	it("holds a message again that the CLI never said it took, for the person to decide", async () => {
		const { host, held, conversation } = await idle();
		host.mute = true;
		await say(conversation, "did it arrive?");
		await settle();
		await conversation.stop();
		host.end(VANISHED);
		for (let start = 0; start < 2; start += 1) {
			const again = await following(host, held);
			expect(again.reading().transcript.pending).toMatchObject([
				{
					text: "did it arrive?",
					state: { kind: "stands", failure: ENDED_WRITE },
				},
			]);
			await again.stop();
		}
		expect(host.starts).toEqual([]);
	});

	it("closes a permission it waited on", async () => {
		const { host, conversation } = await idle();
		host.hold = true;
		await say(conversation, "run it");
		await settle();
		host.print({
			type: "control_request",
			request_id: "ask-1",
			request: {
				subtype: "can_use_tool",
				tool_name: "Bash",
				input: { command: "pwd" },
				tool_use_id: "toolu_1",
			},
		});
		await settle();
		expect(conversation.facts().observation.status).toBe("waiting");
		host.end(exited(143));
		await settle();
		expect(conversation.reading().transcript.requests).toEqual([]);
		expect(conversation.facts().observation.status).toBe("idle");
		expect(notices(conversation.reading().transcript)).toContain(CUT);
	});
});

describe("an Agent whose program does not start", () => {
	it("says why at once when it ends as DevHub greets it, and never that the link was lost", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const host = new Host();
		host.endsAtWrite = exited(3, "cannot read its settings");
		const conversation = await following(host);
		await settle();
		expect(conversation.facts().observation).toMatchObject({
			status: "error",
			failure: { code: "conversation_refused" },
		});
		expect(
			warn.mock.calls.filter(([said]) =>
				String(said).includes("host cannot be read"),
			),
		).toEqual([]);
		warn.mockRestore();
	});

	it("says why and stays, is not started again by itself, and is by a restart", async () => {
		const { host, held, conversation } = await idle();
		host.end(VANISHED);
		await settle();
		host.startsEnd = exited(1, "No conversation found with session ID: s-1");
		await say(conversation, "second");
		await settle();
		expect(host.starts).toHaveLength(1);
		expect(conversation.facts().observation).toMatchObject({
			status: "error",
			failure: { code: "conversation_refused" },
			standing: { stop: { kind: "failed" } },
		});
		expect(conversation.facts().observation.failure?.reason?.shown).toContain(
			"No conversation found with session ID: s-1",
		);
		expect(held.now).toMatchObject([{ text: "second" }]);
		await expect(say(conversation, "third")).rejects.toThrow(
			/入力を受け付けません/u,
		);
		await expect(conversation.restart()).rejects.toMatchObject({
			message: expect.stringMatching(/起動の途中で終了/u) as unknown,
			// The conversation shows it: whoever asked says it no second time.
			wire: { reported: true },
		});
		expect(host.starts).toHaveLength(2);
		const saidRestarted = () =>
			conversation
				.reading()
				.transcript.entries.filter(
					(one) =>
						one.kind === "notice" && one.text === NOTICE_WORDS.restarted().text,
				).length;
		expect(saidRestarted()).toBe(0);

		host.startsEnd = undefined;
		await conversation.restart();
		await settle();
		expect(host.starts).toHaveLength(3);
		expect(saidRestarted()).toBe(1);
		expect(host.messages).toEqual(["first", "second"]);
		expect(conversation.facts().observation.failure).toBeUndefined();
	});

	it("reads the same to a DevHub that starts again", async () => {
		const { host, held, conversation } = await idle();
		host.startsEnd = exited(1, "boom");
		await expect(conversation.restart()).rejects.toThrow(/boom/u);
		await conversation.stop();
		const again = await following(host, held);
		await settle();
		expect(again.facts().observation.failure?.code).toBe(
			"conversation_refused",
		);
		expect(again.reading().asleep).toBeUndefined();
		expect(host.starts).toHaveLength(1);
	});
});

describe("an Agent stopped at a usage limit as its program ended", () => {
	const clock = () => new HandClock(Date.now());

	/** Stopped at a limit that resets in ten minutes. */
	async function limited() {
		const time = clock();
		const host = new Host();
		const held = { now: [] as readonly PendingMessage[] };
		const conversation = await following(host, held, { clock: time });
		await say(conversation, "first");
		await settle();
		host.hold = true;
		await say(conversation, "work");
		await settle();
		host.print({
			type: "rate_limit_event",
			rate_limit_info: {
				status: "rejected",
				rateLimitType: "five_hour",
				resetsAt: Math.floor(Date.now() / 1000) + 600,
			},
			session_id: "s-1",
			uuid: "limit-1",
		});
		host.print({
			type: "result",
			num_turns: 1,
			subtype: "success",
			is_error: true,
			duration_ms: 100,
			result: "You've hit your limit",
			session_id: "s-1",
		});
		await settle();
		host.hold = false;
		expect(conversation.reading().transcript.limitResume?.kind).toBe(
			"scheduled",
		);
		return { host, held, conversation, time };
	}

	const endings = [
		["killed", VANISHED],
		["exited with 0", exited(0)],
		["crashed", exited(1, "boom")],
	] as const;
	const stands = (conversation: AgentConversation) => {
		expect(conversation.reading().transcript.unasked).toBe(true);
		// Said once: a crash is a word of its own in the conversation, which
		// says how to go on too.
		const { limitResume } = conversation.reading().transcript;
		const crashed = notices(conversation.reading().transcript).includes(
			NOTICE_WORDS.programCrashed("Claude").text,
		);
		expect(limitResume).toEqual(
			crashed ? undefined : { kind: "unscheduled", reason: PROGRAM_GONE },
		);
		expect(conversation.facts().limitResumeAt).toBeUndefined();
	};

	it.each(endings)(
		"is not gone on with by itself: %s while DevHub was there",
		async (_how, ending) => {
			const { host, conversation, time } = await limited();
			host.end(ending);
			await settle();
			stands(conversation);
			time.advance(700_000);
			await settle();
			expect(host.starts).toEqual([]);
			expect(host.messages).toEqual(["first", "work"]);

			await say(conversation, "go on");
			await settle();
			expect(host.starts).toEqual([["--resume", "s-1"]]);
			expect(host.messages).toEqual(["first", "work", "go on"]);
			time.advance(700_000);
			await settle();
			expect(host.messages).toEqual(["first", "work", "go on"]);
		},
	);

	it.each(endings)(
		"is not gone on with by itself: %s while DevHub was away",
		async (_how, ending) => {
			const { host, held, conversation } = await limited();
			await conversation.stop();
			host.end(ending);
			const time = clock();
			const again = await following(host, held, { clock: time });
			await settle();
			stands(again);
			time.advance(700_000);
			await settle();
			expect(host.starts).toEqual([]);
			expect(host.messages).toEqual(["first", "work"]);
		},
	);
});

/** The program ends after each line of a recorded conversation: whatever was going on, it is over. */
describe("work in the background as the program ended", () => {
	const calls = [
		{
			id: "toolu_command",
			name: "Bash",
			input: { command: "npm run build", run_in_background: true },
			task: { task_id: "b1", task_type: "local_bash" },
			result: { stdout: "", stderr: "", backgroundTaskId: "b1" },
		},
		{
			id: "toolu_agent",
			name: "Agent",
			input: {
				description: "Read the parser",
				prompt: "Read it",
				run_in_background: true,
			},
			task: { task_id: "a1", task_type: "local_agent" },
			result: { isAsync: true, status: "async_launched", agentId: "a1" },
		},
		{
			id: "toolu_cloud",
			name: "Agent",
			input: {
				description: "Read the docs",
				prompt: "Read them",
				isolation: "remote",
			},
			task: { task_id: "r1", task_type: "remote_agent" },
			result: {
				status: "remote_launched",
				taskId: "r1",
				sessionUrl: "https://example.com/session",
				description: "Read the docs",
				prompt: "Read them",
				outputFile: "/tmp/tasks/r1.output",
			},
		},
		{
			id: "toolu_workflow",
			name: "Workflow",
			input: { script: "export const meta = { name: 'greet' }" },
			task: {
				task_id: "w1",
				task_type: "local_workflow",
				workflow_name: "greet",
			},
			result: { status: "async_launched", taskId: "w1" },
		},
	];
	const journal: readonly unknown[] = [
		{
			type: "assistant",
			message: {
				id: "m1",
				role: "assistant",
				content: calls.map(({ id, name, input }) => ({
					type: "tool_use",
					id,
					name,
					input,
				})),
			},
		},
		...calls.map(({ id, task }) => ({
			type: "system",
			subtype: "task_started",
			tool_use_id: id,
			description: id,
			is_backgrounded: true,
			...task,
		})),
		{
			type: "system",
			subtype: "background_tasks_changed",
			tasks: calls.map(({ id, task }) => ({
				task_id: task.task_id,
				task_type: task.task_type,
				description: id,
			})),
		},
		...calls.map(({ id, result }) => ({
			type: "user",
			message: {
				role: "user",
				content: [
					{ type: "tool_result", tool_use_id: id, content: "Started." },
				],
			},
			tool_use_result: result,
		})),
		{
			type: "system",
			subtype: "task_progress",
			task_id: "w1",
			tool_use_id: "toolu_workflow",
			description: "greet",
			workflow_progress: [
				{ type: "workflow_agent", index: 1, label: "one", state: "done" },
				{
					type: "workflow_agent",
					index: 2,
					label: "two",
					state: "progress",
					startedAt: 1,
				},
				{ type: "workflow_agent", index: 3, label: "three", state: "start" },
			],
		},
		{
			type: "result",
			subtype: "success",
			is_error: false,
			num_turns: 1,
			duration_ms: 1,
			result: "Waiting for them.",
		},
	];

	it("is not known to have ended well or badly, whatever kind it is, and is not waited for", () => {
		const adapter = new ClaudeAdapter("boot");
		let transcript = EMPTY_TRANSCRIPT;
		const received = (line: string) => {
			for (const event of adapter.received(line).events)
				transcript = applyEvent(transcript, event);
		};
		const work = () =>
			transcript.entries.flatMap((each) =>
				each.kind === "tool" ? [[each.tool, workState(each)]] : [],
			);
		const workflow = () =>
			transcript.entries.flatMap((each) =>
				each.kind === "tool" && each.workflow !== undefined
					? [each.workflow.state, ...each.workflow.agents.map((a) => a.state)]
					: [],
			);
		for (const line of journal)
			received(
				JSON.stringify({
					parent_tool_use_id: null,
					session_id: "s-1",
					uuid: newPendingId(),
					...(line as object),
				}),
			);
		expect(work()).toEqual([
			["Bash", "running"],
			["Agent", "running"],
			["Agent", "running"],
			["Workflow", "running"],
		]);
		expect(workflow()).toEqual(["running", "done", "running", "queued"]);
		expect(transcript.backgroundTasks.map((task) => task.kind)).toEqual([
			"shell",
			"subagent",
			"cloud",
			"workflow",
		]);
		expect(transcript.entries.filter((each) => each.kind === "notice")).toEqual(
			[],
		);

		received(overMark(VANISHED));
		expect(work()).toEqual([
			["Bash", "unknown"],
			["Agent", "unknown"],
			["Agent", "unknown"],
			["Workflow", "unknown"],
		]);
		expect(workflow()).toEqual(["unknown", "done", "unknown", "unknown"]);
		expect(transcript.backgroundTasks).toEqual([]);
	});
});

describe("a program that ends anywhere in a conversation", () => {
	const marked = (path: string) =>
		readFileSync(new URL(path, import.meta.url), "utf8")
			.split("\n")
			.filter((line) => line.startsWith("> ") || line.startsWith("< "))
			.map((line) => ({ sent: line.startsWith(">"), line: line.slice(2) }));
	const crossed = (path: string) =>
		readFileSync(new URL(path, import.meta.url), "utf8")
			.split("\n")
			.filter((line) => line.trim() !== "")
			.map((line) => JSON.parse(line) as { dir: "in" | "out"; line: string })
			.map(({ dir, line }) => ({ sent: dir === "in", line }));
	const place = { clientVersion: "0.1.0", cwd: "/home/user/project" };
	const cases: readonly (readonly [
		string,
		readonly { readonly sent: boolean; readonly line: string }[],
		() => ProtocolAdapter,
	])[] = [
		[
			"claude",
			marked("./fixtures/claude-permission-turn.ndjson"),
			() => new ClaudeAdapter("boot"),
		],
		[
			"claude subagents",
			marked("./fixtures/claude-subagent-turn.ndjson"),
			() => new ClaudeAdapter("boot"),
		],
		[
			"opencode",
			crossed("./opencode/fixtures/allow.capture.ndjson"),
			() =>
				new AcpAdapter({
					...place,
					resumeSessionId: undefined,
					kind: "opencode",
					startModes: {},
				}),
		],
	];
	it.each(cases)("%s", (_, lines, adapter) => {
		expect(lines.length).toBeGreaterThan(5);
		for (let at = 0; at <= lines.length; at += 1) {
			const target = adapter();
			let transcript = EMPTY_TRANSCRIPT;
			const fold = (step: {
				readonly events: readonly never[] | readonly unknown[];
			}) => {
				for (const event of step.events)
					transcript = applyEvent(transcript, event as never);
			};
			for (const { sent, line } of lines.slice(0, at))
				fold(sent ? target.sent(line) : target.received(line));
			const ended = target.received(overMark(VANISHED));
			fold(ended);
			expect(ended.replies).toEqual([]);
			expect(transcript.state).toEqual({ phase: "ready", turn: "none" });
			expect(transcript.requests).toEqual([]);
			expect(transcript.sending).toEqual([]);
			expect(transcript.backgroundTasks).toEqual([]);
			expect(transcript.turnOpen).toBe(false);
			expect(
				transcript.entries.filter(
					(each) =>
						each.kind === "tool" &&
						(each.status === "running" ||
							["running", "idle"].includes(workState(each))),
				),
			).toEqual([]);
			// And the next one is greeted, on the same conversation.
			const started = target.received(RESTART_MARK);
			fold(started);
			expect(started.replies.length).toBeGreaterThan(0);
			expect(transcript.state).toEqual({ phase: "ready", turn: "rewinding" });
		}
	});
});

describe("a goal DevHub keeps", () => {
	/** A CLI with no goal of its own, for which DevHub keeps one. */
	class NoGoals extends ClaudeAdapter {
		override sent(line: string, at?: number): AdapterStep {
			return this.#kept(super.sent(line, at));
		}
		override received(line: string, at?: number): AdapterStep {
			return this.#kept(super.received(line, at));
		}
		#kept(step: AdapterStep): AdapterStep {
			const events = step.events.map((event) => {
				if (event.type !== "session") return event;
				const said = {
					...event,
					session: {
						...event.session,
						goals: { by: "devhub" as const, pause: true, budget: true },
					},
				};
				this.fold.apply(said);
				return said;
			});
			return { ...step, events };
		}
	}

	/** Idle after a turn, on `host`; each check is answered with `verdicts`' next, or stays out. */
	async function aiming(host: Host, verdicts: string[], first = true) {
		const asked: string[] = [];
		const judge: GoalJudge = {
			ready: () => Promise.resolve(),
			ask: (prompt) => {
				asked.push(prompt);
				const verdict = verdicts.shift();
				return verdict === undefined
					? new Promise(() => undefined)
					: Promise.resolve(verdict);
			},
		};
		const conversation = conversationWith({
			host,
			adapter: new NoGoals("boot"),
			clock: new HandClock(Date.now()),
			settings: () => ({ limitResume: RESUME_ON }),
			judge,
		});
		open.push(conversation);
		conversation.start();
		await settle();
		if (first) {
			await say(conversation, "first");
			await settle();
		}
		const goal = () => conversation.reading().transcript.goal;
		const ask = async (action: "pause" | "resume" | "clear" | "set") => {
			await conversation.command({
				kind: "goal",
				request:
					action === "set"
						? { action, objective: "ship", tokenBudget: undefined }
						: { action },
			});
			await settle();
		};
		return { conversation, asked, goal, ask };
	}

	it("sends the Agent on until a check finds it met, in lines the CLI is not handed", async () => {
		const host = new Host();
		const { goal, ask, asked } = await aiming(host, ["NOT_YET: a", "MET: b"]);
		await ask("set");
		expect(goal()).toMatchObject({ status: "complete", checks: 1 });
		expect(asked).toHaveLength(2);
		expect(host.messages).toHaveLength(3);
		expect(host.messages[1]).toContain("目標: ship");
		expect(host.messages[2]).toContain("a。続けてください。");
		expect(host.inLog.some(({ line }) => line.includes("devhub_goal"))).toBe(
			true,
		);
	});

	it("wakes a sleeping Agent for its message, not for a pause or a clear", async () => {
		const host = new Host();
		const { goal, ask } = await aiming(host, []);
		host.end(VANISHED);
		await settle();
		await ask("set");
		expect(host.starts).toEqual([["--resume", "s-1"]]);
		expect(host.messages).toHaveLength(2);
		expect(goal()?.status).toBe("checking");
		host.end(VANISHED);
		await settle();
		expect(goal()?.status).toBe("paused");
		expect(goal()?.lastReason).toContain("プログラムが止まった");
		await ask("clear");
		expect(goal()).toBeUndefined();
		expect(host.starts).toHaveLength(1);
	});

	it("is read back by a DevHub that starts again, which asks for the check that was out", async () => {
		const host = new Host();
		const before = await aiming(host, []);
		await before.ask("set");
		expect(before.goal()?.status).toBe("checking");
		await before.conversation.stop();
		const again = await aiming(host, ["MET: b"], false);
		expect(again.asked).toHaveLength(1);
		expect(again.goal()?.status).toBe("complete");
		expect(host.messages).toHaveLength(2);
	});

	it("says why, and stops, where the CLI does not start for its message", async () => {
		const host = new Host();
		const { goal, ask } = await aiming(host, []);
		host.end(VANISHED);
		await settle();
		host.startsEnd = exited(1);
		await ask("set");
		expect(goal()?.status).toBe("paused");
		expect(goal()?.lastReason).not.toBe("");
		expect(host.starts).toHaveLength(1);
	});
});

describe("an Agent's loop", () => {
	const MINUTE = 60_000;
	const START = Date.parse("2026-01-05T09:00:00Z");

	/** Idle on `s-1`, its loop of every ten minutes sent once. */
	async function looping() {
		const host = new Host();
		const clock = new HandClock(START);
		const conversation = await following(host, undefined, { clock });
		await say(conversation, "first");
		await settle();
		await conversation.loop(
			{
				action: "set",
				instruction: "look",
				every: 10 * MINUTE,
				times: undefined,
			},
			{ kind: "person" },
		);
		await settle();
		expect(host.messages).toHaveLength(2);
		return { host, clock, conversation };
	}

	const loopOf = (conversation: AgentConversation) =>
		conversation.reading().transcript.loop;

	it("starts a sleeping CLI again on its session, once, and is drawn as DevHub's words", async () => {
		const { host, clock, conversation } = await looping();
		await host.sleep([`${SLEEP_LINE}}`]);
		await settle();
		expect(conversation.reading().asleep).toBe(true);
		clock.advance(10 * MINUTE);
		await settle();
		expect(host.starts).toEqual([["--resume", "s-1"]]);
		expect(host.messages).toHaveLength(3);
		expect(host.messages[2]).toMatch(/^look\n/u);
		expect(
			conversation
				.reading()
				.transcript.entries.flatMap((each) =>
					each.kind === "user" ? [each.origin] : [],
				),
		).toEqual(["person", "loop", "loop"]);
	});

	it("stands changed though its record could not be kept, which is said once", async () => {
		const { host, conversation } = await looping();
		vi.spyOn(host, "keep").mockRejectedValue(
			new HostLinkFailure("host_gone", "the disk is full", undefined),
		);
		const said = vi.spyOn(console, "error").mockReturnValue();
		host.end(VANISHED);
		await settle();
		expect(loopOf(conversation)?.paused).toBe("program");
		const kept = said.mock.calls.filter(([words]) =>
			String(words).includes("devhub_loop record was not kept"),
		);
		expect(kept).toEqual([
			[expect.any(String), expect.stringContaining("the disk is full")],
		]);
		said.mockRestore();
	});

	it("waits for the turn under way, and is sent once after it", async () => {
		const { host, clock, conversation } = await looping();
		host.hold = true;
		await say(conversation, "long");
		await settle();
		clock.advance(35 * MINUTE);
		await settle();
		expect(host.messages).toHaveLength(3);
		expect(loopOf(conversation)?.due).toBe(true);
		host.hold = false;
		host.print({
			type: "result",
			num_turns: 1,
			subtype: "success",
			is_error: false,
			duration_ms: 100,
			result: "done",
			session_id: "s-1",
		});
		await settle();
		expect(host.messages).toHaveLength(4);
		expect(loopOf(conversation)).toMatchObject({
			due: false,
			next: START + 40 * MINUTE,
		});
	});

	it("goes on after a restart of DevHub at its next time, sending nothing as it starts", async () => {
		const { host, conversation } = await looping();
		await conversation.stop();
		const clock = new HandClock(START + 35 * MINUTE);
		const again = await following(host, undefined, { clock });
		await settle();
		expect(host.messages).toHaveLength(2);
		expect(loopOf(again)?.paused).toBeUndefined();
		expect(loopOf(again)?.next).toBe(START + 40 * MINUTE);
		clock.advance(5 * MINUTE);
		await settle();
		expect(host.messages).toHaveLength(3);
	});

	it("stands paused when the program is gone, starting none until it is resumed", async () => {
		const { host, clock, conversation } = await looping();
		host.end(VANISHED);
		await settle();
		expect(loopOf(conversation)?.paused).toBe("program");
		clock.advance(60 * MINUTE);
		await settle();
		expect(host.starts).toEqual([]);
		await conversation.loop({ action: "resume" }, { kind: "person" });
		await settle();
		expect(host.starts).toEqual([["--resume", "s-1"]]);
		expect(host.messages).toHaveLength(3);
	});

	it("is found paused by a DevHub that starts after the machine did, asleep before it or not", async () => {
		for (const slept of [true, false]) {
			const { host, clock, conversation } = await looping();
			if (slept) await host.sleep([`${SLEEP_LINE}}`]);
			await settle();
			await conversation.stop();
			host.end(VANISHED);
			clock.advance(20 * MINUTE);
			const again = await following(host, undefined, { clock });
			await settle();
			expect(loopOf(again)?.paused, String(slept)).toBe("program");
			expect(host.starts).toEqual([]);
		}
	});

	it("stays resumed over a restart of DevHub before its time", async () => {
		const { host, clock, conversation } = await looping();
		host.end(VANISHED);
		await settle();
		await conversation.loop({ action: "resume" }, { kind: "person" });
		await settle();
		await conversation.stop();
		const again = await following(host, undefined, { clock });
		await settle();
		expect(loopOf(again)?.paused).toBeUndefined();
	});
});
