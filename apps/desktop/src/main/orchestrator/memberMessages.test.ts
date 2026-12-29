import { taskId, escalationId } from "../../model/orchestrationIds.js";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { devhubSkillText, memberSkillText } from "../agent/devhubSkill.js";
import { CHARTER_ROLES, charterFor } from "./orchestratorCharter.js";
import { orchestratorSkillText } from "./orchestratorSkill.js";
import {
	LEADER,
	leaderTo,
	directEnterMessage,
	directLeaveMessage,
	decidedWords,
	eventMessage,
	noProgressFact,
	returnedWords,
	systemNotice,
	spokenBy,
	MASTER,
	VAGUE_FRAMINGS,
	HEARSAY_FORMS,
	MEMBER_SPEAKERS,
} from "./memberMessages.js";
import { injected } from "../../model/injectedTexts.js";
import { memberSkillKinds } from "../../model/ruleCards.js";
import { isTestSupport } from "../../model/testSupport.testKit.js";

/** Words someone said to a worker, and who it says speaks. */
const SPOKEN: Record<string, readonly [string, string]> = {
	decided: [
		LEADER,
		spokenBy(
			LEADER,
			decidedWords(
				{ id: escalationId(3), title: "順番" },
				"先に API",
				"前と同じ",
			),
		),
	],
	agentSendByLeaderTurn: [LEADER, spokenBy(LEADER, "続けて")],
};

/** DevHub's own notices to a worker: 「システム: 」 first, the 困りごと line last. */
const NOTICES: Record<string, string> = {
	returned: systemNotice(
		returnedWords({ id: escalationId(5), title: "確認" }, "根拠がない"),
		taskId(4),
	),
	directEnter: directEnterMessage(taskId(4)),
	directLeave: directLeaveMessage(taskId(4)),
	noProgress: eventMessage(
		{ id: taskId(4), title: "完了確認" },
		noProgressFact(
			{ id: taskId(4), title: "完了確認" },
			{ name: "Review", instruction: "PR を出す" },
		),
	),
	events: eventMessage(
		{ id: taskId(4), title: "完了確認" },
		"CI が失敗しています",
	),
	limitReopen: systemNotice(
		injected("limit_reopen", { TASK: "4", TITLE: "完了確認", FROM: "worker" }),
		taskId(4),
	),
};

const PREFIX = new RegExp(
	`^(?:${MEMBER_SPEAKERS.map((one) => `${one}より`).join("|")}): `,
	"u",
);

describe("worker-bound texts", () => {
	for (const [name, [speaker, text]] of Object.entries(SPOKEN)) {
		it(`${name} starts with its role speaker`, () => {
			expect(text).toMatch(PREFIX);
			expect(text.startsWith(spokenBy(speaker, ""))).toBe(true);
		});
	}
	for (const [name, text] of Object.entries(NOTICES))
		it(`${name}, DevHub's notice, starts with 「システム: 」 and ends with the 困りごと line`, () => {
			expect(text).not.toMatch(PREFIX);
			expect(text.startsWith(injected("system_prefix"))).toBe(true);
			expect(
				text.endsWith(injected("trouble_line", { WHAT: "通知", TASK: "4" })),
			).toBe(true);
		});
	for (const [name, text] of [
		...Object.entries(SPOKEN).map(([one, [, words]]) => [one, words] as const),
		...Object.entries(NOTICES),
	])
		it(`${name} carries none of the old vague framings`, () => {
			for (const pattern of VAGUE_FRAMINGS) expect(text).not.toMatch(pattern);
		});

	it("only the master's own words are said as the master's", () => {
		// DevHub, the leader and a leader never speak in the person's name.
		expect(LEADER).not.toBe(MASTER);
		expect(
			systemNotice(
				returnedWords({ id: escalationId(1), title: "t" }, "w"),
				taskId(1),
			).startsWith(`${MASTER}より`),
		).toBe(false);
	});

	it("the guard catches the old framings", () => {
		for (const old of [
			"ユーザーからの入力: B で",
			"オーケストレーターからの指示: 続けて",
			"[DevHub] いまユーザーとの直接対話モードになりました",
			"DevHub (処理役 h-1) が人の代わりに答えました",
			"esc=1 はルーターに差し戻されました",
			"DevHub より: このタスクのメモ",
			"システム通知: CI が失敗しています",
			"マスターより: この指示どおりに進めてください:",
		])
			expect(VAGUE_FRAMINGS.some((p) => p.test(old))).toBe(true);
	});

	it("an event that can be muted says how to ask, once", () => {
		const text = eventMessage(
			{ id: taskId(4), title: "完了確認" },
			"CI が失敗しています",
			undefined,
			"ci_failing",
		);
		expect(text).toContain("--task 4 --event ci_failing");
		expect(text.match(/--event/gu)).toHaveLength(1);
	});
});

