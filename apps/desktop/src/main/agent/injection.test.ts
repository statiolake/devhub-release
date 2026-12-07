/**
 * The gate in front of an Agent's keyboard.
 *
 * Every case here is a way of typing into a pane at the wrong moment, which is
 * the only way this feature can do harm: the text itself is whatever a caller
 * built, and the queue's whole job is choosing the instant.
 */

import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeScratchDir, removeScratchDir } from "../../model/testScratch.js";
import { AgentRecords } from "./conversation/agentRecords.js";
import {
	AgentInjectionQueue,
	INJECTION_RECORDS,
	unfinishedSends,
	type AgentInjectionIntent,
	type DeliveryResult,
	IDLE_READINGS_BEFORE_SEND,
	IDLE_SETTLE_MS,
} from "./injection.js";

const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

/**
 * A message somebody has already agreed to.
 *
 * Most of the cases below are about the *screen*, and were written before a
 * message had a second wait in front of it. They still say exactly what they
 * said: an intent that is already confirmed is what those tests always had.
 */
function confirmed(text: string, id = "intent-1") {
	return {
		id,
		text,
		origin: "injection" as const,
		state: "confirmed" as const,
	};
}

/** A message composed but not yet read by anybody. */
function underReview(text: string, id = "intent-1") {
	return {
		id,
		text,
		origin: "injection" as const,
		state: "pending-review" as const,
	};
}

/**
 * Reconcile rounds on a clock the test controls, at the real cadence.
 *
 * The clock is explicit because the rule is about time. A test that leaned on
 * the real one would either sleep for whole seconds or pass for the wrong
 * reason on a slow machine.
 */
class Rounds {
	now = 1_000_000;
	constructor(readonly queue: AgentInjectionQueue) {}
	step(
		status: Parameters<AgentInjectionQueue["due"]>[1],
		count = 1,
		everyMs = 300,
	): (string | undefined)[] {
		return Array.from({ length: count }, () => {
			this.now += everyMs;
			return this.queue.due(AGENT, status, this.now)?.text;
		});
	}
}

/** Enough rounds at the real cadence to cover the settle window. */
const ENOUGH = Math.ceil(IDLE_SETTLE_MS / 300) + 1;

