/** What main keeps of what a conversation holds, beside an engine and without one. */

import { hushed } from "../../../model/console.testKit.js";
import { anAgentId } from "../../../model/ids.testKit.js";
import { aPendingMessage } from "../../../model/conversation.testKit.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	pendingId,
	WAITING,
	type PendingMessage,
} from "../../../model/conversation.js";
import { MAYBE_SENT } from "./heldMessages.js";
import {
	HeldRecord,
	injectionOf,
	undeliveredOf,
	type WordsOutcome,
} from "./heldRecord.js";
import { memoryRecords } from "./limitResume.testKit.js";

const AGENT = anAgentId("00000000-0000-4000-8000-000000000001");
const FACTS = {
	written: 3,
	sending: false,
	silentSince: undefined,
	loopAt: undefined,
	unasked: false,
};

afterEach(() => {
	vi.restoreAllMocks();
});

function world() {
	const disk = memoryRecords<readonly PendingMessage[]>();
	const held = new HeldRecord(disk, AGENT);
	const outcomes: WordsOutcome[] = [];
	return {
		disk,
		held,
		outcomes,
		settled: (outcome: WordsOutcome) => outcomes.push(outcome),
		texts: () => held.messages.map((each) => each.text),
		kept: () => (disk.get(AGENT) ?? []).map((each) => each.text),
	};
}

const mine: PendingMessage = aPendingMessage({
	id: pendingId("held:p"),
	text: "mine",
	state: WAITING,
});
const beingWritten = (message: PendingMessage): PendingMessage => ({
	...message,
	state: { kind: "going", writing: true, from: WAITING },
});

describe("with no engine", () => {
	it("holds words behind the person's, kept across a restart", () => {
		const { held, disk, kept, texts } = world();
		held.say({ text: "first words", origin: "orchestrator" });
		held.hold(mine);
		held.hold(mine);
		held.say({ text: "more", origin: "extension" });
		expect(texts()).toEqual(["mine", "first words", "more"]);
		expect(kept()).toEqual(texts());
		expect(new HeldRecord(disk, AGENT).messages).toEqual(held.messages);
	});

	it("has them agreed to and taken back, and refuses empty ones", () => {
		const { held, kept, texts, outcomes, settled } = world();
		const { id } = held.say({
			text: "draft",
			origin: "injection",
			review: true,
		});
		const other = held.say({ text: "other", origin: "event", settled }).id;
		expect(kept()).toEqual([]);
		expect(() => held.agree(id, " \n")).toThrow();
		expect(held.agree(id, "agreed")).toBe(true);
		expect(held.agree(id, "again")).toBe(false);
		expect(kept()).toEqual(["agreed"]);
		expect(held.withdraw(other)).toBe(true);
		expect(held.withdraw(other)).toBe(false);
		expect(outcomes).toEqual([{ kind: "withdrawn" }]);
		expect(held.agree(other, "gone")).toBe(false);
		expect(() => held.say({ text: " \n", origin: "event" })).toThrow();
		expect(texts()).toEqual(["agreed"]);
	});

	it("does not take back what an engine left being written: it stands, for the next one", () => {
		const { held, disk } = world();
		const message = held.say({ text: "words", origin: "event" });
		held.keep([beingWritten(message)], []);
		expect(held.withdraw(message.id)).toBe(false);
		const stands = [
			{ ...message, state: { kind: "stands", failure: MAYBE_SENT } },
		];
		expect(held.opening()).toEqual(stands);
		expect(disk.get(AGENT)).toEqual(stands);
	});
});

describe("a change the engine makes", () => {
	it("leaves what is on its way there, and takes what it let go of", () => {
		const { held, texts, outcomes, settled } = world();
		held.say({ text: "on their way", origin: "event", settled });
		held.keep([mine], []);
		expect(texts()).toEqual(["mine", "on their way"]);
		expect(outcomes).toEqual([]);
		const { id } = held.messages[1]!;
		held.keep([mine], [{ id }]);
		expect(texts()).toEqual(["mine"]);
		expect(outcomes).toEqual([{ kind: "withdrawn" }]);
	});

	it("that wrote words says so once, with the count, also when the disk refuses the rest", () => {
		const { held, disk, texts, outcomes, settled } = world();
		const message = held.say({ text: "words", origin: "event", settled });
		held.keep([beingWritten(message)], []);
		vi.spyOn(disk, "set").mockImplementationOnce(() => {
			throw new Error("the disk is full");
		});
		const gone = [{ id: message.id, written: 4 }];
		expect(() => held.keep([], gone)).toThrow("the disk is full");
		expect(texts()).toEqual([]);
		held.keep([], gone);
		expect(outcomes).toEqual([{ kind: "written", written: 4 }]);
	});

	it("that could not be kept is not made", () => {
		const { held, disk, texts, outcomes, settled } = world();
		const { id } = held.say({ text: "words", origin: "event", settled });
		vi.spyOn(disk, "set").mockImplementationOnce(() => {
			throw new Error("the disk is full");
		});
		expect(() => held.keep([], [{ id }])).toThrow();
		expect(texts()).toEqual(["words"]);
		expect(outcomes).toEqual([]);
	});
});

it("goes with its Agent, saying what was never delivered", () => {
	const said = hushed("error");
	const { held, kept, outcomes, settled } = world();
	held.hold(mine);
	held.say({ text: "words", origin: "event", settled });
	held.end();
	expect(outcomes).toEqual([{ kind: "failed" }]);
	expect(kept()).toEqual([]);
	expect(said).toHaveBeenCalledTimes(1);
});

it("counts what is lost with the Agent: not what who said it keeps, nor a wording not agreed to", () => {
	const { held, settled } = world();
	expect(undeliveredOf(held.messages)).toEqual({});
	held.say({ text: "theirs", origin: "event", settled });
	held.say({ text: "draft", origin: "injection", review: true });
	expect(undeliveredOf(held.messages)).toEqual({});
	held.hold({ ...mine, state: { kind: "stands", failure: "perhaps" } });
	held.say({ text: "told", origin: "command" });
	expect(undeliveredOf(held.messages)).toEqual({ undelivered: 2 });
});

it("says of DevHub's words how many wait, what for, and why the last did not go", () => {
	const { held } = world();
	const now = (over: Partial<typeof FACTS> = {}) =>
		injectionOf(held.messages, { ...FACTS, ...over });
	held.hold(mine);
	expect(now()).toEqual({ queued: 0, written: 3 });
	expect(injectionOf(held.messages, undefined)).toEqual({ queued: 0 });
	held.say({ text: "draft", origin: "injection", review: true });
	// Nobody has agreed to its wording: it waits for the person, not the Agent.
	expect(now({ unasked: true })).toEqual({
		queued: 1,
		coming: true,
		written: 3,
	});
	const words = held.say({ text: "words", origin: "event" });
	expect(now({ unasked: true })).toEqual({
		queued: 2,
		written: 3,
	});
	expect(now({ sending: true }).coming).toBe(true);
	const as = (state: PendingMessage["state"]) =>
		held.keep(
			held.messages.map((each) =>
				each.id === words.id ? { ...each, state } : each,
			),
			[],
		);
	as({ kind: "again", failure: "the host is gone" });
	expect(now().failed).toBe("the host is gone");
	// The person decides about it, whatever became of the program.
	as({ kind: "stands", failure: "perhaps" });
	expect(now({ unasked: true })).toEqual({
		queued: 2,
		coming: true,
		written: 3,
	});
});
