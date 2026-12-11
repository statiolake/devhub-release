import { describe, expect, it } from "vitest";
import { devhubSkillText, memberSkillText } from "../agent/devhubSkill.js";
import { CHARTER_ROLES, charterFor } from "./orchestratorCharter.js";
import { orchestratorSkillText } from "./orchestratorSkill.js";
import {
	answererOf,
	LEADER,
	directEnterMessage,
	directLeaveMessage,
	planFirstMessage,
	decidedMessage,
	eventMessage,
	noProgressFact,
	limitResumeMessage,
	reopenMessage,
	returnedMessage,
	SYSTEM_NOTICE,
	spoken,
	MASTER,
	VAGUE_FRAMINGS,
	MEMBER_SPEAKERS,
} from "./memberMessages.js";
import { injected } from "../../model/injectedTexts.js";
import { memberSkillKinds } from "../../model/ruleCards.js";

/** Every text DevHub itself puts into a worker's conversation, and who it says speaks. */
const WORKER_BOUND: Record<string, readonly [string, string]> = {
	directEnter: [SYSTEM_NOTICE, directEnterMessage()],
	directLeave: [SYSTEM_NOTICE, directLeaveMessage()],
	planFirst: [SYSTEM_NOTICE, planFirstMessage()],
	noProgress: [
		SYSTEM_NOTICE,
		eventMessage(
			{ id: 4, title: "完了確認" },
			noProgressFact(
				{ id: 4, title: "完了確認" },
				{ name: "Review", instruction: "PR を出す" },
			),
		),
	],
	events: [
		SYSTEM_NOTICE,
		eventMessage({ id: 4, title: "完了確認" }, "CI が失敗しています"),
	],
	decidedByRouter: [
		LEADER,
		decidedMessage(answererOf("router"), 3, "順番", "先に API", "前と同じ"),
	],
	decidedByLeaderTurn: [
		LEADER,
		decidedMessage(answererOf("handler"), 3, "順番", "先に API", "前と同じ"),
	],
	returned: [LEADER, returnedMessage(5, "確認", "根拠がない")],
	agentSendByLeaderTurn: [LEADER, spoken(LEADER, "続けて")],
	limitResume: [
		SYSTEM_NOTICE,
		limitResumeMessage({ id: 4, title: "完了確認" }, "codex"),
	],
	limitReopen: [
		SYSTEM_NOTICE,
		reopenMessage({ id: 4, title: "完了確認" }, "worker"),
	],
};

const PREFIX = new RegExp(
	`^(?:${MEMBER_SPEAKERS.map((one) => (one === SYSTEM_NOTICE ? one : `${one}より`)).join("|")}): `,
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
		expect(MEMBER_SPEAKERS).not.toContain("タスクリーダー");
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

describe('a member\'s notification is the fact alone (docs/orchestrator.md, "Who is told first")', () => {
	const task = { id: 12, title: "ログイン画面の修正" };
	const ci = injected("event_ci_failing", {
		PR: "https://github.com/o/app/pull/9 (head abc1234)",
		URL: "https://github.com/o/app/pull/9",
	});
	const delivered = {
		event: eventMessage(task, ci),
		gated: eventMessage(task, ci, "前が未了: %3"),
		noProgress: eventMessage(
			task,
			noProgressFact(task, { name: "Review", instruction: "PR を出す" }),
		),
		illegalWait: spoken(
			SYSTEM_NOTICE,
			injected("illegal_wait", {
				TASK: "12",
				VERDICT: "BACKGROUND",
				STOPPED: "バックグラウンド「npm run dev」",
			}),
		),
	};

	for (const [name, text] of Object.entries(delivered))
		it(`${name}: no menu, kind catalogue, bug paragraph or second header; the task named once`, () => {
			expect(text).not.toContain("次のどれかを選んでください");
			expect(text).not.toContain(memberSkillKinds());
			expect(text).not.toContain("devhub_bug");
			expect(text).not.toContain("バックグラウンドのタスク (開発サーバー");
			expect(text.match(/システム通知/gu)).toHaveLength(1);
			expect(text.match(/%12/gu)?.length ?? 0).toBeLessThanOrEqual(1);
		});

	it("is one line: the fact as read, with where it was read", () => {
		expect(delivered.event).toBe(
			"システム通知: %12「ログイン画面の修正」: CI が失敗しています: https://github.com/o/app/pull/9 (head abc1234)",
		);
		expect(delivered.gated.split("\n")).toEqual([
			"システム通知: (まだ番ではありません: 前が未了: %3)",
			"%12「ログイン画面の修正」: CI が失敗しています: https://github.com/o/app/pull/9 (head abc1234)",
		]);
	});

	it("no_progress says the fact and the step's instruction, not what to do (the nag's three ways are gone)", () => {
		expect(delivered.noProgress).toBe(
			"システム通知: %12「ログイン画面の修正」: 止まっています (工程「Review」: PR を出す)。前のターンから何も変わっていません。",
		);
		for (const text of Object.values(delivered).slice(0, 3)) {
			expect(text).not.toContain("escalation new");
			expect(text).not.toContain("task done");
			expect(text).not.toContain("してください");
		}
	});

	it("leaves what to do to the member's skill, said there once", () => {
		const skill = memberSkillText("devhub");
		for (const words of [
			"**システム通知は DevHub が見ている事実を述べる。**",
			"**A move on GitHub is never approval.**",
			"**Plan first (plan_first)**",
			"**DevHub の不具合・足りない機能は不具合報告で上げる**",
		])
			expect(skill.split(words)).toHaveLength(2);
	});
});