describe("the Agent injection queue", () => {
	it("hands an interrupting intent over a running turn at once", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, {
			id: "i1",
			text: "stop and do this",
			origin: "injection",
			state: "confirmed",
			interrupts: true,
		});
		expect(queue.due(AGENT, "working", 1)).toEqual({
			text: "stop and do this",
			origin: "injection",
			interrupts: true,
			pictures: [],
		});
		expect(queue.due(AGENT, "waiting", 2)).toBeUndefined();
		expect(queue.due(AGENT, "unknown", 3)).toBeUndefined();
	});

	it("hands over who had it queued, kept through a review's confirm", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, {
			id: "i1",
			text: "from the command line",
			origin: "command",
			state: "pending-review",
		});
		expect(queue.confirm(AGENT, "i1", "edited")).toBe(true);
		const due = Array.from({ length: ENOUGH }, (_, at) =>
			queue.due(AGENT, "idle", 1_000_000 + at * 300),
		).find((one) => one !== undefined);
		expect(due).toEqual({
			text: "edited",
			origin: "command",
			interrupts: false,
			pictures: [],
		});
	});

	it("hands over the person's pictures with the words, kept through a review's confirm", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, {
			id: "i1",
			text: "見て",
			origin: "event",
			state: "pending-review",
			pictures: ["/k/answer-1.png"],
		});
		expect(queue.confirm(AGENT, "i1", "見て (直した)")).toBe(true);
		const due = Array.from({ length: ENOUGH }, (_, at) =>
			queue.due(AGENT, "idle", 1_000_000 + at * 300),
		).find((one) => one !== undefined);
		expect(due).toEqual({
			text: "見て (直した)",
			origin: "event",
			interrupts: false,
			pictures: ["/k/answer-1.png"],
		});
	});

	it("hands over the same words again after a write that failed", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, confirmed("go on"));
		const rounds = new Rounds(queue);
		const due = () =>
			Array.from({ length: ENOUGH }, () => {
				rounds.now += 300;
				return queue.due(AGENT, "idle", rounds.now);
			}).find((one) => one !== undefined);
		const first = due();
		expect(first?.text).toBe("go on");
		queue.failed(AGENT, "the host link broke");
		expect(due()).toEqual(first);
	});

	it("keeps an ordinary intent waiting through a running turn", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, {
			id: "i1",
			text: "later",
			origin: "injection",
			state: "confirmed",
		});
		expect(queue.due(AGENT, "working", 1)).toBeUndefined();
	});

	it("sends nothing until the prompt has been idle for a whole second", () => {
		const queue = new AgentInjectionQueue();
		const rounds = new Rounds(queue);
		queue.queue(AGENT, confirmed("do the thing"));
		const seen = rounds.step("idle", ENOUGH);
		const sentAt = seen.findIndex((one) => one !== undefined);
		expect(seen[sentAt]).toBe("do the thing");
		// Nothing went out before the window had actually elapsed.
		expect((sentAt + 1) * 300).toBeGreaterThanOrEqual(IDLE_SETTLE_MS);
	});

	/**
	 * Why this is a clock and not a count of rounds: a CLI that is starting up
	 * flickers through screens, and a burst of quick frames must never add up
	 * to a prompt that is free.
	 */
	it("is not satisfied by readings that arrive faster than the window", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, confirmed("do the thing"));
		expect(
			new Rounds(queue).step("idle", 20, 10).every((o) => o === undefined),
		).toBe(true);
	});

	/**
	 * And not by a clock that ran while nobody was looking. If the rounds stop
	 * — the app is suspended, a capture hangs — and one idle frame arrives long
	 * after the last, that is one reading, not a second of watching.
	 */
	it("is not satisfied by a single reading long after the last", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, confirmed("do the thing"));
		expect(new Rounds(queue).step("idle", 1, 60_000).at(-1)).toBeUndefined();
		expect(IDLE_READINGS_BEFORE_SEND).toBeGreaterThan(1);
	});

	it("never types into a turn that is running", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, confirmed("do the thing"));
		expect(
			new Rounds(queue).step("working", 30).every((o) => o === undefined),
		).toBe(true);
	});

	/**
	 * The sharpest case. That screen is a menu: free text does not answer it,
	 * and the first character may be taken as the answer — which is how an
	 * instruction meant for the Agent becomes a reply to "trust this folder?".
	 */
	it("never types into an Agent that has stopped to ask a question", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, confirmed("do the thing"));
		expect(
			new Rounds(queue).step("waiting", 30).every((o) => o === undefined),
		).toBe(true);
	});

	/**
	 * A turn that is over with a background task still going reads what is
	 * typed, as an idle prompt does: a dev server or a watcher never ends on its
	 * own, and holding the text behind it would hold it for good.
	 */
	it("types into a prompt whose Agent has background tasks working, as into an idle one", () => {
		const queue = new AgentInjectionQueue();
		const rounds = new Rounds(queue);
		queue.queue(AGENT, confirmed("do the thing"));
		expect(queue.state(AGENT, "background").waitingFor).toBe("settling");
		rounds.step("idle", 2);
		// Idle and background are one unbroken run at the prompt.
		const seen = rounds.step("background", ENOUGH - 2);
		expect(seen.at(-1)).toBe("do the thing");
	});

	it("never types into a screen it cannot read", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, confirmed("do the thing"));
		expect(
			new Rounds(queue).step("unknown", 30).every((o) => o === undefined),
		).toBe(true);
	});

	it("starts the wait again when the Agent stops being idle", () => {
		const queue = new AgentInjectionQueue();
		const rounds = new Rounds(queue);
		queue.queue(AGENT, confirmed("do the thing"));
		rounds.step("idle", ENOUGH - 1);
		rounds.step("working");
		// The window restarts here, so the next idle round is not enough.
		expect(rounds.step("idle").at(-1)).toBeUndefined();
		expect(rounds.step("idle", ENOUGH).some((o) => o !== undefined)).toBe(true);
	});

	it("sends one text once, and not again", () => {
		const queue = new AgentInjectionQueue();
		const rounds = new Rounds(queue);
		queue.queue(AGENT, confirmed("do the thing"));
		rounds.step("idle", ENOUGH);
		queue.sent(AGENT, { kind: "written", written: 1 });
		expect(rounds.step("idle", 30).every((o) => o === undefined)).toBe(true);
	});

	/** The Agent has just been given work; it must be seen settled again. */
	it("makes a second text wait for its own settled prompt", () => {
		const queue = new AgentInjectionQueue();
		const rounds = new Rounds(queue);
		queue.queue(AGENT, confirmed("first", "one"));
		queue.queue(AGENT, confirmed("second", "two"));
		rounds.step("idle", ENOUGH);
		queue.sent(AGENT, { kind: "written", written: 1 });
		expect(rounds.step("idle").at(-1)).toBeUndefined();
		expect(rounds.step("idle", ENOUGH).some((o) => o === "second")).toBe(true);
	});

	it("keeps text that failed to send, with the reason, and tries again", () => {
		const queue = new AgentInjectionQueue();
		const rounds = new Rounds(queue);
		queue.queue(AGENT, confirmed("do the thing"));
		rounds.step("idle", ENOUGH);
		queue.failed(AGENT, "the session went away");
		expect(queue.state(AGENT, "idle").lastResult).toEqual({
			kind: "failed",
			reason: "the session went away",
		});
		expect(queue.state(AGENT, "idle").queued).toBe(1);
		expect(rounds.step("idle", ENOUGH).some((o) => o === "do the thing")).toBe(
			true,
		);
	});

	/**
	 * The stuck clock: words agreed and waiting at an idle prompt are silence
	 * the Agent owes. A failed write does not start that silence again, a busy
	 * reading does (the Agent was doing something), and a send ends it.
	 */
	it("says since when agreed words have waited at a free prompt, through failed sends", () => {
		const queue = new AgentInjectionQueue();
		const rounds = new Rounds(queue);
		queue.queue(AGENT, confirmed("do the thing"));
		expect(queue.state(AGENT, "idle").silentSince).toBeUndefined();
		rounds.step("idle");
		const since = rounds.now;
		expect(queue.state(AGENT, "idle").silentSince).toBe(since);
		rounds.step("idle", ENOUGH);
		queue.failed(AGENT, "the host link broke");
		rounds.step("idle", 2);
		expect(queue.state(AGENT, "idle").silentSince).toBe(since);
		rounds.step("working");
		expect(queue.state(AGENT, "working").silentSince).toBeUndefined();
		rounds.step("idle", ENOUGH);
		queue.sent(AGENT, { kind: "written", written: 1 });
		expect(queue.state(AGENT, "idle").silentSince).toBeUndefined();
	});

	it("keeps no stuck clock for words still under review", () => {
		const queue = new AgentInjectionQueue();
		const rounds = new Rounds(queue);
		queue.queue(AGENT, underReview("draft"));
		rounds.step("idle", ENOUGH);
		expect(queue.state(AGENT, "idle").silentSince).toBeUndefined();
	});

	it("says why it is holding text, in the Agent's own terms", () => {
		const queue = new AgentInjectionQueue();
		expect(queue.state(AGENT, "idle").waitingFor).toBe("nothing_queued");
		queue.queue(AGENT, confirmed("do the thing"));
		expect(queue.state(AGENT, "working").waitingFor).toBe("agent_busy");
		expect(queue.state(AGENT, "waiting").waitingFor).toBe("agent_asking");
		expect(queue.state(AGENT, "unknown").waitingFor).toBe("agent_unreadable");
		expect(queue.state(AGENT, "idle").waitingFor).toBe("settling");
	});

	/** An ended Agent's undelivered text is handed back, never dropped quietly. */
	it("hands back what an Agent that ended was never told", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, confirmed("first", "one"));
		queue.queue(AGENT, confirmed("second", "two"));
		expect(queue.forget(AGENT).map((one) => one.text)).toEqual([
			"first",
			"second",
		]);
		expect(queue.state(AGENT, "idle").queued).toBe(0);
	});

	it("refuses empty text rather than queueing a bare Enter", () => {
		const queue = new AgentInjectionQueue();
		expect(() => queue.queue(AGENT, confirmed("   \n "))).toThrow();
	});

	/*
	 * The review gate. Everything above is about the Agent's screen; these are
	 * about whether DevHub is entitled to say the sentence at all, and the two
	 * are independent on purpose — which is why they are tested in both orders.
	 */

	it("never sends a message nobody has agreed to, however idle the prompt", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, underReview("implement the Issue"));
		expect(
			new Rounds(queue).step("idle", 30).every((one) => one === undefined),
		).toBe(true);
		expect(queue.state(AGENT, "idle").waitingFor).toBe("awaiting_review");
	});

	it("sends it once the prompt settles, when the wording was agreed first", () => {
		const queue = new AgentInjectionQueue();
		const rounds = new Rounds(queue);
		queue.queue(AGENT, underReview("draft"));
		queue.confirm(AGENT, "intent-1", "edited by hand");
		expect(
			rounds.step("idle", ENOUGH).some((one) => one === "edited by hand"),
		).toBe(true);
	});

	/**
	 * The other order, and the reason `due` counts the idle run before it looks
	 * at the intent: the Agent may have been sitting at a free prompt for the
	 * whole time the sheet was up, and that second of watching is not spent
	 * again once the person presses Send.
	 */
	it("sends on the next round when the prompt settled first", () => {
		const queue = new AgentInjectionQueue();
		const rounds = new Rounds(queue);
		queue.queue(AGENT, underReview("draft"));
		expect(rounds.step("idle", 30).every((one) => one === undefined)).toBe(
			true,
		);
		queue.confirm(AGENT, "intent-1", "edited by hand");
		expect(rounds.step("idle").at(-1)).toBe("edited by hand");
	});

	it("sends the wording that came back from the sheet, not the draft", () => {
		const queue = new AgentInjectionQueue();
		const rounds = new Rounds(queue);
		queue.queue(AGENT, underReview("the rendered template"));
		queue.confirm(AGENT, "intent-1", "what the person typed instead");
		expect(rounds.step("idle", ENOUGH).at(-1)).toBe(
			"what the person typed instead",
		);
	});

	it("refuses to confirm empty wording", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, underReview("draft"));
		expect(() => queue.confirm(AGENT, "intent-1", "  ")).toThrow();
	});

	/** Escape: the message goes, the Agent stays, and the fact is recorded. */
	it("drops a cancelled message and says it was cancelled", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, underReview("draft"));
		expect(queue.cancel(AGENT, "intent-1")).toBe(true);
		expect(queue.state(AGENT, "idle").queued).toBe(0);
		expect(queue.state(AGENT, "idle").lastResult).toEqual({
			kind: "cancelled",
		});
		expect(
			new Rounds(queue).step("idle", 30).every((one) => one === undefined),
		).toBe(true);
	});

	it("says a message went, which an empty queue on its own does not", () => {
		const queue = new AgentInjectionQueue();
		const rounds = new Rounds(queue);
		queue.queue(AGENT, confirmed("do the thing"));
		rounds.step("idle", ENOUGH);
		queue.sent(AGENT, { kind: "written", written: 1 });
		expect(queue.state(AGENT, "idle").lastResult).toEqual({ kind: "sent" });
	});

	/** One thing at a time: a new message replaces what the last one came to. */
	it("clears the last outcome when something new is queued", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, underReview("draft"));
		queue.cancel(AGENT, "intent-1");
		queue.queue(AGENT, underReview("another", "intent-2"));
		expect(queue.state(AGENT, "idle").lastResult).toBeUndefined();
	});

	/**
	 * The Agent ended while its sheet stood. The intent comes back — including
	 * the one nobody had agreed to — because the sheet is the only place left
	 * that can say so.
	 */
	it("hands back a message that was still under review when the Agent ended", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, underReview("implement the Issue"));
		expect(queue.forget(AGENT)).toEqual([
			{
				id: "intent-1",
				text: "implement the Issue",
				origin: "injection",
				state: "pending-review",
			},
		]);
		expect(queue.confirm(AGENT, "intent-1", "too late")).toBe(false);
		expect(queue.cancel(AGENT, "intent-1")).toBe(false);
	});
});

