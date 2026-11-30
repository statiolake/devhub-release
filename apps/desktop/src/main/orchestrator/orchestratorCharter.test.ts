import { describe, expect, it } from "vitest";
import { NO_BACKGROUND_WAIT } from "./backgroundWait.js";
import {
	CHARTER_ROLES,
	charterFor,
	DEFAULT_WORKER_GUIDE,
	ORCHESTRATOR_CHARTER,
} from "./orchestratorCharter.js";
import { forkMessage, gateCheckMessage } from "./forks.js";
import { reviewGatesWords } from "./events.js";
import {
	orchestratorSkillPaths,
	withOrchestratorSkill,
} from "./orchestratorSkill.js";

/** Words that tell a session to fork or hand work to a subagent. */
const DELEGATION = [
	/サブエージェント/u,
	/subagent/iu,
	/Agent ツール/u,
	/fork する/u,
	/fork の(とき|中|要約)/u,
	/fork サブ/u,
	/fork に渡/u,
	/fork_deliveries/u,
];

const delegation = (text: string) =>
	DELEGATION.filter((pattern) => pattern.test(text)).map(String);

describe("the charter's start line", () => {
	it("passes every flag issue assign requires, --action included", () => {
		const line = /issue assign <URL> --task T [^(]*/u.exec(
			ORCHESTRATOR_CHARTER,
		)?.[0];
		expect(line).toContain("--action issue_assignment");
		expect(ORCHESTRATOR_CHARTER).toMatch(
			/issue assign には --action <id> も要る/u,
		);
	});
});

describe("the charter, by role", () => {
	it("has two roles: the leader (router and forks), and the gate checker", () => {
		expect(CHARTER_ROLES).toEqual(["fork", "gate"]);
		const text = charterFor("fork");
		expect(text).toContain("## 4. リーダーと fork");
		expect(text).toContain("## ゲートの確認 ([gate.check])");
		expect(text).toContain("## 13. モード");
		expect(text).not.toContain("scratch");
		expect(text).not.toContain("## 4. レビュー係");
		expect(ORCHESTRATOR_CHARTER).toBe(text);
	});

	it("tells forks of the master's decisions they search (never write), and has no reviewer", () => {
		const text = charterFor("fork");
		expect(text).toContain("**記憶**");
		expect(text).not.toMatch(/decisions (add|ng|revert)/u);
		expect(text).toContain("decisions search <語>");
		expect(text).not.toContain("レビュー係");
		// The fork inherits the charter: its note repeats none of it.
		const message = forkMessage({ texts: ["x"], events: [] }, "o", []);
		expect(message).not.toContain("decisions search");
		expect(message).toContain("憲章 4");
	});

	it("tells the fork role about forking", () => {
		expect(delegation(charterFor("fork")).length).toBeGreaterThan(0);
	});

	it("encourages a handler to act on other tasks and escalations, its subject a focus, not a limit", () => {
		const has = (role: Parameters<typeof charterFor>[0], words: string) =>
			charterFor(role).includes(words);
		for (const role of ["fork"] as const) {
			expect(has(role, "件はすべて平等")).toBe(true);
			expect(
				has(
					role,
					"ほかのタスクやエスカレーションも片付ける・進めるなら、それにも手を打つ",
				),
			).toBe(true);
			expect(
				has(role, "開いているエスカレーションも同じ基準で代わりに答える"),
			).toBe(true);
			expect(has(role, "escalation answer N")).toBe(true);
			expect(has(role, "マスターの代わりに答えない")).toBe(false);
			expect(has(role, "はっきり決める")).toBe(false);
			expect(has(role, "件をまたいだ手")).toBe(false);
		}
	});

	it("states the escalation policy: proxy judgement, act first, only the irreversible and completion go to the person, answers applied across, corrections learned", () => {
		for (const role of ["fork"] as const) {
			const text = charterFor(role);
			for (const words of [
				"マスターの代わりに判断する (あなたの役目)",
				"タスクをまたいだ一貫した判断",
				"中継だけは無価値",
				"取り消せることはすべて自分で決めて先に実行し",
				"**エスカレーションはメンバーが上げる**",
				"**情報が足りず判断できない** → escalation return",
				"**自分で調べない**",
				"**情報は揃い自分の推奨もあるが、自分が決めてよいか迷う**",
				"レビューを「完了」と受け入れること",
				"DevHub が起票したルールのもの (5) は、状況を解消してから答えて閉じる",
				"既定の選択肢「リトライ」",
				"decisions search <語> (マスターの答え・訂正・指示",
				"ほかの開いている件にも同じ番で当てはめる",
			])
				expect({ role, words, found: text.includes(words) }).toEqual({
					role,
					words,
					found: true,
				});
		}
		for (const role of ["fork"] as const) {
			const text = charterFor(role);
			expect(text).not.toContain("迷ったら後者");
			expect(text).not.toContain("推測せずエスカレーションを起票する");
			expect(text).not.toContain("--reversible|--irreversible");
			expect(text).not.toContain("DevHub が起票したものはマスターに残す");
		}
		expect(charterFor("fork")).toContain(
			"マスターの答えは、同じ理由が当てはまるほかの開いている件にも同じ番で当てはめる",
		);
		expect(charterFor("fork")).toContain("エージェントが止まったら理由を読み");
	});

	it("asks of every gate whether it is still right, in the gates and in the plan review", () => {
		for (const role of ["fork"] as const) {
			const text = charterFor(role);
			expect(text).toContain("計画の見直し ([timer.review_plan]) で問う");
			for (const words of [
				"ゲートを付けられるのは、タスクが blocked (レーンセットのカードがすべて blocked_lanes のレーンか closed で、blocked が 1 つ以上) か、カードがないときだけ",
				"devhub --tell sure <id>",
			])
				expect(text).toContain(words);
		}
		expect(ORCHESTRATOR_CHARTER).toContain(
			"**開いているゲートは、満たされたかではなく、まだ適切かを問う**",
		);
	});

	it("keeps the key rules in every handler's and the reviewer's", () => {
		for (const role of ["fork"] as const) {
			const text = charterFor(role);
			for (const rule of [
				NO_BACKGROUND_WAIT,
				"実作業は担当の メンバー に任せるのが既定",
				"DevHub への要望:",
				"decisions search",
				"1 タスク 1 エスカレーション",
				"回答なしに決して先へ進めない",
				"質問が開いている間は",
				"task gate wait G --note",
			])
				expect({ role, rule, found: text.includes(rule) }).toEqual({
					role,
					rule,
					found: true,
				});
		}
		for (const role of ["fork"] as const) {
			const text = charterFor(role);
			for (const rule of [
				"取り消せない・壊す・外に届く判断",
				"DevHub が起票するエスカレーション",
				"前回の処理で何も起動・キューイングされなかった",
				"[task.needs_handling[not_blocked]]",
				"--rev",
			])
				expect({ role, rule, found: text.includes(rule) }).toEqual({
					role,
					rule,
					found: true,
				});
		}
	});

	it("appends the role's charter to the system prompt", () => {
		const skill = { ...orchestratorSkillPaths("/u"), role: "fork" as const };
		const made = withOrchestratorSkill(
			{ kind: "claude" as const, args: [] },
			skill,
		);
		expect(made.args.at(-1)).toBe(charterFor("fork"));
	});

	it("guides the team setup cheapest first, completion and the lanes, in role names", () => {
		const text = charterFor("fork");
		for (const words of [
			"**ささいな仕事は メンバー 1 人で終える**",
			"agent new --task T --purpose review_light|review_deep",
			"**調査・設計・実装に分けるのは、大きいか不確かな仕事だけ**",
			"メンバー は終わったことを返答で言い、リーダーはそれを見る",
			"**完了報告 (escalation new --review) はそのメンバーが上げる**",
			"カードが blocked のレーン (blocked_lanes) にある間は作業しない",
			"カードを合うレーンに動かす",
		])
			expect({ words, found: text.includes(words) }).toEqual({
				words,
				found: true,
			});
		expect(text).not.toMatch(/review (done|verdict|require|skip)/u);
		expect(text).not.toContain("タスクリーダー");
	});

	it("puts the person's worker guide in the leader's charter, else the default", () => {
		expect(charterFor("fork")).toContain(DEFAULT_WORKER_GUIDE);
		const guide =
			"実装は通常は Sonnet、重ければ Opus。レビュー系は Codex が得意。";
		const text = charterFor("fork", guide);
		expect(text).toContain(guide);
		expect(text).not.toContain(DEFAULT_WORKER_GUIDE);
		const made = withOrchestratorSkill(
			{ kind: "claude" as const, args: [] },
			{ ...orchestratorSkillPaths("/u"), workerGuide: guide },
		);
		expect(made.args.at(-1)).toContain(guide);
	});

	it("gives the gate checker a minimal brief: met or not, no appropriateness", () => {
		const gate = charterFor("gate");
		expect(gate.length).toBeLessThan(charterFor("fork").length / 5);
		const message = gateCheckMessage({
			texts: ["[gate.check] gate=5"],
			events: [],
		});
		expect(gate).toContain("task gate pass");
		expect(gate).toContain("task gate wait");
		// The note points at the charter, repeating nothing of it.
		expect(message).toContain("ゲートの確認係");
		expect(message).not.toContain("task gate pass");
		for (const text of [gate, message]) {
			expect(text).not.toContain("まだ待つのが正しいか");
			expect(text).not.toContain("まだ適切か");
		}
		expect(gate).toContain("ゲートが適切かは判断しない");
	});

	it("asks in the plan review whether each gate is still right", () => {
		expect(charterFor("fork")).toContain(
			"**開いているゲートは、満たされたかではなく、まだ適切かを問う**",
		);
		expect(
			reviewGatesWords([{ id: 5, age: "2日", words: "Bob の承認" }]),
		).toContain("まだ待つのが正しいかを問う");
	});
});
