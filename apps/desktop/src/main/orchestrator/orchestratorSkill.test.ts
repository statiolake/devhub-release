import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseTellArguments } from "../cli/tell/command.js";
import { GUI_AGENT_INSTRUCTIONS } from "../agent/conversation/linkInstructions.js";
import {
	codexDevhubInstructions,
	codexGuiInstructions,
	devhubSkillPaths,
	withDevhubSkill,
} from "../agent/devhubSkill.js";
import { EVENT_TYPES, eventLine } from "./events.js";
import { ORCHESTRATOR_CHARTER } from "./orchestratorCharter.js";
import {
	codexOrchestratorInstructions,
	isOrchestratorAgent,
	orchestratorSkillAnswer,
	orchestratorSkillPaths,
	orchestratorSkillText,
	withOrchestratorSkill,
	writeOrchestratorSkill,
} from "./orchestratorSkill.js";

const userData = "/Users/d/Library/Application Support/DevHub";
const devhub = devhubSkillPaths(userData);
const skill = orchestratorSkillPaths(userData);

describe("the /devhub-orchestrator skill", () => {
	let scratch: string | undefined;
	afterEach(() => {
		if (scratch) rmSync(scratch, { recursive: true, force: true });
	});

	it("lives in DevHub's own directory, apart from /devhub's", () => {
		expect(skill).toEqual({
			root: `${userData}/devhub/orchestrator-skill`,
			skillFile: `${userData}/devhub/orchestrator-skill/.claude/skills/devhub-orchestrator/SKILL.md`,
		});
		expect(skill.root).not.toBe(devhub.root);
	});

	it("is written on every start, and is what skill --orchestrator prints", () => {
		scratch = mkdtempSync(join(tmpdir(), "dh-orch-skill-"));
		const paths = orchestratorSkillPaths(scratch);
		const cli = devhubSkillPaths(scratch).cli;
		writeOrchestratorSkill(paths, cli);
		writeOrchestratorSkill(paths, cli);
		const written = readFileSync(paths.skillFile, "utf8");
		expect(written).toBe(orchestratorSkillText(cli));
		expect(orchestratorSkillAnswer(scratch)).toEqual({
			text: written,
			cli,
			skillFile: paths.skillFile,
		});
	});

	it("gives the orchestrator's Claude a second --add-dir, after /devhub's, and DevHub's charter, once", () => {
		const profile = { kind: "claude" as const, args: ["--model", "opus"] };
		const both = withOrchestratorSkill(withDevhubSkill(profile, devhub), skill);
		expect(both.args).toEqual([
			"--model",
			"opus",
			`--add-dir=${devhub.root}`,
			`--add-dir=${skill.root}`,
			"--append-system-prompt",
			ORCHESTRATOR_CHARTER,
		]);
		expect(withOrchestratorSkill(both, skill)).toBe(both);
	});

	it("keeps the profile's own appended prompt, before the charter", () => {
		for (const args of [
			["--append-system-prompt", "日本語で"],
			["--append-system-prompt=日本語で"],
		]) {
			const made = withOrchestratorSkill(
				{ kind: "claude" as const, args },
				skill,
			);
			expect(made.args).toEqual([
				`--add-dir=${skill.root}`,
				"--append-system-prompt",
				`日本語で\n\n${ORCHESTRATOR_CHARTER}`,
			]);
		}
	});

	it("states DevHub's charter: the role, no hands-on work, the router, the invariant, the conventions", () => {
		for (const word of [
			"close / merge まで進める",
			"実作業を一切しない",
			"振り分けのためだけ",
			'subagent_type: "fork"',
			"通常のサブエージェント",
			"decisions.md",
			"タスク",
			"devhub --tell --json status",
			"[task.needs_handling[not_blocked]]",
			"not_blocked",
			"ci_failing",
			"unresolved_comments",
			"links_closed",
			"gate_overdue",
			"[agent.untasked]",
			"[item.unowned]",
			"前回の処理で何も起動・キューイングされなかった",
			"DevHub が起票するエスカレーション",
			"この判断が他の開いているエスカレーションにも当てはまらないか確認し",
			"既存のタスクへの指示として統合できるなら",
			"**通知 (一度だけ)**",
			"**状態 (始まったときに一度)**",
			"(両方: 始まりの行は原因を言う)",
			"再送はない",
			"task order",
			"max_running",
			"回答待ちのタスクは枠を取らない",
			"処理待ちとして DevHub が預かる",
			"task unqueue T",
			"「今は扱わない」は忘れる元なので選べない",
			"Issue に起票させて",
			"escalation new --task T --agent A",
			"PR があれば必ずその URL をここに書く",
			"auto_off",
			"DevHub はエスカレーションを自動で閉じない",
			"DevHub への要望:",
			"「解決: …」",
			"[gate.check]",
			"[timer.review_plan]",
			"--rev",
			"DevHub は取り下げない",
			"前提が変わっていた",
			"task gate wait G --note",
			"毎回必ずする",
			"「計画: 変更なし — <短い理由>」",
			"それだけで読めるように書かれている",
			"--managed",
			"agent new --task T",
			"task link",
			"task done",
			"task edit T --memo",
			"agent resume task=T",
			"parent=",
			"決して承認しない",
			"回答を書かない",
			"focus は頼まれたときだけ",
			"saving_threshold",
			// The person reads the board, not the chat: one question each, waited for.
			"チャットを**読まない**",
			"1 問 1 エスカレーション",
			"回答なしに決して先へ進めない",
			"期限や時刻を理由に進めない",
			"追加の質問は新しいエスカレーション",
			"## 決めてほしいこと",
			"## 人に聞く理由",
			"## 確認方法",
			"起こす前にタイトルを見直す",
			"--link URL=説明",
			"--attach",
			"attachment add",
			"悪い例",
			"良い例",
			// What it decides itself, and what it asks: the two kinds.
			"取り消せる判断",
			"人の過去の判断に沿って決める",
			"決めたこと:",
			// A deliverable ends in a review: a real question, answered alone.
			"レビューのエスカレーション",
			"--review",
			"この成果物で完了としてよいか",
			"直してほしい",
			"新しいレビューのエスカレーション",
			"既知の制限",
			"成果物のないタスク",
			"取り消せない・壊す・外に届く判断",
			"force-push",
			"人へのメッセージ",
			"お金がかかること",
			// Each one answerable alone: no pointing at what the reader never saw.
			"1 つのエスカレーションだけで答えられる",
			"選択肢とそれぞれを選ぶと何が起きるか",
			"前回の件",
			"人には過去の質問と回答は見えない",
		])
			expect({ word, found: ORCHESTRATOR_CHARTER.includes(word) }).toEqual({
				word,
				found: true,
			});
		// The guide to make-progress leaves it to the charter.
		expect(orchestratorSkillText(devhub.cli)).not.toContain("心構え");
	});

	it("leaves an ordinary agent's argv and Codex instructions as /devhub has them", () => {
		const claude = { kind: "claude" as const, args: [] };
		const ordinary = withOrchestratorSkill(
			withDevhubSkill(claude, devhub),
			undefined,
		);
		expect(ordinary.args).toEqual([`--add-dir=${devhub.root}`]);
		expect(ordinary.args.join(" ")).not.toContain("orchestrator-skill");
		const codex = { kind: "codex" as const, args: ["app-server"] };
		expect(withOrchestratorSkill(codex, skill)).toBe(codex);
		expect(codexGuiInstructions(devhub)).toBe(
			`${codexDevhubInstructions(devhub)}\n\n${GUI_AGENT_INSTRUCTIONS}`,
		);
		expect(codexGuiInstructions(devhub)).not.toContain(skill.skillFile);
	});

	it("points the orchestrator's Codex thread at the same file", () => {
		const text = codexGuiInstructions(devhub, [
			codexOrchestratorInstructions(skill),
		]);
		expect(text).toBe(
			[
				codexDevhubInstructions(devhub),
				codexOrchestratorInstructions(skill),
				GUI_AGENT_INSTRUCTIONS,
			].join("\n\n"),
		);
		expect(codexOrchestratorInstructions(skill)).toContain(skill.skillFile);
		expect(
			codexOrchestratorInstructions(skill).startsWith(ORCHESTRATOR_CHARTER),
		).toBe(true);
		expect(codexOrchestratorInstructions(skill)).toContain(
			"/devhub-orchestrator",
		);
	});

	it("is the orchestrator's only: the assigned agent, or the one orchestrator start is making", () => {
		const agents = new Map([["ws-orch", ["old", "new"]]]);
		const agentsIn = (id: string) => agents.get(id) ?? [];
		// Nobody is the orchestrator: nobody gets it.
		for (const id of ["old", "new", "other"])
			expect(
				isOrchestratorAgent(id, {
					assigned: undefined,
					starting: undefined,
					agentsIn,
				}),
			).toBe(false);
		// The assigned one, on every restart and thread start.
		expect(
			isOrchestratorAgent("orch", {
				assigned: "orch",
				starting: undefined,
				agentsIn,
			}),
		).toBe(true);
		expect(
			isOrchestratorAgent("other", {
				assigned: "orch",
				starting: undefined,
				agentsIn,
			}),
		).toBe(false);
		// While starting: the new agent in its workspace, not the ones already there.
		const starting = { workspaceId: "ws-orch", before: new Set(["old"]) };
		expect(
			isOrchestratorAgent("new", { assigned: undefined, starting, agentsIn }),
		).toBe(true);
		expect(
			isOrchestratorAgent("old", { assigned: undefined, starting, agentsIn }),
		).toBe(false);
		expect(
			isOrchestratorAgent("elsewhere", {
				assigned: undefined,
				starting,
				agentsIn,
			}),
		).toBe(false);
	});

	it("is a skill named devhub-orchestrator that runs this DevHub's launcher", () => {
		const text = orchestratorSkillText(devhub.cli);
		expect(
			text.startsWith("---\nname: devhub-orchestrator\ndescription: "),
		).toBe(true);
		expect(text).toContain(`"${devhub.cli}"`);
		expect(text).not.toContain("\\`");
	});

	it("covers the tasks' statuses, the event types, the interview and the settings it hands over", () => {
		const text = orchestratorSkillText(devhub.cli);
		for (const word of [
			"回答待ち",
			"処理中",
			"待機",
			"task gate new --before",
			"--by",
			"task plan",
			"--deadline",
			"--scope",
			"--recommend",
			"escalation new --task",
			"escalation withdraw",
			"{EVENT}",
			"{EVENT_JSON}",
			"devhub.init",
			"human.answered",
			"task.needs_handling",
			"task.needs_handling",
			"task.needs_handling",
			"agent.untasked",
			"item.unowned",
			"task.needs_handling",
			"human.new_request",
			"--json status",
			"task order",
			"max_running",
			"auto_off",
			"task gate wait G",
			"timer.review_plan",
			"gate.check",
			"timer.review_plan",
			"別の fork が処理する",
			"pr=",
			"fork",
			"timer.elapsed",
			"custom.",
			"orchestrator events",
			"event_prompt",
			"init_prompt",
			"settings.toml は書かない",
			"ヒアリング",
			"decisions.md",
			"背景",
			"人に聞く理由",
			"attachment add",
			"--attach",
			"回答後に起きること",
			"AGENTS.md",
			"name: make-progress",
		])
			expect({ word, found: text.includes(word) }).toEqual({
				word,
				found: true,
			});
	});
});

