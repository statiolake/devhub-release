import { describe, expect, it } from "vitest";
import { NO_BACKGROUND_WAIT } from "./backgroundWait.js";
import {
	CHARTER_ROLES,
	charterFor,
	charterRole,
	ORCHESTRATOR_CHARTER,
} from "./orchestratorCharter.js";
import { scratchMessage } from "./forks.js";
import { reviewMessage } from "./reviews.js";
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

describe("the charter, by role", () => {
	it("gives each role its own sections", () => {
		const has = (role: Parameters<typeof charterFor>[0], heading: string) =>
			charterFor(role).includes(heading);
		expect(has("fork", "## 4. リーダーと fork")).toBe(true);
		expect(has("router", '## 4. リーダー (delivery = "scratch")')).toBe(true);
		expect(has("reviewer", "## 4. レビュー係")).toBe(true);
		expect(has("scratch", "## 4. タスクリーダー (scratch)")).toBe(true);
		expect(has("gate", "## ゲートの確認 ([gate.check])")).toBe(true);
		for (const role of ["router", "reviewer", "scratch", "gate"] as const)
			expect(has(role, "## 4. リーダーと fork")).toBe(false);
		for (const role of ["fork", "router", "scratch", "gate"] as const)
			expect(has(role, "## 4. レビュー係")).toBe(false);
		expect(has("scratch", "## 13. モード")).toBe(false);
		expect(has("gate", "## 9. 計画")).toBe(false);
		expect(has("gate", "## 7. 不変条件")).toBe(false);
		expect(charterFor("gate").length).toBeLessThan(
			charterFor("scratch").length / 3,
		);
		expect(ORCHESTRATOR_CHARTER).toBe(charterFor("fork"));
	});

	it("tells only the fork role about forking or subagents", () => {
		expect(delegation(charterFor("fork")).length).toBeGreaterThan(0);
		for (const role of ["router", "reviewer", "scratch", "gate"] as const)
			expect({ role, found: delegation(charterFor(role)) }).toEqual({
				role,
				found: [],
			});
		const delivery = { texts: ["[gate.check] …"], events: [] };
		expect(delegation(scratchMessage(delivery, "o"))).toEqual([]);
		expect(delegation(reviewMessage([]))).toEqual([]);
	});

	it("encourages a handler to act on other tasks and escalations, its subject a focus, not a limit", () => {
		const has = (role: Parameters<typeof charterFor>[0], words: string) =>
			charterFor(role).includes(words);
		for (const role of ["fork", "scratch"] as const) {
			expect(has(role, "件はすべて平等")).toBe(true);
			expect(
				has(
					role,
					"ほかのタスクやエスカレーションも片付ける・進めるなら、それにも手を打つ",
				),
			).toBe(true);
			expect(has(role, "開いているエスカレーションは代わりに答える")).toBe(
				true,
			);
			expect(has(role, "escalation answer <N>")).toBe(true);
			expect(has(role, "マスターの代わりに答えない")).toBe(false);
			expect(has(role, "はっきり決める")).toBe(false);
			expect(has(role, "件をまたいだ手")).toBe(false);
		}
	});

	it("states the escalation policy: proxy judgement, act first, only the irreversible and completion go to the person, answers applied across, corrections learned", () => {
		for (const role of ["fork", "router", "scratch", "gate"] as const) {
			const text = charterFor(role);
			for (const words of [
				"マスターの代わりに判断する (あなたの役目)",
				"タスクをまたいだ一貫した判断",
				"中継は無価値",
				"取り消せることはすべて自分で決めて先に実行し",
				"取り返しのつかない判断 (--irreversible) と完了の確認 (--review) だけ",
				"レビューを「完了」と受け入れること",
				"同じ番で差し戻して担当に直させる",
				"DevHub が起票したルールのもの (梯子の最後・直接会話・管理外し・期限) も、状況を解消してから答えて閉じる",
				"--kind person.correction",
				"いま開いているほかのレビュー・エスカレーションにも同じ番で当てはめる",
			])
				expect({ role, words, found: text.includes(words) }).toEqual({
					role,
					words,
					found: true,
				});
		}
		for (const role of CHARTER_ROLES) {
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
		for (const role of CHARTER_ROLES) {
			const text = charterFor(role);
			expect(text).toContain("**ゲートはいつも見直す**");
			expect(text).toContain("まだ待つのが正しいか");
			if (role !== "gate")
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
		for (const role of CHARTER_ROLES) {
			const text = charterFor(role);
			for (const rule of [
				NO_BACKGROUND_WAIT,
				"実作業は担当の メンバー に任せるのが既定",
				"DevHub への要望:",
				"decisions search",
				"decisions add",
				"1 問 1 エスカレーション",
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
		for (const role of ["fork", "router", "reviewer", "scratch"] as const) {
			const text = charterFor(role);
			for (const rule of [
				"取り消せない・壊す・外に届く判断",
				"--recommend",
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

	it("picks the role from the settings and the delivery", () => {
		const fork = { delivery: "fork" as const, review: "on" };
		const scratch = { delivery: "scratch" as const, review: "off" };
		const review = { delivery: "scratch" as const, review: "on" };
		expect(charterRole(fork, { kind: "router" })).toBe("fork");
		expect(charterRole(scratch, { kind: "router" })).toBe("router");
		expect(charterRole(review, { kind: "router" })).toBe("reviewer");
		expect(charterRole(fork, { kind: "fork" })).toBe("fork");
		expect(
			charterRole(review, { kind: "scratch", types: ["gate.check"] }),
		).toBe("gate");
		expect(
			charterRole(review, {
				kind: "scratch",
				types: ["gate.check", "task.needs_handling"],
			}),
		).toBe("scratch");
		expect(charterRole(review, { kind: "scratch", types: [] })).toBe("scratch");
	});

	it("appends the role's charter to the system prompt", () => {
		const skill = { ...orchestratorSkillPaths("/u"), role: "gate" as const };
		const made = withOrchestratorSkill(
			{ kind: "claude" as const, args: [] },
			skill,
		);
		expect(made.args.at(-1)).toBe(charterFor("gate"));
	});
});