describe("what became of a message", () => {
	function told(): {
		queue: AgentInjectionQueue;
		results: DeliveryResult[];
		sent: boolean[];
		intent: (text: string, id: string) => AgentInjectionIntent;
	} {
		const queue = new AgentInjectionQueue();
		const results: DeliveryResult[] = [];
		const sent: boolean[] = [];
		return {
			queue,
			results,
			sent,
			intent: (text, id) => ({
				...confirmed(text, id),
				settled: (went) => sent.push(went),
				delivered: (result) => results.push(result),
			}),
		};
	}

	it("says it was written into a conversation, or typed into a terminal", () => {
		const { queue, results, sent, intent } = told();
		const rounds = new Rounds(queue);
		queue.queue(AGENT, intent("first", "one"));
		queue.queue(AGENT, intent("second", "two"));
		rounds.step("idle", ENOUGH);
		queue.sent(AGENT, { kind: "written", written: 4 });
		rounds.step("idle", ENOUGH);
		queue.sent(AGENT, { kind: "terminal" });
		// Where it was written: the receipt its facts reach (`WriteReceipt`).
		expect(results).toEqual([
			{ kind: "written", written: 4 },
			{ kind: "terminal" },
		]);
		expect(sent).toEqual([true, true]);
	});

	it("says one cancelled, or left when its Agent ended, never went", () => {
		const { queue, results, sent, intent } = told();
		queue.queue(AGENT, { ...intent("draft", "one"), state: "pending-review" });
		queue.cancel(AGENT, "one");
		queue.queue(AGENT, intent("later", "two"));
		queue.forget(AGENT);
		expect(results).toEqual([{ kind: "failed" }, { kind: "failed" }]);
		expect(sent).toEqual([false, false]);
	});

	it("keeps who is told through the person's confirmation", () => {
		const { queue, results, intent } = told();
		const rounds = new Rounds(queue);
		queue.queue(AGENT, { ...intent("draft", "one"), state: "pending-review" });
		queue.confirm(AGENT, "one", "agreed");
		rounds.step("idle", ENOUGH);
		queue.sent(AGENT, { kind: "written", written: 1 });
		expect(results).toEqual([{ kind: "written", written: 1 }]);
	});

	it("says nothing yet of a send that failed: it is still queued", () => {
		const { queue, results, intent } = told();
		queue.queue(AGENT, intent("first", "one"));
		queue.failed(AGENT, "the pane was gone");
		expect(results).toEqual([]);
	});
});

