import { describe, expect, it } from "vitest";
import { devhubSkillText } from "../agent/devhubSkill.js";
import { CHARTER_ROLES, charterFor } from "./orchestratorCharter.js";
import { orchestratorSkillText } from "./orchestratorSkill.js";
import {
	answererOf,
	LEADER,
	directEnterMessage,
	directLeaveMessage,
	decidedMessage,
	missingEscalationMessage,
	recommendationTakenMessage,
	returnedMessage,
	reviewCommentMessage,
	reviewSubmittedMessage,
	SYSTEM_NOTICE,
	spoken,
	MASTER,
	VAGUE_FRAMINGS,
	WORKER_SPEAKERS,
	wordsAnswerMessage,
} from "./workerMessages.js";

const REVIEW_COMMENT = {
	id: 1,
	path: "src/a.ts",
	side: "new",
	start: 3,
	end: 4,
	quote: "+const a = 1;\n+const b = 2;",
	body: "名前を変える",
	kind: "comment",
	state: "pending",
} as const;

/** Every text DevHub itself puts into a worker's conversation, and who it says speaks. */
const WORKER_BOUND: Record<string, readonly [string, string]> = {
	directEnter: [SYSTEM_NOTICE, directEnterMessage()],
	directLeave: [SYSTEM_NOTICE, directLeaveMessage()],
	missingEscalation: [
		SYSTEM_NOTICE,
		missingEscalationMessage({ id: 4, title: "完了確認" }),
	],
	recommendationTaken: [
		MASTER,
		recommendationTakenMessage(1, "移行", "A にする", "PR を閉じた"),
	],
	wordsAnswer: [MASTER, wordsAnswerMessage(2, "名前", "B で", "(b)")],
	decidedByRouter: [
		LEADER,
		decidedMessage(
			answererOf("router"),
			3,
			"順番",
			"先に API",
			"前と同じ",
			undefined,
		),
	],
	decidedByHandler: [
		LEADER,
		decidedMessage(
			answererOf("handler"),
			3,
			"順番",
			"先に API",
			"前と同じ",
			"済み",
		),
	],
	returned: [LEADER, returnedMessage(5, "確認", "根拠がない")],
	reviewComment: [MASTER, reviewCommentMessage("/w", REVIEW_COMMENT)],
	reviewQuestion: [
		MASTER,
		reviewCommentMessage("/w", { ...REVIEW_COMMENT, kind: "question" }),
	],
	reviewSubmitted: [
		MASTER,
		reviewSubmittedMessage("/w", "全体に良い", [REVIEW_COMMENT]),
	],
	agentSendByHandler: [LEADER, spoken(LEADER, "続けて")],
};

const PREFIX = new RegExp(
	`^(?:${WORKER_SPEAKERS.map((one) => (one === SYSTEM_NOTICE ? one : `${one}より`)).join("|")}): `,
	"u",
);

describe("worker-bound texts", () => {
	for (const [name, [speaker, text]] of Object.entries(WORKER_BOUND)) {
		it(`${name} starts with its role speaker`, () => {
			expect(text).toMatch(PREFIX);
			expect(text.startsWith(spoken(speaker as never, ""))).toBe(true);
		});
		it(`${name} carries none of the old vague framings`, () => {
			for (const pattern of VAGUE_FRAMINGS) expect(text).not.toMatch(pattern);
		});
	}

	it("only the master's own words are said as the master's", () => {
		// DevHub, the leader and a leader never speak in the person's name.
		for (const kind of ["router", "handler"] as const)
			expect(answererOf(kind)).not.toBe(MASTER);
		expect(returnedMessage(1, "t", "w").startsWith(`${MASTER}より`)).toBe(
			false,
		);
	});

	it("the guard catches the old framings", () => {
		for (const old of [
			"ユーザーからの入力: B で",
			"オーケストレーターからの指示: 続けて",
			"[DevHub] いまユーザーとの直接対話モードになりました",
			"DevHub (処理役 h-1) が人の代わりに答えました",
			"esc=1 はルーターに差し戻されました",
			"DevHub より: このタスクのメモ",
		])
			expect(VAGUE_FRAMINGS.some((p) => p.test(old))).toBe(true);
	});
});

describe("model-facing prose calls everyone by role", () => {
	/** Words for the people and sessions that the role names replace. */
	const OLD_NAMES =
		/(?<![他本個一二])人の|ユーザー|処理役|ルーター|オーケストレーター/u;
	/** The one line that defines the mapping. */
	const GLOSSARY = /マスター=人/u;
	const texts: Record<string, string> = {
		...Object.fromEntries(
			CHARTER_ROLES.map((role) => [`charter:${role}`, charterFor(role)]),
		),
		orchestratorSkill: orchestratorSkillText("devhub"),
		devhubSkill: devhubSkillText("devhub"),
	};
	for (const [name, text] of Object.entries(texts))
		it(`${name} calls no one タスクリーダー: every fork is リーダー`, () => {
			expect(text).not.toContain("タスクリーダー");
		});
	it("says every orchestrator-side speaker is リーダー", () => {
		expect(WORKER_SPEAKERS).not.toContain("タスクリーダー");
		expect(answererOf("handler")).toBe(LEADER);
	});
	for (const [name, text] of Object.entries(texts))
		it(`${name} has no old names outside its glossary line`, () => {
			const bad = text
				.split("\n")
				.filter((line) => !GLOSSARY.test(line) && OLD_NAMES.test(line));
			expect(bad).toEqual([]);
		});
});
