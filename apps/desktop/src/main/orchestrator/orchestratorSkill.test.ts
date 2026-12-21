import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { guiAgentInstructions } from "../agent/conversation/linkInstructions.js";
import {
	codexDevhubInstructions,
	codexGuiInstructions,
	devhubSkillPaths,
	withDevhubSkill,
} from "../agent/devhubSkill.js";
import { charterFor } from "./orchestratorCharter.js";
import {
	charterDirectory,
	codexOrchestratorInstructions,
	isOrchestratorAgent,
	orchestratorSkillAnswer,
	orchestratorSkillPaths,
	orchestratorSkillText,
	orchestratorLaunchSkill,
	sweepCharters,
	withOrchestratorSkill,
	writeCharter,
	writeOrchestratorSkill,
} from "./orchestratorSkill.js";

const userData = "/Users/d/Library/Application Support/DevHub";
const devhub = devhubSkillPaths(userData);
const skill = orchestratorSkillPaths(userData);
/** The fork's charter, naming the launcher `/devhub` names. */
const ORCHESTRATOR_CHARTER = charterFor("fork", devhub.cli);
/** The skill as a launch takes it, writing its charters into a scratch directory. */
const charters = mkdtempSync(join(tmpdir(), "dh-orch-charters-"));
const launch = { ...skill, charterDirectory: charters };
const charterOf = (text: string) => writeCharter(charters, text);

