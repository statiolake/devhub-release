/**
 * An answer from option numbers and words, and who is said to have given it.
 */

import { describe, expect, it } from "vitest";
import { answeredBy, partsOfLoose, questionAnswer } from "./request.js";
import type { Question } from "../../../../model/conversation.js";
import { parsePaneOrigin } from "../../../../model/paneOrigin.js";
import { question } from "../service.testKit.js";

describe("an answer from option numbers", () => {
	const questions =
		question.subject.kind === "question" ? question.subject.questions : [];

	/** What a line with no `--q` answers. */
	const loose = (
		asked: readonly Question[],
		options: readonly number[],
		text?: string,
	) => questionAnswer(asked, partsOfLoose(asked, options, text), "n");

	it("takes words where the question allows its own answer", () => {
		expect(loose(questions, [], "MySQL")).toMatchObject({
			answer: { values: { "Which database?": "MySQL" } },
			unanswered: [],
		});
	});

	it("refuses an answer it cannot give", () => {
		expect(() => loose(questions, [3])).toThrow(/選べる選択肢は 2 個です/);
		expect(() => loose(questions, [1, 2])).toThrow(/の答えは 1 つです/);
		expect(() => loose(questions, [])).toThrow(/どの質問にも答えがありません/);
	});

	it("numbers the options of several questions in order", () => {
		const two = [
			questions[0]!,
			{ ...questions[0]!, id: "Q2", header: "Q2", multiSelect: true },
		];
		expect(loose(two, [1, 3, 4])).toMatchObject({
			answer: {
				values: { "Which database?": "Postgres", Q2: ["Postgres", "SQLite"] },
			},
		});
		// One no option is of is left unanswered, and said.
		expect(loose(two, [3])).toMatchObject({
			answer: { values: { Q2: ["Postgres"] } },
			unanswered: ['質問 1 ("Database")'],
		});
		// Words are of one of them: which, only --q says.
		expect(() => loose(two, [1, 3], "why")).toThrow(
			/--text がどの質問への言葉か分かりません.*--q/u,
		);
	});

	it("says an answer from a terminal of the person's as one of no Agent", () => {
		expect(
			answeredBy(parsePaneOrigin("local\tw1\tnone"), {
				workspaces: () => [],
			}),
		).toBe("devhub CLI で エージェントでないターミナル が回答");
	});
});