describe("the leader's words to a member of an ephemeral task", () => {
	const note = injected("ephemeral_no_background");
	const words = spokenBy(LEADER, "ログを調べて");

	it("forbid background work on a CLI that does not say when it ends, and say why", () => {
		for (const kind of ["codex", "opencode", "cursor", undefined])
			expect(leaderTo({ ephemeral: true, kind }, "ログを調べて")).toBe(
				`${words}\n\n${note}`,
			);
		expect(note).toContain("使わないでください");
		expect(note).toContain("DevHub が知ることができず");
	});

	it("say nothing of it on Claude Code, whose task waits for its background work, nor on any other task", () => {
		expect(leaderTo({ ephemeral: true, kind: "claude" }, "ログを調べて")).toBe(
			words,
		);
		expect(leaderTo({ ephemeral: false, kind: "codex" }, "ログを調べて")).toBe(
			words,
		);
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
			CHARTER_ROLES.map((role) => [
				`charter:${role}`,
				charterFor(role, "devhub"),
			]),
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
	});
	for (const [name, text] of Object.entries(texts))
		it(`${name} has no old names outside its glossary line`, () => {
			const bad = text
				.split("\n")
				.filter((line) => !GLOSSARY.test(line) && OLD_NAMES.test(line));
			expect(bad).toEqual([]);
		});
});

describe('a member\'s notification is the fact and the one next step (docs/orchestrator.md, "Who is told first")', () => {
	const task = { id: taskId(12), title: "ログイン画面の修正" };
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
		illegalWait: systemNotice(
			injected("illegal_wait", {
				TASK: "12",
				WHY: "バックグラウンドの作業を待つだけの番になっていたので、番を中断しました",
			}),
			task.id,
		),
	};

	for (const [name, text] of Object.entries(delivered))
		it(`${name}: no menu, kind catalogue or preface; the task named once; one 困りごと line`, () => {
			expect(text).not.toContain("次のどれかを選んでください");
			expect(text).not.toContain(memberSkillKinds());
			expect(text).not.toContain("devhub_bug");
			expect(text).not.toContain("システム通知");
			expect(text.match(/%12/gu)?.length ?? 0).toBeLessThanOrEqual(1);
			expect(text.match(/trouble new/gu)).toHaveLength(1);
		});

	it("is the fact and the one next step, then the 困りごと line", () => {
		expect(delivered.event).toBe(
			`システム: %12: https://github.com/o/app/pull/9 (head abc1234) の CI が失敗しています。ログで原因を確かめ、任された範囲で判断して対応してください。\n${injected("trouble_line", { WHAT: "通知", TASK: "12" })}`,
		);
		expect(delivered.gated.split("\n")).toEqual([
			"システム: (待機中: 前が未了: %3。待っている間 DevHub は催促しませんが、この件で進められることがあれば進めてください)",
			"%12: https://github.com/o/app/pull/9 (head abc1234) の CI が失敗しています。ログで原因を確かめ、任された範囲で判断して対応してください。",
			injected("trouble_line", { WHAT: "通知", TASK: "12" }),
		]);
	});

	it("no_progress says the fact, the step's instruction and the one next step", () => {
		expect(delivered.noProgress).toBe(
			`システム: %12: 作業が止まっています (工程「Review」: PR を出す)。任された範囲で次の一手を自分で決めて進めてください。\n${injected("trouble_line", { WHAT: "通知", TASK: "12" })}`,
		);
	});

	it("leaves the rest to the member's skill, said there once", () => {
		const skill = memberSkillText("devhub");
		for (const words of [
			"**DevHub の通知は事実と次の一手を述べる。**",
			"**GitHub での移動は承認ではない。**",
		])
			expect(skill.split(words)).toHaveLength(2);
	});
});

describe("DevHub states what it knows as a fact, never as hearsay", () => {
	const SRC = join(__dirname, "..", "..");
	const CLI = join(SRC, "..", "..", "..", "cli");
	/** DevHub's own sources: not tests, not what it vendors. */
	const authored = (path: string) =>
		/\.(ts|tsx|go)$/u.test(path) &&
		!isTestSupport(relative(SRC, path)) &&
		!/(_test\.go$|[\\/]protocol[\\/]|[\\/]fixtures[\\/])/u.test(path) &&
		// The list itself.
		!path.endsWith("memberMessages.ts");
	const files = [SRC, CLI].flatMap((root) =>
		readdirSync(root, { recursive: true, encoding: "utf8" })
			.map((path) => join(root, path))
			.filter(authored),
	);
	/** A line of code: a comment says what it likes. */
	const code = (line: string) => !/^\s*(\*|\/\/|\/\*)/u.test(line);

	it("in every source DevHub's texts are written in", () => {
		expect(files.length).toBeGreaterThan(500);
		const found = files.flatMap((path) =>
			readFileSync(path, "utf8")
				.split("\n")
				.flatMap((line, index) =>
					code(line) && HEARSAY_FORMS.some((form) => form.test(line))
						? [`${path}:${String(index + 1)}: ${line.trim().slice(0, 160)}`]
						: [],
				),
		);
		expect(found).toEqual([]);
	});

	it("the guard catches the forms that were removed", () => {
		for (const old of [
			"【マスターからの許可 (DevHub が代わりに伝えています)】",
			"DevHub が私の代わりにこの文面を添えています",
			"マスターは進めてよいとのことです",
			"CI は直ったそうです",
			"メンバーは終わったと言っています",
			"プロバイダがサインインしていないと応答した",
			"GitHub が見つからない・読めないと答えた (404)",
			"DevHub is asking on the person's behalf",
			"GitHub answered that it is not there",
		])
			expect(
				HEARSAY_FORMS.some((form) => form.test(old)),
				old,
			).toBe(true);
		// A quotation attributed plainly, and a condition, are not hearsay.
		for (const kept of [
			"マスターが答えた (中継は要らない): 「B で」",
			"マスターが済ませたと答えたら、担当が確かめて続ける。",
		])
			expect(
				HEARSAY_FORMS.some((form) => form.test(kept)),
				kept,
			).toBe(false);
	});
});