describe("the /devhub-orchestrator skill", () => {
	let scratch: string | undefined;
	afterEach(() => {
		if (scratch) rmSync(scratch, { recursive: true, force: true });
	});

	it("lives in DevHub's own directory, apart from /devhub's", () => {
		expect(skill).toEqual({
			root: `${userData}/devhub/orchestrator-skill`,
			skillFile: `${userData}/devhub/orchestrator-skill/.claude/skills/devhub-orchestrator/SKILL.md`,
			cli: devhub.cli,
		});
		expect(skill.root).not.toBe(devhub.root);
	});

	it("is written on every start, and is what skill --orchestrator prints", () => {
		scratch = mkdtempSync(join(tmpdir(), "dh-orch-skill-"));
		const paths = orchestratorSkillPaths(scratch);
		const cli = devhubSkillPaths(scratch).cli;
		writeOrchestratorSkill(paths);
		writeOrchestratorSkill(paths);
		const written = readFileSync(paths.skillFile, "utf8");
		expect(written).toBe(orchestratorSkillText(cli));
		expect(orchestratorSkillAnswer(scratch)).toEqual({
			text: written,
			cli,
			skillFile: paths.skillFile,
		});
	});

	it("gives the orchestrator's Claude a second --add-dir, after /devhub's, and DevHub's charter as a file, once", () => {
		const profile = { kind: "claude" as const, args: ["--model", "opus"] };
		const both = withOrchestratorSkill(
			withDevhubSkill(profile, devhub),
			launch,
		);
		expect(both.args).toEqual([
			"--model",
			"opus",
			`--add-dir=${devhub.root}`,
			`--add-dir=${skill.root}`,
			"--append-system-prompt-file",
			charterOf(ORCHESTRATOR_CHARTER),
		]);
		expect(withOrchestratorSkill(both, launch)).toBe(both);
	});

	it("leaves the profile's own appended prompt as it is: Claude adds the file's to it", () => {
		const args = ["--append-system-prompt", "日本語で"];
		expect(
			withOrchestratorSkill({ kind: "claude" as const, args }, launch).args,
		).toEqual([
			...args,
			`--add-dir=${skill.root}`,
			"--append-system-prompt-file",
			charterOf(ORCHESTRATOR_CHARTER),
		]);
	});

	it("carries the profile's own prompt file in the one file, before the charter, never dropping it", () => {
		scratch = mkdtempSync(join(tmpdir(), "dh-orch-own-"));
		const own = join(scratch, "own.md");
		writeFileSync(own, "常に日本語で答える\n");
		for (const args of [
			["--model", "opus", "--append-system-prompt-file", own],
			["--model", "opus", `--append-system-prompt-file=${own}`],
		]) {
			const skilled = withOrchestratorSkill(
				{
					kind: "claude" as const,
					args: [...args, "--append-system-prompt", "x"],
				},
				launch,
			).args;
			const files = skilled.filter(
				(_, index) => skilled[index - 1] === "--append-system-prompt-file",
			);
			expect(files).toHaveLength(1);
			expect(skilled.join(" ")).not.toContain(own);
			expect(skilled).toContain("--append-system-prompt");
			expect(readFileSync(files[0]!, "utf8")).toBe(
				`常に日本語で答える\n\n${ORCHESTRATOR_CHARTER}`,
			);
		}
	});

	it("refuses a launch whose own prompt file flag has no file, or names a directory", () => {
		expect(() =>
			withOrchestratorSkill(
				{ kind: "claude" as const, args: ["--append-system-prompt-file"] },
				launch,
			),
		).toThrow("is its last argument, with no file after it");
		expect(() =>
			withOrchestratorSkill(
				{
					kind: "claude" as const,
					args: ["--append-system-prompt-file", tmpdir()],
				},
				launch,
			),
		).toThrow("it is not a regular file");
	});

	it("refuses a launch whose own prompt file is over the size DevHub takes", () => {
		const big = mkdtempSync(join(tmpdir(), "dh-orch-big-"));
		const path = join(big, "prompt.md");
		try {
			writeFileSync(path, "x".repeat(1024 * 1024 + 1));
			expect(() =>
				withOrchestratorSkill(
					{
						kind: "claude" as const,
						args: ["--append-system-prompt-file", path],
					},
					launch,
				),
			).toThrow("it is over the 1048576 bytes DevHub takes");
		} finally {
			rmSync(big, { recursive: true, force: true });
		}
	});

	it("refuses a launch whose own prompt file is a relative path: DevHub would read another file than Claude", () => {
		expect(() =>
			withOrchestratorSkill(
				{
					kind: "claude" as const,
					args: ["--append-system-prompt-file=prompts/own.md"],
				},
				launch,
			),
		).toThrow(
			"the profile's --append-system-prompt-file prompts/own.md is not an absolute path",
		);
	});

	it("refuses a launch whose own prompt file cannot be read, by its path", () => {
		expect(() =>
			withOrchestratorSkill(
				{
					kind: "claude" as const,
					args: ["--append-system-prompt-file", "/nonexistent/own.md"],
				},
				launch,
			),
		).toThrow(
			"the profile's --append-system-prompt-file /nonexistent/own.md could not be read",
		);
	});

	it("writes no charter for Codex: its instructions carry the text", () => {
		scratch = mkdtempSync(join(tmpdir(), "dh-orch-codex-"));
		const codex = { kind: "codex" as const, args: [] };
		withOrchestratorSkill(codex, { ...skill, charterDirectory: scratch });
		expect(readdirSync(scratch)).toEqual([]);
	});

	it("sweeps the charters no running program names, and keeps those one does", () => {
		scratch = mkdtempSync(join(tmpdir(), "dh-orch-sweep-"));
		const live = writeCharter(scratch, "live");
		const stale = writeCharter(scratch, "stale");
		const taken = writeCharter(scratch, "taken");
		const past = new Date(Date.now() - 60_000);
		for (const path of [live, stale, taken]) utimesSync(path, past, past);
		const since = Date.now() - 1_000;
		// Taken by a launch after `ps` was read: newer than the reading.
		expect(writeCharter(scratch, "taken")).toBe(taken);
		// Not a charter's name: never DevHub's to remove.
		const notes = join(scratch, "notes.txt");
		writeFileSync(notes, "mine");
		utimesSync(notes, past, past);
		// The live one as `ps` may spell its directory: by another path.
		const swept = sweepCharters(
			scratch,
			`claude --append-system-prompt-file /private/elsewhere/${live.split("/").at(-1)!}\nzsh\n`,
			since,
		);
		expect(swept).toEqual({ removed: [stale], failed: [] });
		expect(readdirSync(scratch).sort()).toEqual(
			[live, taken, notes].map((path) => path.split("/").at(-1)).sort(),
		);
		expect(sweepCharters(join(scratch, "absent"), "", since)).toEqual({
			removed: [],
			failed: [],
		});
	});

	it("writes a role's charter as a 0600 file named by its text, the same file for the same text", () => {
		scratch = mkdtempSync(join(tmpdir(), "dh-orch-charter-"));
		const fileOf = (role?: "gate"): string => {
			const args = withOrchestratorSkill(
				{ kind: "claude" as const, args: [] as readonly string[] },
				orchestratorLaunchSkill(
					role === undefined ? skill : { ...skill, role },
					scratch!,
				),
			).args;
			return args.at(-1)!;
		};
		const fork = fileOf();
		expect(readFileSync(fork, "utf8")).toBe(ORCHESTRATOR_CHARTER);
		expect(fork.startsWith(charterDirectory(scratch))).toBe(true);
		expect(statSync(fork).mode & 0o777).toBe(0o600);
		expect(fileOf()).toBe(fork);
		const gate = fileOf("gate");
		expect(gate).not.toBe(fork);
		expect(readFileSync(gate, "utf8")).toBe(charterFor("gate", devhub.cli));
		// A file of that name that does not hold that text is replaced.
		writeFileSync(fork, "tampered");
		expect(writeCharter(charterDirectory(scratch), ORCHESTRATOR_CHARTER)).toBe(
			fork,
		);
		expect(readFileSync(fork, "utf8")).toBe(ORCHESTRATOR_CHARTER);
	});

	it("states DevHub's charter: the role, no hands-on work, the router, the invariant, the conventions", () => {
		for (const word of [
			"close / merge まで進める",
			"実作業は担当の メンバー に任せるのが既定",
			"振り分けのためだけ",
			'subagent_type: "fork"',
			"通常のサブエージェント",
			"decisions.md",
			"タスク",
			"devhub --tell --json status",
			"担当に止まっていることを届ける (no_progress)",
			"[task.notice] %T",
			"[agent.untasked]",
			"作成時に与えた **Issue 1 つ (管理する Issue)**",
			"DevHub が start_member の通知で担当を頼む",
			"DevHub が上げるもの (マスターのボード)",
			"同じ判断で片づくものは、代理判断待ちならその番で代理回答し",
			"既存のタスクへの指示として統合できるなら",
			"**イベント (一度だけ)**",
			"**状態 (始まったときに一度)**",
			"再送はない",
			"task priority",
			"max_running",
			"枠が埋まっていても断られず、返事も同じ",
			"**同時に動く数の上限は見えない**",
			"エスカレーションは担当への催促だけを止め",
			"auto_off",
			"**そしてマスターが作業を再開して一括で再確認したとき**",
			'devhub --tell trouble new --title "<題>" --body -',
			"「解決: …」",
			"[gate.check]",
			"[timer.review_plan]",
			"DevHub 自身の失敗はアプリ内通知として、必ずマスターに見える",
			"**タスクのないエスカレーションはない**",
			"前提が変わっていた",
			"task gate wait G --note",
			"毎回必ずする",
			"「計画: 変更なし — <短い理由>」",
			"それだけで読めるように書かれている",
			"--managed",
			"agent new --task T",
			"task link",
			"task done",
			"agent resume %T",
			"parent=",
			"を自分の判断で承認しない",
			"マスターの言葉を騙らない",
			"focus は頼まれたときだけ",
			"saving_threshold",
			// The person reads the board, not the chat: one question each, waited for.
			"チャットを**読まない**",
			"1 タスク 1 エスカレーション",
			"回答なしに決して先へ進めない",
			"期限や時刻を理由に進めない",
			"追加の質問は新しいエスカレーション",
			// What it decides itself, and what it asks: the two kinds.
			"取り消せる判断",
			"マスターの決定に沿って決める",
			// A step that cannot be undone is the workflow's proceed: completion is the workflow's.
			'approval = "<工程>" の付いた工程には、マスターの承認 (「すすめてよい」) がなければ入れない',
			"直してほしい",
			"**完了はワークフローのもの**",
			"task new --ephemeral",
			"取り消せない・壊す・外に届く判断",
			"force-push",
			"マスターへのメッセージ",
			"お金がかかること",
			// Each one answerable alone: no pointing at what the reader never
			// saw. The screener judges it now, knowing nothing but the text.
			"経緯を知らず文面だけを見る新しいセッション",
			"文面だけで判断できないもの",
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
		expect(withOrchestratorSkill(codex, launch)).toBe(codex);
		expect(codexGuiInstructions(devhub)).toBe(
			`${codexDevhubInstructions(devhub)}\n\n${guiAgentInstructions(devhub.cli)}`,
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
				guiAgentInstructions(devhub.cli),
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

	it("leaves orchestration to DevHub: domain knowledge only, briefly, no fork or subagent wording", () => {
		const text = orchestratorSkillText(devhub.cli);
		for (const word of [
			"憲章",
			"書き直さず、上書きもしない",
			"チーム固有の知識だけ",
			"レーン",
			"書かないこと",
			"イベント処理の手順",
			"エスカレーションの規則",
			"モデルの選び方",
			"ゲートの仕組み",
			"settings.toml は書かない",
			"ヒアリング",
			"AGENTS.md",
			"event_prompt",
		])
			expect({ word, found: text.includes(word) }).toEqual({
				word,
				found: true,
			});
		const allowed = text.replace("fork やサブエージェントへの指示", "");
		for (const word of ["fork", "Fork", "サブエージェント", "subagent"])
			expect({ word, found: allowed.includes(word) }).toEqual({
				word,
				found: false,
			});
		expect(text.split("\n").length).toBeLessThan(80);
	});
});

describe("planning every task: a DAG, real dependencies over dates", () => {
	it("the charter says to place every task in the plan, wait on edges and gates with a satisfier, and on a date only when it is one", () => {
		for (const text of [ORCHESTRATOR_CHARTER]) {
			expect(text).toContain("DAG");
			expect(text).toMatch(/段階のある仕事はタスクに分けて辺でつなぐ/u);
			expect(text).toContain("task gate new --before");
			expect(text).toContain("time: は本当に日時を待つときだけ");
			expect(text).toContain("ポーリング");
			expect(text).toMatch(/--by.*必須/u);
			expect(text).toMatch(/断られる/u);
			expect(text).toContain("担当に止まっていることを届ける (no_progress)");
			expect(text).not.toMatch(/--rev\b/u);
			// A merge conflict is an ordinary task between the two.
			expect(text).toContain("マージ衝突は「統合: …」のタスクで片付ける");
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
			"は計画と依頼から決まり、手で付けない",
		);
		expect(ORCHESTRATOR_CHARTER).toContain(
			"question (自分では決められず、マスターにしかできない判断・許し・作業",
		);
	});
});
