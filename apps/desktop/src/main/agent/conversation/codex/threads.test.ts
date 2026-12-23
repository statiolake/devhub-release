/** A Codex conversation that goes on with another thread, or with its own on a new app-server. */

import { sessionId } from "../../../../model/ids.js";
import { OpenRequests } from "../openRequests.js";
import { heldOpen } from "../openRequests.testKit.js";
import { describe, expect, it } from "vitest";
import {
	CWD,
	fixture,
	Harness,
	MAIN,
	OPTIONS,
	outline,
	ready,
} from "./adapter.testKit.js";
import { CodexAdapter, openElsewhere } from "./adapter.js";
import { RESTART_MARK, resumeMark } from "../journalMarks.js";
import { overMark } from "../hostOver.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import { applyEvent } from "../../../../model/transcriptFold.js";
import {
	conversationStatus,
	lastEnd,
	rewindTargets,
} from "../../../../model/conversationReadings.js";
import { EMPTY_TRANSCRIPT, entryId } from "../../../../model/conversation.js";

describe("a fork of another thread", () => {
	const PARENT = "parent-thread-0000";

	it("forks the thread it is given (thread/fork), draws the parent's past as its own, and a restart resumes the fork, not the parent", () => {
		const harness = new Harness({
			...OPTIONS,
			resumeThreadId: undefined,
			forkThreadId: PARENT,
		});
		harness.start();
		const handshake = fixture("handshake.handwritten.ndjson");
		harness.receive(handshake[0]!);
		harness.receive(handshake[1]!);
		expect(harness.lastWrite()).toEqual({
			id: 2,
			method: "thread/fork",
			params: { threadId: PARENT, cwd: CWD },
		});
		// app-server answers with a new thread (the fixture's MAIN) that
		// carries the parent's turns.
		const opened = JSON.parse(handshake[2]!) as {
			result: { thread: { id: string; turns: unknown[] } };
		};
		expect(opened.result.thread.id).toBe(MAIN);
		opened.result.thread.turns = [
			{
				id: "parent-turn",
				items: [
					{
						type: "userMessage",
						id: "parent-user",
						clientId: null,
						content: [
							{ type: "text", text: "from the parent", text_elements: [] },
						],
					},
				],
				itemsView: "full",
				status: "completed",
				error: null,
				startedAt: null,
				completedAt: null,
				durationMs: 5,
			},
		];
		harness.receive(opened);
		expect(outline(harness.transcript)).toEqual([
			"user(person): from the parent",
			"turn-end completed 5ms",
		]);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });

		// The fork is this conversation's thread now: a new server resumes it.
		expect(harness.adapter.restart().kind).toBe("restart");
		const before = harness.written.length;
		harness.receive(RESTART_MARK);
		const [initialize] = harness.writesSince(before) as { id: number }[];
		const parsed = handshake.map((line) => JSON.parse(line) as { id?: number });
		harness.receive({ ...parsed[0], id: initialize!.id });
		const [, account] = harness.writesSince(before + 1) as { id: number }[];
		harness.receive({ ...parsed[1], id: account!.id });
		expect(harness.lastWrite()).toMatchObject({
			method: "thread/resume",
			params: { threadId: MAIN, cwd: CWD },
		});
	});

	it("resumes rather than forks when it is given a thread to resume", () => {
		const harness = new Harness({
			...OPTIONS,
			resumeThreadId: MAIN,
			forkThreadId: PARENT,
		});
		harness.start();
		const handshake = fixture("handshake.handwritten.ndjson");
		harness.receive(handshake[0]!);
		harness.receive(handshake[1]!);
		expect(harness.lastWrite()).toMatchObject({
			method: "thread/resume",
			params: { threadId: MAIN },
		});
	});

	it("is broken, saying why, when app-server refuses the fork", () => {
		const harness = new Harness({
			...OPTIONS,
			resumeThreadId: undefined,
			forkThreadId: PARENT,
		});
		harness.start();
		const handshake = fixture("handshake.handwritten.ndjson");
		harness.receive(handshake[0]!);
		harness.receive(handshake[1]!);
		harness.receive({
			id: 2,
			error: { code: -32600, message: "no rollout found for thread id" },
		});
		expect(harness.transcript.state).toEqual({
			phase: "broken",
			failure: {
				code: "refused",
				detail: "thread/fork failed: no rollout found for thread id (-32600)",
			},
		});
	});
});

