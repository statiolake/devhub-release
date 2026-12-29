/** When a child is over, and what its parent is told of it. */

import { describe, expect, it } from "vitest";
import {
	EMPTY_TRANSCRIPT,
	type Transcript,
	type TranscriptEntry,
} from "../../model/conversation.js";
import { agentProfileId, sessionId } from "../../model/ids.js";
import { childAnswerSaid, childReplyOf } from "./childAgents.js";
import {
	agentSaid,
	theySaid,
	turnOver,
	aRunningTask,
} from "../../model/conversation.testKit.js";

const LINE = "[子エージェント aaaa1111 への頼み]";
const ready = (
	entries: readonly TranscriptEntry[],
	over: Partial<Transcript> = {},
): Transcript => ({
	...EMPTY_TRANSCRIPT,
	state: { phase: "ready", turn: "none" },
	entries,
	...over,
});
const asked = theySaid(`${LINE}\nlook at x`, { send: "s1" });

describe("a child's answer", () => {
	it("is the last words of its turn, once it is over", () => {
		expect(
			childReplyOf(ready([asked, agentSaid("half")]), LINE),
		).toBeUndefined();
		expect(
			childReplyOf(
				ready([asked, agentSaid("half"), agentSaid("done "), turnOver()]),
				LINE,
			),
		).toEqual({ kind: "answered", text: "done" });
	});

	it("is not there while something it started works on in the background", () => {
		const transcript = ready(
			[asked, agentSaid("started a build"), turnOver()],
			{
				backgroundTasks: [aRunningTask({ id: "t", title: "build" })],
			},
		);
		expect(childReplyOf(transcript, LINE)).toBeUndefined();
	});

	it("is not an earlier request's of the session it goes on with", () => {
		const before = [
			theySaid("[子エージェント bbbb2222 への頼み]\nearlier"),
			agentSaid("the earlier answer"),
			turnOver(),
		];
		expect(childReplyOf(ready(before), LINE)).toBeUndefined();
	});

	it("is the last turn's where the person talked to it after", () => {
		const entries = [
			asked,
			agentSaid("one"),
			turnOver(),
			theySaid("and y too"),
			agentSaid("both"),
			turnOver(),
		];
		expect(childReplyOf(ready(entries), LINE)).toEqual({
			kind: "answered",
			text: "both",
		});
	});

	it("is none, saying why, when its turn was stopped or its CLI left the request", () => {
		expect(
			childReplyOf(
				ready([asked, agentSaid("half"), turnOver("interrupted")]),
				LINE,
			),
		).toMatchObject({
			kind: "failed",
			why: expect.stringContaining("half") as string,
		});
		expect(
			childReplyOf(
				ready([asked], { dropped: [{ send: "s1", reason: "cli_gone" }] }),
				LINE,
			),
		).toMatchObject({ kind: "failed" });
	});

	it("says how to go on with it, its profile where that is another's", () => {
		const session = sessionId("550e8400-e29b-41d4-a716-446655440000");
		const answer = {
			name: "look",
			outcome: { kind: "answered", text: "found it" },
			session,
		} as const;
		expect(childAnswerSaid(answer)).toMatch(
			/^found it\n\n.*agent child --resume 550e8400\S+ --text/su,
		);
		expect(
			childAnswerSaid({ ...answer, profileId: agentProfileId("codex") }),
		).toContain("--profile codex --text");
	});
});
