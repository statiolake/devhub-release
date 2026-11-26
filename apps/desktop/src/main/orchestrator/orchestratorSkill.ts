/**
 * `/devhub-orchestrator`: the skill DevHub gives the orchestrator agent only —
 * how to interview the person and write *their* team's skill
 * (`/make-progress`, or whatever they call it) into the orchestrator's root.
 *
 * DevHub owns how the orchestrator works (its charter, `docs/orchestrator.md`);
 * the team's skill only adds what DevHub cannot know — how the lanes and
 * columns are handled, where things live, team conventions — and this guide
 * says so, and what not to put there. The skill it produces is the person's own file; this one is DevHub's and is
 * rewritten on every start, beside `/devhub` (`agent/devhubSkill.ts`):
 *
 * - Claude: a second `--add-dir=<root>` on the orchestrator agent's argv.
 * - Codex (GUI): one more paragraph in the thread's `developerInstructions`.
 *
 * DevHub's own charter (`orchestratorCharter.ts`) goes with it, by the same
 * doors: what the orchestrator is for, the router rule, the invariant and
 * DevHub's conventions are stated there, not here.
 *
 * Ordinary agents get neither: the agent wiring asks the controller, per
 * agent, whether this is the orchestrator (`orchestratorSkill` in
 * `shell/agentWiring.ts`). `devhub --tell skill --orchestrator` prints it for
 * an orchestrator DevHub did not start (Claude Desktop).
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentProfile } from "../../model/domain.js";
import { devhubSkillPaths } from "../agent/devhubSkill.js";
import { grantAllowedTools } from "../../model/orchestratorPermissions.js";
import {
	charterFor,
	ORCHESTRATOR_CHARTER,
	type CharterRole,
} from "./orchestratorCharter.js";

export const ORCHESTRATOR_SKILL_NAME = "devhub-orchestrator";

export interface OrchestratorSkill {
	/** The directory handed to Claude's `--add-dir`. */
	readonly root: string;
	/** The SKILL.md itself, for Codex's instructions and the person to read. */
	readonly skillFile: string;
	/** Whose charter the session gets (`charterFor`). Absent: the `fork` role's. */
	readonly role?: CharterRole;
	/**
	 * `[orchestrator] permissions`: added as `--allowedTools` rules
	 * (`grantAllowedTools`). Absent: none.
	 */
	readonly permissions?: readonly string[];
}

export function orchestratorSkillPaths(
	userDataPath: string,
): OrchestratorSkill {
	const root = join(userDataPath, "devhub", "orchestrator-skill");
	return {
		root,
		skillFile: join(
			root,
			".claude",
			"skills",
			ORCHESTRATOR_SKILL_NAME,
			"SKILL.md",
		),
	};
}

/** Write the skill. Called on every start: the launcher path in it moves with the app. */
export function writeOrchestratorSkill(
	skill: OrchestratorSkill,
	cli: string,
): void {
	mkdirSync(join(skill.root, ".claude", "skills", ORCHESTRATOR_SKILL_NAME), {
		recursive: true,
		mode: 0o700,
	});
	writeFileSync(skill.skillFile, orchestratorSkillText(cli), { mode: 0o600 });
}

/**
 * `devhub --tell skill --orchestrator`: the SKILL.md `writeOrchestratorSkill`
 * writes under `userDataPath`, the launcher it names, and where it is.
 */
export function orchestratorSkillAnswer(userDataPath: string): {
	readonly text: string;
	readonly cli: string;
	readonly skillFile: string;
} {
	const { cli } = devhubSkillPaths(userDataPath);
	const skill = orchestratorSkillPaths(userDataPath);
	return {
		text: orchestratorSkillText(cli),
		cli,
		skillFile: skill.skillFile,
	};
}

/**
 * Whether `agentId` is to be launched with the orchestrator's skill: it is
 * the agent the Orchestrator row is assigned to, or it is a new agent in the
 * workspace `orchestrator start` is making its agent in (`starting`, with the
 * agents that were there before) — launched before the row is assigned to it.
 * Every other agent is ordinary, and is not.
 */
export function isOrchestratorAgent(
	agentId: string,
	state: {
		readonly assigned: string | undefined;
		readonly starting:
			| { readonly workspaceId: string; readonly before: ReadonlySet<string> }
			| undefined;
		readonly agentsIn: (workspaceId: string) => readonly string[];
	},
): boolean {
	if (state.assigned === agentId) return true;
	const starting = state.starting;
	if (starting === undefined || starting.before.has(agentId)) return false;
	return state.agentsIn(starting.workspaceId).includes(agentId);
}

const APPEND_SYSTEM_PROMPT = "--append-system-prompt";

/**
 * The orchestrator's Claude argv: one more `--add-dir`, and DevHub's charter
 * (`ORCHESTRATOR_CHARTER`) appended to the system prompt — after the
 * profile's own `--append-system-prompt`, which Claude would otherwise drop
 * (it keeps only the last) — and the person's granted operations as
 * `--allowedTools` rules (`grantAllowedTools`). Other kinds are left alone;
 * idempotent.
 */