describe("taking back the last turn", () => {
	/** A thread past one whole turn, "go", with both approvals accepted. */
	function oneTurn(): Harness {
		const harness = ready();
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		for (const line of fixture("turn.handwritten.ndjson")) {
			for (const event of harness.receive(line).events) {
				if (event.type === "request-opened") {
					harness.command({
						kind: "answer",
						request: event.request.id,
						answer: { kind: "choice", choiceId: "accept", text: undefined },
					});
				}
			}
		}
		return harness;
	}

	const USER = `${MAIN}/item-user`;
	const REVERTED = {
		id: 6,
		result: {
			thread: { id: MAIN, turns: [] },
			turnsBackwardsCursor: null,
			itemsBackwardsCursor: null,
		},
	};

	it("is offered on a paginated thread, and reverts the thread to before the message's turn", () => {
		const harness = oneTurn();
		expect(harness.transcript.session.canRewind).toBe(true);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });

		harness.rewind(USER);
		expect(harness.lastWrite()).toEqual({
			id: 6,
			method: "thread/revert",
			params: { threadId: MAIN, beforeTurnId: "turn-1" },
		});
		expect(harness.transcript.state).toEqual({
			phase: "ready",
			turn: "rewinding",
		});

		harness.receive({ method: "thread/reverted", params: { threadId: MAIN } });
		harness.receive(REVERTED);
		expect(harness.transcript.entries).toEqual([]);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });

		// And the next message starts a turn on the reverted thread.
		harness.command({
			kind: "send",
			images: [],
			text: "go, differently",
			origin: "person",
		});
		expect(harness.lastWrite()).toMatchObject({
			id: 7,
			method: "turn/start",
			params: { threadId: MAIN, clientUserMessageId: "devhub-person-1" },
		});
	});

	it("says so when app-server refuses, and drops nothing", () => {
		const harness = oneTurn();
		const before = harness.transcript.entries;
		harness.rewind(USER);
		harness.receive({
			id: 6,
			error: {
				code: -32600,
				message: "thread/revert only supports paginated threads",
			},
		});
		expect(harness.transcript.entries.slice(0, before.length)).toEqual(before);
		expect(harness.transcript.entries.at(-1)).toMatchObject({
			kind: "notice",
			level: "error",
			text: NOTICE_WORDS.undoRefused("Codex", "").text,
			detail: expect.stringContaining(
				"thread/revert only supports paginated threads",
			),
		});
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
	});

	it("is not offered on a legacy thread, and refused if asked", () => {
		const harness = new Harness();
		harness.start();
		for (const line of fixture("handshake.handwritten.ndjson"))
			harness.receive(
				line.replaceAll('"historyMode":"paginated"', '"historyMode":"legacy"'),
			);
		expect(harness.transcript.session.canRewind).toBe(false);
		harness.command({ kind: "send", text: "go", images: [], origin: "person" });
		harness.receive(fixture("turn.handwritten.ndjson")[2]!);
		expect(() => harness.adapter.rewind(entryId(USER))).toThrow(
			/cannot take back a turn of this thread/,
		);
	});

	it("refuses a message that is not a rewind target", () => {
		const harness = oneTurn();
		expect(() => harness.adapter.rewind(entryId(`${MAIN}/item-say`))).toThrow(
			/is not a message the conversation can be rewound to now/,
		);
	});

	it("reverts to before an earlier turn, and every turn from it on goes", () => {
		const harness = oneTurn();
		harness.command({
			kind: "send",
			text: "more",
			images: [],
			origin: "person",
		});
		const turn2 = {
			id: "turn-2",
			items: [],
			itemsView: "notLoaded",
			status: "inProgress",
			error: null,
			startedAt: 1790000010,
			completedAt: null,
			durationMs: null,
		};
		harness.receive({ id: 6, result: { turn: turn2 } });
		harness.receive({
			method: "turn/started",
			params: { threadId: MAIN, turn: turn2 },
		});
		harness.receive({
			method: "item/completed",
			params: {
				threadId: MAIN,
				turnId: "turn-2",
				completedAtMs: 0,
				item: {
					type: "userMessage",
					id: "item-more",
					clientId: "devhub-person-1",
					content: [{ type: "text", text: "more", text_elements: [] }],
				},
			},
		});
		harness.receive({
			method: "turn/completed",
			params: {
				threadId: MAIN,
				turn: { ...turn2, status: "completed", completedAt: 1790000011 },
			},
		});
		expect([...rewindTargets(harness.transcript)]).toEqual([
			USER,
			`${MAIN}/item-more`,
		]);
		harness.rewind(USER);
		expect(harness.lastWrite()).toEqual({
			id: 7,
			method: "thread/revert",
			params: { threadId: MAIN, beforeTurnId: "turn-1" },
		});
		harness.receive({ ...REVERTED, id: 7 });
		expect(harness.transcript.entries).toEqual([]);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
	});

	it("shows a message as sending from its write until its item comes back", () => {
		const harness = oneTurn();
		harness.command({
			kind: "send",
			text: "more",
			images: [],
			origin: "person",
		});
		expect(harness.transcript.sending).toEqual([
			{ id: "devhub-person-1", text: "more", images: [], origin: "person" },
		]);
		harness.receive({
			method: "item/completed",
			params: {
				threadId: MAIN,
				turnId: "turn-2",
				completedAtMs: 0,
				item: {
					type: "userMessage",
					id: "item-more",
					clientId: "devhub-person-1",
					content: [{ type: "text", text: "more", text_elements: [] }],
				},
			},
		});
		expect(harness.transcript.sending).toEqual([]);
		expect(harness.transcript.entries.at(-1)).toMatchObject({
			kind: "user",
			text: "more",
		});
	});

	it("lets go of a sending message whose turn app-server refused", () => {
		const harness = oneTurn();
		harness.command({
			kind: "send",
			text: "more",
			images: [],
			origin: "person",
		});
		harness.receive({ id: 6, error: { code: -32600, message: "no" } });
		expect(harness.transcript.sending).toEqual([]);
	});

	it("is working from a message's write until the end of its turn, which answers it even when its item never came back", () => {
		const harness = oneTurn();
		harness.command({
			kind: "send",
			text: "more",
			images: [],
			origin: "person",
		});
		expect(conversationStatus(harness.transcript)).toBe("working");
		const turn2 = {
			id: "turn-2",
			items: [],
			itemsView: "notLoaded",
			status: "inProgress",
			error: null,
			startedAt: null,
			completedAt: null,
			durationMs: null,
		};
		harness.receive({ id: 6, result: { turn: turn2 } });
		harness.receive({
			method: "turn/started",
			params: { threadId: MAIN, turn: turn2 },
		});
		harness.receive({
			method: "turn/completed",
			params: {
				threadId: MAIN,
				turn: { ...turn2, status: "completed", durationMs: 3 },
			},
		});
		expect(harness.transcript.sending).toEqual([]);
		expect(conversationStatus(harness.transcript)).toBe("idle");
		expect(
			harness.transcript.entries
				.slice(-2)
				.map((each) =>
					each.kind === "user"
						? `user(${each.origin}): ${each.text}`
						: each.kind,
				),
		).toEqual(["user(person): more", "turn-end"]);
	});

	it("shows the conversation compacting while its contextCompaction item runs, and the divider once it is done", () => {
		const harness = oneTurn();
		harness.command({
			kind: "send",
			text: "more",
			images: [],
			origin: "person",
		});
		const turn2 = {
			id: "turn-2",
			items: [],
			itemsView: "notLoaded",
			status: "inProgress",
			error: null,
			startedAt: null,
			completedAt: null,
			durationMs: null,
		};
		harness.receive({ id: 6, result: { turn: turn2 } });
		harness.receive({
			method: "turn/started",
			params: { threadId: MAIN, turn: turn2 },
		});
		const compaction = (method: string) => ({
			method,
			params: {
				threadId: MAIN,
				turnId: "turn-2",
				startedAtMs: 0,
				completedAtMs: 0,
				item: { type: "contextCompaction", id: "item-compact" },
			},
		});
		harness.receive(compaction("item/started"));
		expect(harness.transcript.compacting).toBe(true);
		expect(harness.transcript.entries.at(-1)?.kind).not.toBe("compaction");
		harness.receive(compaction("item/completed"));
		expect(harness.transcript.compacting).toBe(false);
		expect(harness.transcript.entries.at(-1)).toMatchObject({
			kind: "compaction",
			id: `${MAIN}/item-compact`,
		});
		expect(conversationStatus(harness.transcript)).toBe("working");
	});

	it("replays to the same rewound transcript and writes nothing", () => {
		const live = oneTurn();
		live.rewind(USER);
		live.receive(REVERTED);
		live.command({ kind: "send", text: "again", images: [], origin: "person" });

		// Fed what DevHub wrote first, the adapter takes the reads that follow
		// as answered already: it writes nothing again.
		const settled = new Harness();
		for (const line of live.written) {
			for (const event of settled.adapter.sent(line).events) {
				settled.transcript = applyEvent(settled.transcript, event);
			}
		}
		for (const line of live.received) settled.receive(line);
		expect(settled.written).toEqual([]);

		// Read back in the order the lines went, as the journal holds them (a
		// turn's start is the first instant known of it, so the order counts),
		// the replies left out as the conversation leaves out those it wrote
		// already: the same transcript.
		const replayed = new CodexAdapter(OPTIONS);
		let transcript = EMPTY_TRANSCRIPT;
		for (const { sent, line } of live.lines) {
			const step = sent ? replayed.sent(line) : replayed.received(line);
			for (const event of step.events)
				transcript = applyEvent(transcript, event);
		}
		expect(transcript).toEqual(live.transcript);
	});
});