describe("planning every task: a DAG, real dependencies over dates", () => {
	it("the charter and the skill say to place every task in the plan, wait on edges and gates with a satisfier, and on a date only when it is one", () => {
		const skill = orchestratorSkillText("devhub");
		for (const text of [ORCHESTRATOR_CHARTER, skill]) {
			expect(text).toContain("DAG");
			expect(text).toMatch(/段階のある仕事はタスクに分けて辺でつなぐ/u);
			expect(text).toContain("task gate new --before");
			expect(text).toContain("日付はなるべく使わない");
			expect(text).toContain("ポーリング");
			expect(text).toMatch(/--by.*必須/u);
			expect(text).toMatch(/作れない|断る/u);
			expect(text).toContain("task.needs_handling");
			expect(text).toContain("--rev");
			// A merge conflict is an ordinary task between the two.
			expect(text).toContain("--after A --before B");
			expect(text).not.toContain("task conflict");
			expect(text).not.toContain("--integrates");
			// Nothing is said twice, and no retired type is named.
			expect(text).not.toContain("needs_action");
			expect(text).not.toContain("escalation_withdrawn");
			expect(text).not.toContain("task.integration");
			for (const retired of [
				"task.runnable",
				"task.obsolete",
				"plan.unplaced",
				"plan.behind",
				"plan.scope_conflict",
				"escalation.stale",
				"usage.threshold",
				"usage_thresholds",
				"state ack",
				"max_open_escalations",
			])
				expect({ retired, found: text.includes(retired) }).toEqual({
					retired,
					found: false,
				});
			expect(text).not.toContain("再通知");
			expect(text).toContain("--recommend");
			expect(text).toContain("--after esc=X");
			// Items are waited on by any change, never one outcome.
			expect(text).toContain("changed:");
			for (const gone of ["issue-closed:", "pr-merged:", "pr-approved:"])
				expect({ gone, found: text.includes(gone) }).toEqual({
					gone,
					found: false,
				});
			// No manual status, no --until on a task.
			expect(text).not.toContain("task status");
			expect(text).not.toContain("--check-at");
			expect(text).not.toContain("task-done");
		}
		expect(ORCHESTRATOR_CHARTER).toContain(
			"状態は計画とキューから決まり、手で付けない",
		);
		expect(ORCHESTRATOR_CHARTER).toContain("待っている側ではなくそこを動かす");
		expect(ORCHESTRATOR_CHARTER).toContain(
			"安全な推奨がないなら、その質問はまだ早い",
		);
	});
});