describe("words in flight", () => {
	// The round read the Agent idle, sent its first message,
	// and reported that idle with an empty queue — a fork was closed as
	// done before its turn. The reading is what it is; the words are in
	// flight past it, off their receipt.
	function sentAt(written: number) {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, confirmed("go"));
		const rounds = new Rounds(queue);
		rounds.step("idle", ENOUGH);
		queue.sent(AGENT, { kind: "written", written });
		return queue;
	}

	it("are in flight in the round that wrote them, read before the write", () => {
		const state = sentAt(4).state(AGENT, "idle", {
			written: 3,
			sending: false,
		});
		expect(state).toMatchObject({ queued: 0, written: 3, inFlight: true });
	});

	it("are in flight once folded while the conversation still sends them", () => {
		expect(
			sentAt(4).state(AGENT, "idle", { written: 4, sending: true }).inFlight,
		).toBe(true);
	});

	it("are not in flight once a turn took them", () => {
		expect(
			sentAt(4).state(AGENT, "idle", { written: 4, sending: false }).inFlight,
		).toBeUndefined();
	});

	it("written by someone else (the person's composer) are in flight while the conversation sends them", () => {
		const queue = new AgentInjectionQueue();
		expect(
			queue.state(AGENT, "idle", { written: 2, sending: true }),
		).toMatchObject({ queued: 0, written: 2, inFlight: true });
	});

	it("says the earlier of the queue's and the conversation's silent clocks", () => {
		const queue = new AgentInjectionQueue();
		queue.queue(AGENT, confirmed("go"));
		queue.due(AGENT, "idle", 500);
		expect(
			queue.state(AGENT, "idle", {
				written: 0,
				sending: false,
				silentSince: 900,
			}).silentSince,
		).toBe(500);
		expect(
			queue.state(AGENT, "idle", {
				written: 0,
				sending: false,
				silentSince: 100,
			}).silentSince,
		).toBe(100);
	});
});

