import { describe, expect, it } from "vitest";
import { devhubSkillText } from "../agent/devhubSkill.js";
import { CHARTER_ROLES, charterFor } from "./orchestratorCharter.js";
import { orchestratorSkillText } from "./orchestratorSkill.js";
import {
	answererOf,
	completionRejectedMessage,
	LEADER,
	DIRECT_ENTER,
	DIRECT_LEAVE,
	decidedMessage,
	memoAppended,
	recommendationTakenMessage,
	returnedMessage,
	SYSTEM_NOTICE,
	spoken,
	TASK_LEADER,
	MASTER,
	VAGUE_FRAMINGS,
	WORKER_SPEAKERS,
	wordsAnswerMessage,
} from "./workerMessages.js";

/** Every text DevHub itself puts into a worker's conversation, and who it says speaks. */
const WORKER_BOUND: Record<string, readonly [string, string]> = {
	DIRECT_ENTER: [SYSTEM_NOTICE, DIRECT_ENTER],
	DIRECT_LEAVE: [SYSTEM_NOTICE, DIRECT_LEAVE],
	recommendationTaken: [
		MASTER,
		recommendationTakenMessage(1, "移行", "A にする", "PR を閉じた"),
	],
	wordsAnswer: [MASTER, wordsAnswerMessage(2, "名前", "B で", "(b)")],
	completionRejected: [
		MASTER,
		completionRejectedMessage(4, "完了確認", "エラー文を日本語に"),
	],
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
		TASK_LEADER,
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
	agentSendByHandler: [
		TASK_LEADER,
		spoken(
			TASK_LEADER,
			memoAppended(
				"続けて",
				{ id: 6, title: "ログイン" },
				"11/26 10:00",
				"次は E2E",
			),
		),
	],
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
		// DevHub, the leader and a task leader never speak in the person's name.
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
		it(`${name} has no old names outside its glossary line`, () => {
			const bad = text
				.split("\n")
				.filter((line) => !GLOSSARY.test(line) && OLD_NAMES.test(line));
			expect(bad).toEqual([]);
		});
});