describe("going on with another thread (/resume)", () => {
	const OTHER = sessionId("00000000-0000-7000-8000-0000000000b2");
	/** The handshake's thread/start answer, as the answer to a resume of `thread` with one past turn. */
	function resumedAnswer(
		id: number,
		thread = OTHER,
		text = "elsewhere",
	): object {
		const start = JSON.parse(fixture("handshake.handwritten.ndjson")[2]!) as {
			result: { thread: { id: string; turns: unknown[] } };
		};
		start.result.thread.id = thread;
		start.result.thread.turns = [
			{
				id: `${thread}-turn`,
				items: [
					{
						type: "userMessage",
						id: `${thread}-user`,
						clientId: null,
						content: [{ type: "text", text, text_elements: [] }],
					},
				],
				itemsView: "full",
				status: "completed",
				error: null,
				startedAt: null,
				completedAt: null,
				durationMs: 5,
			},
		];
		return { id, result: start.result };
	}

	/** A turn on the main thread, over. */
	function oneTurn(harness: Harness): void {
		harness.command({
			kind: "send",
			text: "here",
			images: [],
			origin: "person",
		});
		const turn = (status: string, durationMs: number | null) => ({
			id: "t-1",
			items: [],
			itemsView: "full",
			status,
			error: null,
			startedAt: null,
			completedAt: null,
			durationMs,
		});
		harness.receive({
			id: (harness.lastWrite() as { id: number }).id,
			result: { turn: turn("inProgress", null) },
		});
		harness.receive({
			method: "turn/started",
			params: { threadId: MAIN, turn: turn("inProgress", null) },
		});
		harness.receive({
			method: "turn/completed",
			params: { threadId: MAIN, turn: turn("completed", 1) },
		});
	}

	/**
	 * `/resume` carried out as the conversation does: the host stops
	 * app-server and starts it again with the plan's mark between the two,
	 * and the new server answers the handshake up to the thread it is asked
	 * to open, which is handed back.
	 */
	function resume(harness: Harness): { id: number; params: unknown } {
		const plan = harness.adapter.resumeSession(OTHER, []);
		expect(plan).toEqual({
			kind: "restart",
			session: [],
			mark: [resumeMark(OTHER)],
		});
		if (plan.kind !== "restart") throw new Error("not a restart");
		const before = harness.written.length;
		for (const line of plan.mark) harness.receive(line);
		const handshake = fixture("handshake.handwritten.ndjson").map(
			(line) => JSON.parse(line) as { id?: number },
		);
		const [initialize] = harness.writesSince(before) as { id: number }[];
		harness.receive({ ...handshake[0], id: initialize!.id });
		const account = harness.lastWrite() as { id: number; method: string };
		expect(account.method).toBe("account/read");
		harness.receive({ ...handshake[1], id: account.id });
		return harness.lastWrite() as { id: number; params: unknown };
	}

	it("starts app-server again on the other thread, and draws it in place of this one", () => {
		const harness = ready();
		oneTurn(harness);
		const asked = resume(harness);
		expect(asked).toEqual({
			id: asked.id,
			method: "thread/resume",
			params: { threadId: OTHER, cwd: CWD },
		});
		expect(harness.transcript.state).toEqual({
			phase: "ready",
			turn: "rewinding",
		});
		harness.receive(resumedAnswer(asked.id));
		// Not "Session restarted": the person went on with another thread.
		expect(outline(harness.transcript)).toEqual([
			"user(person): elsewhere",
			"turn-end completed 5ms",
		]);
		expect(harness.transcript.session.sessionId).toBe(OTHER);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });

		// The next turn is on the other thread.
		harness.command({
			kind: "send",
			text: "go on",
			images: [],
			origin: "person",
		});
		expect(harness.lastWrite()).toMatchObject({
			method: "turn/start",
			params: { threadId: OTHER, approvalsReviewer: "auto_review" },
		});
	});

	it("says every item of the past it cannot read and that has no id, each on its own", () => {
		const harness = ready();
		const asked = resume(harness);
		const answer = resumedAnswer(asked.id) as {
			result: { thread: { turns: { items: unknown[] }[] } };
		};
		answer.result.thread.turns[0]!.items.push(
			{ type: "agentMessage", text: "one" },
			{ type: "agentMessage", text: "two" },
		);
		harness.receive(answer);
		const details = harness.transcript.entries.flatMap((each) =>
			each.kind === "notice" ? [each.detail] : [],
		);
		expect(details).toEqual([
			expect.stringContaining('"one"'),
			expect.stringContaining('"two"'),
		]);
	});

	it("never asks the running server for the other thread, which would keep this one open there", () => {
		// app-server keeps a thread it has open, and that thread's writer lock,
		// after the connection goes on with another: the thread left could not
		// be reopened by any other Codex process until this Agent stopped.
		const harness = ready();
		const before = harness.written.length;
		harness.adapter.resumeSession(OTHER, []);
		expect(harness.written.length).toBe(before);
	});

	it("says so and goes on with this thread on the new server when it refuses the other", () => {
		const harness = ready();
		oneTurn(harness);
		const drawn = outline(harness.transcript);
		const asked = resume(harness);
		harness.receive({
			id: asked.id,
			error: { code: -32600, message: "no rollout found" },
		});
		const again = harness.lastWrite() as { id: number };
		expect(again).toEqual({
			id: again.id,
			method: "thread/resume",
			params: { threadId: MAIN, cwd: CWD },
		});
		harness.receive(resumedAnswer(again.id, MAIN, "here"));
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(harness.transcript.session.sessionId).toBe(MAIN);
		// What was drawn stays, and is not drawn a second time.
		expect(outline(harness.transcript)).toEqual([
			...drawn,
			`notice(error): ${NOTICE_WORDS.threadNotContinued("Codex", "").text} ❝no rollout found❞ ⟦codex 0.156.1 did not go on with the thread: no rollout found⟧`,
		]);
	});

	it("says what to do about a thread another Codex process has open", () => {
		const harness = ready();
		const asked = resume(harness);
		harness.receive({
			id: asked.id,
			error: {
				code: -32600,
				message: `thread ${OTHER} already has an active writer`,
			},
		});
		expect(outline(harness.transcript).at(-1)).toBe(
			`notice(error): ${NOTICE_WORDS.threadOpenElsewhere("Codex").text} ⟦codex 0.156.1 did not go on with the thread: thread ${OTHER} already has an active writer⟧`,
		);
		// The thread drawn had no turn, so Codex keeps nothing of it to go
		// back to: the new server starts a thread of its own.
		expect(harness.lastWrite()).toMatchObject({
			method: "thread/start",
			params: { cwd: CWD },
		});
		expect(openElsewhere("already has an active writer")).toMatch(
			/別の Codex プロセスがこのスレッドを開いています/,
		);
		expect(openElsewhere("no rollout found")).toBe("");
	});

	it("replays a journal from before, whose /resume asked the running server", () => {
		// An earlier DevHub's journal: `thread/resume` written to the server
		// that had the first thread open, and its answer.
		const harness = ready();
		oneTurn(harness);
		const id = 40;
		(harness as unknown as { write(line: string): void }).write(
			JSON.stringify({
				id,
				method: "thread/resume",
				params: { threadId: OTHER, cwd: CWD },
			}),
		);
		harness.receive(resumedAnswer(id));
		expect(outline(harness.transcript)).toEqual([
			"user(person): elsewhere",
			"turn-end completed 5ms",
		]);
		expect(harness.transcript.session.sessionId).toBe(OTHER);
	});

	it("is refused while a turn runs, and before a thread is open", () => {
		const opening = new Harness();
		opening.start();
		expect(() => opening.adapter.resumeSession(OTHER, [])).toThrow(/not idle/);
		const harness = ready();
		harness.command({
			kind: "send",
			text: "here",
			images: [],
			origin: "person",
		});
		harness.receive({
			id: (harness.lastWrite() as { id: number }).id,
			result: {
				turn: {
					id: "t-1",
					items: [],
					itemsView: "full",
					status: "inProgress",
					error: null,
					startedAt: null,
					completedAt: null,
					durationMs: null,
				},
			},
		});
		expect(() => harness.adapter.resumeSession(OTHER, [])).toThrow(/not idle/);
	});

	it("offers /resume as DevHub's own picker", () => {
		expect(
			ready().transcript.session.commands.find(
				(command) => command.name === "resume",
			),
		).toMatchObject({ route: "resume" });
	});
});

