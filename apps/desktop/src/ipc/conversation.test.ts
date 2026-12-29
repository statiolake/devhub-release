/**
 * What main hears of what is asked about a conversation: what is wrong is
 * refused before anything is done, in words that do not repeat what was given.
 */

import { describe, expect, it } from "vitest";
import {
	CONVERSATION_CALLS,
	CONVERSATION_STREAM_CALLS,
	PHONE_CONVERSATION_CALLS,
} from "./conversation.js";

const A = "550e8400-e29b-41d4-a716-4466554400a1";

const hear = (
	{ heard }: { heard: (given: readonly unknown[]) => unknown },
	...given: unknown[]
) => heard(given);

describe("what is asked about a conversation", () => {
	it("names an Agent, whatever it asks", () => {
		const families = [
			CONVERSATION_CALLS,
			PHONE_CONVERSATION_CALLS,
			CONVERSATION_STREAM_CALLS,
		];
		for (const member of families.flatMap(
			(
				family,
			): {
				kind: string;
				channel: string;
				heard?: (given: readonly unknown[]) => unknown;
			}[] => Object.values(family),
		)) {
			const { heard } = member;
			if (member.kind !== "call" || heard === undefined) continue;
			for (const agent of [undefined, null, "", 7, "A"])
				expect(() => hear({ heard }, agent), member.channel).toThrow(
					/agentId is not (text|an Agent's id)/,
				);
		}
	});

	it("is a person's message by its id, its words and its pictures, with what is left of the draft, and nothing else a page adds", () => {
		const message = {
			id: "held:1",
			text: "look",
			images: [
				{
					mediaType: "image/png",
					source: { kind: "data", base64: "AAAA" },
					label: "shot.png",
				},
			],
		};
		expect(
			hear(
				CONVERSATION_CALLS.send,
				A,
				{ ...message, origin: { kind: "injection" } },
				{ words: "rest", of: "another" },
			),
		).toEqual([A, message, { words: "rest" }]);
		for (const wrong of [
			undefined,
			{ ...message, id: "" },
			{ ...message, text: 1 },
			{ ...message, images: undefined },
			{ ...message, images: [{ mediaType: "text/html" }] },
		])
			expect(() =>
				hear(CONVERSATION_CALLS.send, A, wrong, { words: "" }),
			).toThrow();
		// What the field still holds is said with it, always.
		expect(() => hear(CONVERSATION_CALLS.send, A, message)).toThrow(
			/left is not an object/,
		);
	});

	it("takes what was left out as left out", () => {
		expect(
			hear(PHONE_CONVERSATION_CALLS.openFile, A, "/w/a.ts", undefined),
		).toEqual([A, "/w/a.ts", undefined, undefined]);
		expect(
			hear(PHONE_CONVERSATION_CALLS.resolvePaths, A, undefined, ["/w/a"]),
		).toEqual([A, undefined, ["/w/a"]]);
		expect(
			hear(PHONE_CONVERSATION_CALLS.runInBackground, A, undefined),
		).toEqual([A, undefined]);
		expect(
			hear(CONVERSATION_CALLS.openFile, A, "/w/a.ts", undefined, true),
		).toEqual([A, "/w/a.ts", undefined, true]);
	});

	it("refuses what it does not know, and says nothing of what was given", () => {
		const secret = "hunter2";
		for (const [member, ...given] of [
			[CONVERSATION_CALLS.answerApiAsk, secret],
			[CONVERSATION_CALLS.setSetting, secret, "x"],
			[CONVERSATION_CALLS.setSetting, "model", 1],
			[CONVERSATION_CALLS.setCliDefault, secret, "x"],
			[CONVERSATION_CALLS.listSessions, secret],
			[CONVERSATION_CALLS.openFile, secret],
			[CONVERSATION_CALLS.resolvePaths, 1, [secret]],
			[CONVERSATION_CALLS.resolvePaths, "/w", [secret, 1]],
			[CONVERSATION_CALLS.mcp, { action: secret }],
			[CONVERSATION_CALLS.mcp, { action: "enable" }],
			[CONVERSATION_CALLS.goal, { action: "set", objective: " " }],
			[
				CONVERSATION_CALLS.goal,
				{ action: "set", objective: secret, tokenBudget: 0 },
			],
			[CONVERSATION_CALLS.goal, { action: secret }],
			[CONVERSATION_CALLS.answer, "R1", null],
			[CONVERSATION_CALLS.resumeSessionElsewhere, { id: secret, title: "t" }],
		] as const) {
			let said = "";
			try {
				hear(member, A, ...given);
			} catch (error: unknown) {
				said = String(error);
			}
			expect(said, member.channel).not.toBe("");
			expect(said).not.toContain(secret);
		}
	});
});