describe("what is queued, across a restart of DevHub", () => {
	let scratch: string;
	beforeEach(() => {
		scratch = makeScratchDir("injections");
	});
	afterEach(() => {
		removeScratchDir(scratch);
	});
	/** `injections.json` as main loads it at start, for Agents that are all there. */
	const loaded = () => {
		const { records, refused } = AgentRecords.load(
			join(scratch, "injections.json"),
			INJECTION_RECORDS,
			() => new Set([AGENT]),
		);
		expect(refused).toBeUndefined();
		return records;
	};

	it("keeps a confirmed text nobody waits on, and a DevHub started again sends it, once", () => {
		const before = new AgentInjectionQueue(loaded());
		before.queue(AGENT, {
			...confirmed("commit what is here"),
			interrupts: false,
		});
		before.queue(AGENT, underReview("not agreed yet", "intent-2"));
		before.queue(AGENT, {
			...confirmed("the orchestrator's", "intent-3"),
			delivered: () => undefined,
		});

		const file = loaded();
		expect(unfinishedSends(file)).toEqual([]);
		const after = new AgentInjectionQueue(file);
		expect(after.state(AGENT, "working").queued).toBe(1);
		const rounds = new Rounds(after);
		expect(rounds.step("idle", ENOUGH).at(-1)).toBe("commit what is here");
		after.sent(AGENT, { kind: "terminal" });
		expect(loaded().get(AGENT)).toBeUndefined();
		expect(rounds.step("idle", ENOUGH)).toEqual(
			Array.from({ length: ENOUGH }, () => undefined),
		);
	});

	it("keeps one confirmed after review", () => {
		const before = new AgentInjectionQueue(loaded());
		before.queue(AGENT, underReview("draft"));
		expect(loaded().get(AGENT)).toBeUndefined();
		before.confirm(AGENT, "intent-1", "draft, read");
		expect(
			loaded()
				.get(AGENT)
				?.map((each) => each.text),
		).toEqual(["draft, read"]);
	});

	it("never sends again one a DevHub that quit was sending, but says it with its words", () => {
		const before = new AgentInjectionQueue(loaded());
		before.queue(AGENT, confirmed("maybe arrived"));
		before.queue(AGENT, confirmed("still to send", "intent-2"));
		const rounds = new Rounds(before);
		expect(rounds.step("idle", ENOUGH).at(-1)).toBe("maybe arrived");
		// DevHub quits here, the send under way.
		expect(loaded().get(AGENT)?.[0]).toMatchObject({
			text: "maybe arrived",
			sending: true,
		});

		const file = loaded();
		expect(unfinishedSends(file)).toEqual([
			{ agentId: AGENT, text: "maybe arrived" },
		]);
		const after = new AgentInjectionQueue(file);
		expect(new Rounds(after).step("idle", ENOUGH).at(-1)).toBe("still to send");
	});

	it("drops what was kept for an Agent once it has ended", () => {
		const before = new AgentInjectionQueue(loaded());
		before.queue(AGENT, confirmed("never told"));
		const after = new AgentInjectionQueue(loaded());
		expect(after.forget(AGENT).map((each) => each.text)).toEqual([
			"never told",
		]);
		expect(loaded().get(AGENT)).toBeUndefined();
	});
});