describe("restarting the session", () => {
	/** A turn running on the main thread, with the person's message in it. */
	function running(): Harness {
		const harness = ready();
		harness.command({
			kind: "send",
			text: "here",
			images: [],
			origin: "person",
		});
		harness.receive({
			id: (harness.lastWrite() as { id: number }).id,
			result: {
				turn: {
					id: "t-1",
					items: [],
					itemsView: "full",
					status: "inProgress",
					error: null,
					startedAt: null,
					completedAt: null,
					durationMs: null,
				},
			},
		});
		harness.receive({
			method: "turn/started",
			params: {
				threadId: MAIN,
				turn: {
					id: "t-1",
					items: [],
					itemsView: "full",
					status: "inProgress",
					error: null,
					startedAt: null,
					completedAt: null,
					durationMs: null,
				},
			},
		});
		return harness;
	}

	it("knows nothing of the stopped server after a restart: what it keeps of the new one is a new adapter's", () => {
		// What a scope holds, keys aside: the calls' ids count on across
		// servers (the conversation's), what they are does not.
		const shape = (harness: Harness): unknown =>
			Object.fromEntries(
				Object.entries(
					(harness.adapter as unknown as { server: object }).server,
				).map(([key, value]) => [
					key,
					value instanceof OpenRequests
						? heldOpen(value)
						: value instanceof Map
							? [...value.values()]
							: value instanceof Set
								? [...value]
								: value,
				]),
			);
		const fresh = new Harness();
		fresh.start();
		const harness = running();
		harness.command({ kind: "interrupt" });
		expect(shape(harness)).not.toEqual(shape(fresh));
		harness.adapter.restart();
		harness.receive(RESTART_MARK);
		expect(shape(harness)).toEqual(shape(fresh));
	});

	it("stops a thread whose turn failed for an expired refresh token, said only in words, as not signed in", () => {
		const harness = running();
		harness.receive({
			method: "turn/completed",
			params: {
				threadId: MAIN,
				turn: {
					id: "t-1",
					items: [],
					itemsView: "notLoaded",
					status: "failed",
					error: {
						message:
							"Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again.",
						codexErrorInfo: "other",
						additionalDetails: null,
					},
					startedAt: null,
					completedAt: null,
					durationMs: null,
				},
			},
		});
		expect(harness.transcript.state).toMatchObject({
			phase: "broken",
			failure: {
				code: "not_signed_in",
				detail: expect.stringContaining("codex login") as string,
			},
		});
	});

	it("leaves a turn that failed for another reason a failed turn, not a sign-in stop", () => {
		const harness = running();
		harness.receive({
			method: "turn/completed",
			params: {
				threadId: MAIN,
				turn: {
					id: "t-1",
					items: [],
					itemsView: "notLoaded",
					status: "failed",
					error: {
						message: "stream disconnected before completion",
						codexErrorInfo: "other",
						additionalDetails: null,
					},
					startedAt: null,
					completedAt: null,
					durationMs: null,
				},
			},
		});
		expect(harness.transcript.state.phase).toBe("ready");
	});

	it("stops a thread whose turn the provider refused as unauthorized, and a restart goes on from it", () => {
		const harness = running();
		harness.receive({
			method: "turn/completed",
			params: {
				threadId: MAIN,
				turn: {
					id: "t-1",
					items: [],
					itemsView: "notLoaded",
					status: "failed",
					error: {
						message: "Your access token could not be refreshed.",
						codexErrorInfo: "unauthorized",
						additionalDetails: null,
					},
					startedAt: null,
					completedAt: null,
					durationMs: null,
				},
			},
		});
		expect(harness.transcript.state).toMatchObject({
			phase: "broken",
			failure: {
				code: "not_signed_in",
				detail: expect.stringMatching(
					/の応答: “Your access token could not be refreshed\.”。このエージェントのマシンのターミナルで `codex login`/,
				) as string,
			},
		});
		// Stopped, it reads nothing but a new server's start.
		expect(harness.adapter.restart()).toEqual({
			kind: "restart",
			session: [],
			mark: [RESTART_MARK],
		});
		const before = harness.written.length;
		harness.receive(RESTART_MARK);
		expect(harness.transcript.state).toEqual({
			phase: "ready",
			turn: "rewinding",
		});
		expect(harness.writesSince(before)).toMatchObject([
			{ method: "initialize" },
		]);
	});

	it("starts app-server again, with the restart mark between the two", () => {
		const harness = running();
		expect(harness.adapter.restart()).toEqual({
			kind: "restart",
			session: [],
			mark: [RESTART_MARK],
		});
		expect(harness.transcript.state).toEqual({
			phase: "ready",
			turn: "running",
		});
	});

	it("keeps the thread drawn under a quiet divider, greets the new server afresh and resumes the same thread on it", () => {
		const harness = running();
		const drawn = outline(harness.transcript);
		const before = harness.written.length;
		const step = harness.receive(RESTART_MARK);
		expect(step.events).toContainEqual({ type: "restarted" });
		// It is not said to be started again before it is.
		expect(outline(harness.transcript)).toEqual(drawn);
		expect(harness.transcript.sending).toEqual([]);
		expect(harness.transcript.state).toEqual({
			phase: "ready",
			turn: "rewinding",
		});
		const [initialize] = harness.writesSince(before) as {
			id: number;
			method: string;
		}[];
		expect(initialize).toMatchObject({ method: "initialize" });

		const handshake = fixture("handshake.handwritten.ndjson").map(
			(line) => JSON.parse(line) as { id?: number },
		);
		const answer = (asked: { id: number }, index: number) =>
			harness.receive({ ...handshake[index], id: asked.id });
		answer(initialize!, 0);
		const [initialized, account] = harness.writesSince(before + 1) as {
			id: number;
			method: string;
		}[];
		expect(initialized).toEqual({ method: "initialized" });
		expect(account).toMatchObject({ method: "account/read" });
		answer(account!, 1);
		const resumed = harness.lastWrite() as { id: number };
		expect(resumed).toEqual({
			id: resumed.id,
			method: "thread/resume",
			params: { threadId: MAIN, cwd: CWD },
		});
		// app-server hands the thread back with its past, which is drawn already.
		const opened = handshake[2] as {
			result: { thread: { turns: unknown[] } };
		};
		harness.receive({
			id: resumed.id,
			result: {
				...opened.result,
				thread: {
					...opened.result.thread,
					turns: [
						{
							id: "t-1",
							items: [
								{
									type: "userMessage",
									id: "past-user",
									clientId: null,
									content: [{ type: "text", text: "here", text_elements: [] }],
								},
							],
							itemsView: "full",
							status: "interrupted",
							error: null,
							startedAt: null,
							completedAt: null,
							durationMs: 5,
						},
					],
				},
			},
		});
		// The same thread, not drawn a second time.
		expect(outline(harness.transcript)).toEqual([
			...drawn,
			`notice(info): ${NOTICE_WORDS.restarted().text}`,
		]);
		expect(harness.transcript.session.sessionId).toBe(MAIN);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
		// The new server is asked for its models and skills again.
		expect(
			(harness.writesSince(before) as { method?: string }[]).map(
				(line) => line.method,
			),
		).toEqual([
			"initialize",
			"initialized",
			"account/read",
			"thread/resume",
			"model/list",
			"skills/list",
		]);

		harness.command({
			kind: "send",
			text: "go on",
			images: [],
			origin: "person",
		});
		expect(harness.lastWrite()).toMatchObject({
			method: "turn/start",
			params: { threadId: MAIN },
		});
	});

	/**
	 * The new server greeted up to the thread it is asked to open, which is
	 * handed back (`harness.lastWrite()`).
	 */
	function greetedAgain(harness: Harness): { id: number; params: unknown } {
		const before = harness.written.length;
		harness.receive(RESTART_MARK);
		const handshake = fixture("handshake.handwritten.ndjson").map(
			(line) => JSON.parse(line) as { id?: number },
		);
		const [initialize] = harness.writesSince(before) as { id: number }[];
		harness.receive({ ...handshake[0], id: initialize!.id });
		const account = harness.lastWrite() as { id: number; method: string };
		expect(account.method).toBe("account/read");
		harness.receive({ ...handshake[1], id: account.id });
		return harness.lastWrite() as { id: number; params: unknown };
	}

	it("starts a thread anew when nothing was said in the one drawn: Codex keeps no such thread to resume", () => {
		// The report: Restart session on a Codex GUI Agent nothing had been
		// said to yet stopped it as "the CLI refused to start" — app-server
		// was asked to resume a thread it never wrote ("no rollout found for
		// thread id").
		const harness = ready();
		harness.adapter.restart();
		const asked = greetedAgain(harness);
		expect(asked).toEqual({
			id: asked.id,
			method: "thread/start",
			params: { cwd: CWD },
		});
		const NEW = "00000000-0000-7000-8000-0000000000aa";
		const opened = JSON.parse(fixture("handshake.handwritten.ndjson")[2]!) as {
			result: { thread: object };
		};
		harness.receive({
			id: asked.id,
			result: {
				...opened.result,
				thread: { ...opened.result.thread, id: NEW },
			},
		});
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(harness.transcript.session.sessionId).toBe(NEW);
		harness.command({
			kind: "send",
			text: "hello",
			images: [],
			origin: "person",
		});
		expect(harness.lastWrite()).toMatchObject({
			method: "turn/start",
			params: { threadId: NEW },
		});
	});

	it("resumes the thread once Codex has taken a turn on it", () => {
		const harness = ready();
		harness.command({
			kind: "send",
			text: "here",
			images: [],
			origin: "person",
		});
		harness.receive({
			id: (harness.lastWrite() as { id: number }).id,
			result: {
				turn: {
					id: "t-1",
					items: [],
					itemsView: "full",
					status: "inProgress",
					error: null,
					startedAt: null,
					completedAt: null,
					durationMs: null,
				},
			},
		});
		harness.adapter.restart();
		expect(greetedAgain(harness)).toMatchObject({
			method: "thread/resume",
			params: { threadId: MAIN, cwd: CWD },
		});
	});

	it("still stops, saying why, when a thread Codex keeps cannot be resumed", () => {
		const harness = running();
		harness.adapter.restart();
		const asked = greetedAgain(harness);
		expect(asked).toMatchObject({ method: "thread/resume" });
		harness.receive({
			id: asked.id,
			error: { code: -32600, message: "no rollout found for thread id" },
		});
		expect(harness.transcript.state).toEqual({
			phase: "broken",
			failure: {
				code: "refused",
				detail: "thread/resume failed: no rollout found for thread id (-32600)",
			},
		});
	});

	it("names a request of the new server apart from the old one's with the same id", () => {
		const harness = ready();
		const ask = {
			id: 7,
			method: "item/tool/requestUserInput",
			params: {
				threadId: MAIN,
				turnId: "t-1",
				itemId: "ask",
				isBlocking: true,
				autoResolutionMs: null,
				questions: [
					{
						id: "lang",
						header: "Language",
						question: "Which language?",
						isOther: true,
						isSecret: false,
						options: [{ label: "TypeScript", description: "the usual" }],
					},
				],
			},
		};
		harness.receive(ask);
		const [first] = harness.transcript.requests;
		harness.receive(RESTART_MARK);
		expect(harness.transcript.requests).toEqual([]);
		harness.receive(ask);
		const [second] = harness.transcript.requests;
		expect(second!.id).not.toBe(first!.id);
	});

	it("offers /restart as DevHub's own command", () => {
		expect(
			ready().transcript.session.commands.find(
				(command) => command.name === "restart",
			),
		).toMatchObject({ trigger: "/", route: "restart" });
	});
});

