/** When a child is over, and what its parent is told of it. */

import { describe, expect, it } from "vitest";
import {
	EMPTY_TRANSCRIPT,
	type Transcript,
	type TranscriptEntry,
} from "../../model/conversation.js";
import { agentProfileId, sessionId } from "../../model/ids.js";
import { childAnswerSaid, childReplyOf } from "./childAgents.js";

const LINE = "[子エージェント aaaa1111 への頼み]";
const user = (text: string, send?: string): TranscriptEntry =>
	({
		kind: "user",
		id: `u:${text}`,
		parent: null,
		text,
		images: [],
		...(send === undefined ? {} : { send }),
	}) as never;
const said = (markdown: string): TranscriptEntry =>
	({
		kind: "assistant",
		id: `a:${markdown}`,
		parent: null,
		blocks: [{ kind: "text", markdown }],
		streaming: false,
	}) as never;
const ended = (outcome = "completed"): TranscriptEntry =>
	({
		kind: "turn-end",
		id: `e:${outcome}`,
		parent: null,
		outcome,
		answers: [],
	}) as never;
const ready = (
	entries: readonly TranscriptEntry[],
	over: Partial<Transcript> = {},
): Transcript => ({
	...EMPTY_TRANSCRIPT,
	state: { phase: "ready", turn: "none" },
	entries,
	...over,
});
const asked = user(`${LINE}\nlook at x`, "s1");

describe("a child's answer", () => {
	it("is the last words of its turn, once it is over", () => {
		expect(childReplyOf(ready([asked, said("half")]), LINE)).toBeUndefined();
		expect(
			childReplyOf(ready([asked, said("half"), said("done "), ended()]), LINE),
		).toEqual({ kind: "answered", text: "done" });
	});

	it("is not there while something it started works on in the background", () => {
		const transcript = ready([asked, said("started a build"), ended()], {
			backgroundTasks: [{ id: "t", title: "build" }] as never,
		});
		expect(childReplyOf(transcript, LINE)).toBeUndefined();
	});

	it("is not an earlier request's of the session it goes on with", () => {
		const before = [
			user("[子エージェント bbbb2222 への頼み]\nearlier"),
			said("the earlier answer"),
			ended(),
		];
		expect(childReplyOf(ready(before), LINE)).toBeUndefined();
	});

	it("is the last turn's where the person talked to it after", () => {
		const entries = [
			asked,
			said("one"),
			ended(),
			user("and y too"),
			said("both"),
			ended(),
		];
		expect(childReplyOf(ready(entries), LINE)).toEqual({
			kind: "answered",
			text: "both",
		});
	});

	it("is none, saying why, when its turn was stopped or its CLI left the request", () => {
		expect(
			childReplyOf(ready([asked, said("half"), ended("interrupted")]), LINE),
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