describe("the /devhub-orchestrator skill's event table", () => {
	const text = orchestratorSkillText("/x/devhub");

	it("names every event type DevHub sends", () => {
		for (const type of EVENT_TYPES)
			expect({ type, found: text.includes(`\`${type}\``) }).toEqual({
				type,
				found: true,
			});
	});

	it("names no type DevHub does not send", () => {
		const named = [
			...text.matchAll(
				/`((?:github|workspace|agent|timer|usage|task)\.[a-z_]+)`/gu,
			),
		].map((match) => match[1]!);
		expect(named.length).toBeGreaterThanOrEqual(2);
		for (const type of named)
			expect({
				type,
				known: (EVENT_TYPES as readonly string[]).includes(type),
			}).toEqual({ type, known: true });
	});

	it("shows lines in the format DevHub writes them", () => {
		const item = { repo: "acme/app", number: 9 };
		// The subject as DevHub writes it; what follows is its detail.
		for (const event of [
			{
				type: "item.unowned",
				subject: { kind: "issue", item: { ...item, number: 200 } },
				breach: { clause: "unowned" },
			},
			{
				type: "task.needs_handling",
				subject: { kind: "task", task: { id: 7, title: "ログイン修正" } },
				ws: "login-fix",
				breach: { clause: "needs_handling", reasons: ["not_blocked"] },
			},
			{
				type: "agent.untasked",
				subject: { kind: "agent", agent: { id: "c3d4e5f6", name: "調査" } },
				ws: "docs",
				breach: { clause: "untasked" },
			},
		] as const)
			expect(text).toContain(`${eventLine(event, 0).split(" — ")[0]!} — `);
	});
});

/** A command line split as a shell would: words, and "quoted words". */
function shellWords(line: string): string[] {
	const words: string[] = [];
	for (const match of line.matchAll(/"([^"]*)"|(\S+)/gu))
		words.push(match[1] ?? match[2]!);
	return words;
}

describe("the /devhub-orchestrator skill's examples", () => {
	const examples = orchestratorSkillText("/x/devhub")
		.split("\n")
		.filter((line) => /^ {4,}devhub --tell /u.test(line))
		.map((line) =>
			line
				.replace(/\s+# .*$/u, "")
				.replace(/\[[^\]]*\]/gu, "")
				.trim(),
		);

	it("are there", () => {
		expect(examples.length).toBeGreaterThan(20);
	});

	it("are every one a command --tell takes", () => {
		for (const example of examples) {
			const parsed = parseTellArguments(
				shellWords(example).slice("devhub --tell".split(" ").length),
			);
			expect({
				example,
				kind: parsed.kind,
				...(parsed.kind === "invalid" ? { message: parsed.message } : {}),
			}).toEqual({ example, kind: "tell" });
		}
	});
});