describe("resuming a thread with codex 0.165", () => {
	function resumed(): Harness {
		const harness = new Harness({ ...OPTIONS, resumeThreadId: MAIN });
		harness.start();
		for (const line of fixture("resume.handwritten.ndjson"))
			harness.receive(line);
		return harness;
	}

	it("draws its history, reading past what it does not know, and is ready", () => {
		const harness = resumed();
		expect(harness.writesSince(0)).toEqual([
			expect.objectContaining({ id: 0, method: "initialize" }),
			{ method: "initialized" },
			expect.objectContaining({ id: 1, method: "account/read" }),
			{
				id: 2,
				method: "thread/resume",
				params: { threadId: MAIN, cwd: CWD },
			},
			expect.objectContaining({ id: 3, method: "model/list" }),
			expect.objectContaining({ id: 4, method: "skills/list" }),
		]);
		expect(outline(harness.transcript)).toEqual([
			`notice(info): ${NOTICE_WORDS.agentNote("Codex").text} ⟦Full-history hydration is deprecated for paginated threads; use \`excludeTurns: true\`, then page with \`thread/turns/list\` and \`thread/items/list\`.⟧`,
			`notice(info): ${NOTICE_WORDS.unread("Codex").text} ⟦codex 0.165.0 sent something DevHub does not know at \`result.thread.turns[0].items[3].status\` (expected one of inProgress | completed | failed | declined, got "skipped"); DevHub read past it.⟧`,
			`notice(info): ${NOTICE_WORDS.unread("Codex").text} ⟦codex 0.165.0 sent something DevHub does not know at \`result.thread.turns[0].items[7].tool\` (expected one of spawnAgent | sendInput | resumeAgent | wait | closeAgent | sendMessage | followupTask | interruptAgent | listAgents, got "renameAgent"); DevHub read past it.⟧`,
			`notice(info): ${NOTICE_WORDS.unread("Codex").text} ⟦codex 0.165.0 sent something DevHub does not know at \`result.thread.turns[3].status\` (expected one of completed | interrupted | failed | inProgress, got "paused"); DevHub read past it.⟧`,
			`notice(info): ${NOTICE_WORDS.unread("Codex").text} ⟦codex 0.165.0 sent something DevHub does not know at \`result.thread.turns[4].id\` (expected a string, got a number); DevHub read past it.⟧`,
			"user(person): Run the tests",
			"assistant: [thinking] Running the suite",
			'tool commandExecution "npm test" succeeded -> "ok\\n"',
			'tool commandExecution "npm run lint" interrupted',
			'tool webSearch "Open: https://example.com/docs" succeeded',
			'tool imageGeneration "画像を生成: A diagram of the build" succeeded -> "image"',
			'tool sleep "Sleep 5s" succeeded',
			`notice(info): ${NOTICE_WORDS.undrawn("Codex").text} ⟦codex 0.165.0 collabAgentToolCall item⟧`,
			"assistant: All green.",
			"turn-end completed 1200ms",
			"user(person): Now the e2e suite",
			'tool imageGeneration "画像を生成" failed -> "画像生成が使用上限に達しました。"',
			"turn-end failed 300ms",
			"user(person): Deploy",
			'tool commandExecution "make deploy" interrupted',
			"turn-end interrupted -ms",
			"assistant: Waiting.",
			"turn-end completed -ms",
		]);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(harness.entry(`${MAIN}/a-img`)).toMatchObject({
			output: [
				{
					kind: "image",
					image: {
						source: {
							kind: "file",
							path: "/home/testuser/.codex/generated_images/a-img.png",
						},
					},
				},
			],
		});
		// A failed turn of the history says why, but sets no limit: it is over.
		expect(harness.entry(`${MAIN}/turn/turn-b`)).toMatchObject({
			detail: expect.stringMatching(/usage limit/),
			stopped: undefined,
		});
	});

	it("goes on with the thread", () => {
		const harness = resumed();
		harness.command({
			kind: "send",
			text: "go on",
			images: [],
			origin: "person",
		});
		expect(harness.lastWrite()).toMatchObject({
			id: 5,
			method: "turn/start",
			params: { threadId: MAIN },
		});
	});
});