export function withOrchestratorSkill<
	T extends Pick<AgentProfile, "kind" | "args">,
>(profile: T, skill: OrchestratorSkill | undefined): T {
	if (skill === undefined || profile.kind !== "claude") return profile;
	const flag = `--add-dir=${skill.root}`;
	if (profile.args.includes(flag)) return profile;
	const kept: string[] = [];
	let appended: string | undefined;
	for (let at = 0; at < profile.args.length; at++) {
		const arg = profile.args[at] ?? "";
		if (arg === APPEND_SYSTEM_PROMPT && at + 1 < profile.args.length) {
			appended = profile.args[at + 1];
			at++;
		} else if (arg.startsWith(`${APPEND_SYSTEM_PROMPT}=`))
			appended = arg.slice(APPEND_SYSTEM_PROMPT.length + 1);
		else kept.push(arg);
	}
	return {
		...profile,
		args: [
			...kept,
			flag,
			APPEND_SYSTEM_PROMPT,
			[appended, charterFor(skill.role ?? "fork")]
				.filter((one) => one !== undefined && one.length > 0)
				.join("\n\n"),
			...allowedToolsArgs(skill.permissions ?? []),
		],
	};
}

/** `--allowedTools=<rules>` for the granted operations; none: nothing. */
function allowedToolsArgs(permissions: readonly string[]): readonly string[] {
	const rules = grantAllowedTools(permissions);
	return rules.length === 0 ? [] : [`--allowedTools=${rules.join(",")}`];
}

export function codexOrchestratorInstructions(
	skill: OrchestratorSkill,
): string {
	return `${ORCHESTRATOR_CHARTER}\n\n${[
		`Orchestrator skill: you are DevHub's orchestrator. When the user's message starts with /${ORCHESTRATOR_SKILL_NAME} or $${ORCHESTRATOR_SKILL_NAME},`,
		"or asks to set up, write or change the team's skill (make-progress: domain knowledge only),",
		`read ${skill.skillFile} and follow it.`,
	].join(" ")}`;
}

export function orchestratorSkillText(cli: string): string {
	return `---
name: ${ORCHESTRATOR_SKILL_NAME}
description: DevHub のリーダー専用。チームのスキル (/make-progress など、リーダーの root にある) を、マスターへのヒアリングを通じて作成・改訂する。そのスキルにはチーム固有の知識 (レーンと列の扱い、リポジトリやボードの場所、チームの約束事) だけを書く。オーケストレーションの進め方は DevHub の憲章が持つ。「make-progress を作って」「リーダーのスキルを設定して」と言われたとき、または /${ORCHESTRATOR_SKILL_NAME} で使う。
---

# /${ORCHESTRATOR_SKILL_NAME} - チームのスキルを書く

**オーケストレーションの進め方は DevHub が持つ。** 起動時に渡される DevHub の憲章が、
イベントの扱い、エスカレーション、ゲート、計画、配信、決定ログをすでに定めている。
チームのスキル (以下 make-progress。名前はマスターが決める) はそれを
**書き直さず、上書きもしない**。そこに書くのは DevHub が知りえない、チーム固有の知識だけ。

CLI は \`"${cli}"\` (/devhub スキルと \`devhub --tell help\` を参照)。

## 書くこと (短く)

- レーン・列の対応: GitHub Project の各列 (Todo / In Progress / In Review ...) がチームにとって何を意味し、
  どのレーンの移動がいつ許されるか、誰が動かすか。
- 場所: リポジトリ、ボード (\`[orchestrator.github] projects\`)、命名 (ブランチ、エージェント、meta タグ)。
- チームの約束事: レビューと「完了」の定義、使うスキルや Issue action、前もって任せること・必ず聞いてほしいこと。

## 書かないこと

イベント処理の手順、エスカレーションの規則、モデルの選び方、配信の方式 (delivery)、
fork やサブエージェントへの指示、ゲートの仕組み。これらは憲章と DevHub が持ち、変わればそちらが変わる。

## 進め方

1. ヒアリング: 上の「書くこと」を 2〜3 問ずつ、具体例を添えて聞く。推測で埋めない。
2. 下書きをマスターに見せ、直してもらってから書く。
3. 置き場所 (root は \`devhub --tell orchestrator status\`、既定 \`~/orchestrator\`):
   - Claude: \`<root>/.claude/skills/<name>/SKILL.md\` (frontmatter の \`name\` と \`description\`)。
   - Codex: 同じ SKILL.md と、\`<root>/AGENTS.md\` に「/<name> か $<name> で始まったら .claude/skills/<name>/SKILL.md を読む」。
4. **settings.toml は書かない** (マスターのファイル)。必要なら次の行を示して、自分で入れてもらう
   (Settings ▸ General ▸ Orchestrator でも可)。反映は \`devhub --tell orchestrator restart\`。

       [orchestrator]
       event_prompt = "/make-progress {EVENT}"

   スキルは文脈に一度だけ展開されることがあるので、毎回読み直す前提を置かず、SKILL.md は短く保つ。
5. 改訂の依頼には、同じ手順で差分だけ直す。
`;
}