/** Wherever app-server ends in a turn, nothing of it goes on, and the next one resumes the thread (`hostOver.ts`). */
describe("app-server ending in the middle of a conversation", () => {
	it.each(["turn.handwritten.ndjson", "subagent.handwritten.ndjson"])(
		"%s",
		(name) => {
			const lines = fixture(name);
			for (let at = 0; at <= lines.length; at += 1) {
				const harness = ready();
				harness.command({
					kind: "send",
					text: "go",
					images: [],
					origin: "person",
				});
				for (const line of lines.slice(0, at)) harness.receive(line);
				const cut =
					harness.transcript.state.phase === "ready" &&
					harness.transcript.state.turn === "running";
				harness.receive(overMark({ kind: "vanished", stderrTail: "" }));
				const { transcript } = harness;
				expect(transcript.state).toEqual({ phase: "ready", turn: "none" });
				expect(transcript.requests).toEqual([]);
				expect(transcript.sending).toEqual([]);
				expect(transcript.backgroundTasks).toEqual([]);
				expect(transcript.turnOpen).toBe(false);
				expect(
					transcript.entries.filter(
						(each) =>
							each.kind === "tool" &&
							(each.status === "running" || each.spawns?.state === "running"),
					),
				).toEqual([]);
				expect(lastEnd(transcript)?.outcome).toBe(
					cut ? "interrupted" : "completed",
				);

				const from = harness.written.length;
				harness.receive(RESTART_MARK);
				expect(harness.writesSince(from)).toMatchObject([
					{ method: "initialize" },
				]);
			}
		},
	);
});
