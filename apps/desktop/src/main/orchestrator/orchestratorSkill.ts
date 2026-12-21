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
 * - Claude: a second `--add-dir=<root>` on the orchestrator agent's argv, and
 *   the charter as a file (`--append-system-prompt-file`, `writeCharter`).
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

import { createHash } from "node:crypto";
import {
	closeSync,
	constants,
	fstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	renameSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import type { AgentProfile } from "../../model/domain.js";
import { devhubSkillPaths } from "../agent/devhubSkill.js";
import { charterFor, type CharterRole } from "./orchestratorCharter.js";

export const ORCHESTRATOR_SKILL_NAME = "devhub-orchestrator";

export interface OrchestratorSkill {
	/** The directory handed to Claude's `--add-dir`. */
	readonly root: string;
	/** The SKILL.md itself, for Codex's instructions and the person to read. */
	readonly skillFile: string;
	/**
	 * The `devhub` launcher the skill and the charter name by its full path:
	 * `/devhub`'s (`devhubSkillPaths(userData).cli`). Bare `devhub` is not on
	 * an Agent's PATH on this machine.
	 */
	readonly cli: string;
	/** Whose charter the session gets (`charterFor`). Absent: the `fork` role's. */
	readonly role?: CharterRole;
	/** `[orchestrator] worker_guide`: the person's policy for choosing members. */
	readonly workerGuide?: string;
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
		cli: devhubSkillPaths(userDataPath).cli,
	};
}

/** Write the skill. Called on every start: the launcher path in it moves with the app. */
export function writeOrchestratorSkill(skill: OrchestratorSkill): void {
	mkdirSync(join(skill.root, ".claude", "skills", ORCHESTRATOR_SKILL_NAME), {
		recursive: true,
		mode: 0o700,
	});
	writeFileSync(skill.skillFile, orchestratorSkillText(skill.cli), {
		mode: 0o600,
	});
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
	const skill = orchestratorSkillPaths(userDataPath);
	return {
		text: orchestratorSkillText(skill.cli),
		cli: skill.cli,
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

/** The skill as a launch takes it: with where its charter is written (`writeCharter`). */
export type OrchestratorLaunchSkill = OrchestratorSkill & {
	/** Where a Claude launch writes its charter (`charterDirectory`). */
	readonly charterDirectory: string;
};

export const APPEND_SYSTEM_PROMPT_FILE = "--append-system-prompt-file";

/**
 * The profile's own `--append-system-prompt-file`, taken out of `args`: its
 * path, and the arguments without it. Claude takes one such file (measured:
 * of two, only the last reaches the model), so the orchestrator's has to
 * carry the profile's too.
 */
/** The most of a profile's own prompt file DevHub puts before the charter. */
const PROMPT_FILE_BYTES = 1024 * 1024;

function ownPromptFile(args: readonly string[]): {
	readonly path: string | undefined;
	readonly rest: readonly string[];
} {
	const rest: string[] = [];
	let path: string | undefined;
	for (let index = 0; index < args.length; index += 1) {
		const argument = args[index]!;
		if (argument === APPEND_SYSTEM_PROMPT_FILE) {
			path = args[index + 1];
			if (path === undefined) {
				throw new Error(
					`the profile's ${APPEND_SYSTEM_PROMPT_FILE} is its last argument, with no file after it`,
				);
			}
			index += 1;
		} else if (argument.startsWith(`${APPEND_SYSTEM_PROMPT_FILE}=`)) {
			path = argument.slice(APPEND_SYSTEM_PROMPT_FILE.length + 1);
		} else {
			rest.push(argument);
		}
	}
	return { path, rest };
}

/**
 * The orchestrator's Claude argv: one more `--add-dir`, and DevHub's charter
 * appended to the system prompt from its file (`--append-system-prompt-file`,
 * `writeCharter`), written here, for a Claude launch only. Not the text
 * itself: it is over 55 KB, a `worker_guide` makes it longer still, and an
 * argument that long is past tmux's command line and, at 128 KiB, past what
 * `exec` takes for one argument; the file also keeps it out of the restart
 * file the GUI host writes the argv to.
 *
 * Claude adds the file's text to the profile's own `--append-system-prompt`
 * (measured: both reach the model), so that is left as it is. A profile's
 * own `--append-system-prompt-file` is not: Claude reads only the last one,
 * so its text goes first in the one file, then the charter — never dropped.
 * One that cannot be read refuses the launch, by its path.
 *
 * No `--allowedTools`: the devhub CLI has dangerous commands too (driving
 * the browser), so the orchestrator relies on auto mode's classifier, told
 * the person's grant in words (`orchestratorPermissions.ts`). Other kinds
 * are left alone; idempotent.
 */
export function withOrchestratorSkill<
	T extends Pick<AgentProfile, "kind" | "args">,
>(profile: T, skill: OrchestratorLaunchSkill | undefined): T {
	if (skill === undefined || profile.kind !== "claude") return profile;
	const flag = `--add-dir=${skill.root}`;
	if (profile.args.includes(flag)) return profile;
	const charter = charterFor(
		skill.role ?? "fork",
		skill.cli,
		skill.workerGuide,
	);
	const own = ownPromptFile(profile.args);
	let text = charter;
	if (own.path !== undefined) {
		// Read here, by DevHub: a relative path would be DevHub's working
		// directory's, not the Agent's that Claude reads it from.
		if (!isAbsolute(own.path)) {
			throw new Error(
				`the profile's ${APPEND_SYSTEM_PROMPT_FILE} ${own.path} is not an absolute path, and the orchestrator's charter goes in the same file: give the file's whole path`,
			);
		}
		let theirs: string;
		try {
			// A symlink to a file is followed, as Claude follows it; what is
			// at the end must be a file of no more than PROMPT_FILE_BYTES —
			// a pipe or a device would hold the launch, or never end.
			// Judged on the file opened, and read from it.
			const fd = openSync(own.path, constants.O_RDONLY | constants.O_NONBLOCK);
			try {
				const found = fstatSync(fd);
				if (!found.isFile()) throw new Error("it is not a regular file");
				// Read to one byte past the limit, and no more: that byte is
				// what says a file is over it.
				const buffer = Buffer.alloc(PROMPT_FILE_BYTES + 1);
				let length = 0;
				for (;;) {
					const read = readSync(
						fd,
						buffer,
						length,
						buffer.length - length,
						null,
					);
					if (read === 0) break;
					length += read;
					if (length === buffer.length) break;
				}
				if (length > PROMPT_FILE_BYTES)
					throw new Error(
						`it is over the ${String(PROMPT_FILE_BYTES)} bytes DevHub takes`,
					);
				theirs = buffer.toString("utf8", 0, length);
			} finally {
				closeSync(fd);
			}
		} catch (failure: unknown) {
			throw new Error(
				`the profile's ${APPEND_SYSTEM_PROMPT_FILE} ${own.path} could not be read, and the orchestrator's charter goes in the same file: ${failure instanceof Error ? failure.message : String(failure)}`,
				{ cause: failure },
			);
		}
		text = `${theirs.replace(/\n*$/u, "")}\n\n${charter}`;
	}
	return {
		...profile,
		args: [
			...own.rest,
			flag,
			APPEND_SYSTEM_PROMPT_FILE,
			writeCharter(skill.charterDirectory, text),
		],
	};
}

/** Where `writeCharter` keeps the charters: beside the skill, not under its `--add-dir`. */
export function charterDirectory(userDataPath: string): string {
	return join(userDataPath, "devhub", "orchestrator-charter");
}

/**
 * Write `text` (a charter, after a profile's own prompt file if it has one)
 * as a 0600 file named by its content, and say where. The same text is the
 * same file, so a leader and its forks read one byte-for-byte system prompt
 * (their prompt cache is shared), and a session's restart — the CLI started
 * again on the same argv, maybe by a later DevHub — finds the file it was
 * launched with. So a charter is not removed while a session may read it:
 * one per distinct text, tens of kilobytes each, until the next start of
 * DevHub sweeps those no running program names (`sweepCharters`). A file of
 * that name whose text is not this one is replaced.
 */
export function writeCharter(directory: string, text: string): string {
	const path = join(
		directory,
		`${createHash("sha256").update(text).digest("hex").slice(0, 32)}.md`,
	);
	let present: string | undefined;
	try {
		present = readFileSync(path, "utf8");
	} catch (failure: unknown) {
		if ((failure as { code?: string }).code !== "ENOENT") throw failure;
	}
	if (present === text) {
		// Taken again: a sweep running meanwhile (`sweepCharters`) leaves it.
		const now = new Date();
		utimesSync(path, now, now);
		return path;
	}
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const temporary = `${path}.${String(process.pid)}.new`;
	writeFileSync(temporary, text, { mode: 0o600 });
	renameSync(temporary, path);
	return path;
}

/**
 * Remove the charters no running program was started with (`commandLines`:
 * every process's, from `ps`, read at `since`), at DevHub's start: a launch
 * writes its charter again if it is gone. One written or taken by a launch
 * since `ps` was read is newer than `since`, and stays. Only a charter's
 * own name (`CHARTER_NAME`) is looked at, in the directory and in the
 * command lines: a path is matched by its file's name, so no spelling of the
 * directory in `ps` (a symlink, a space `ps` shows differently) keeps one
 * by mistake or takes one away. What could not be removed is said, by path.
 */
/** A charter's file name (`writeCharter`): 32 hex digits of its text's sha256, `.md`. */
const CHARTER_NAME = /^[0-9a-f]{32}\.md$/u;
const CHARTER_NAMES = /(?<![0-9a-f])[0-9a-f]{32}\.md(?![A-Za-z0-9])/gu;

export function sweepCharters(
	directory: string,
	commandLines: string,
	since: number,
): { readonly removed: readonly string[]; readonly failed: readonly string[] } {
	let names: string[];
	try {
		names = readdirSync(directory);
	} catch (failure: unknown) {
		if ((failure as { code?: string }).code === "ENOENT")
			return { removed: [], failed: [] };
		throw failure;
	}
	const live = new Set(commandLines.match(CHARTER_NAMES) ?? []);
	const removed: string[] = [];
	const failed: string[] = [];
	for (const name of names) {
		if (!CHARTER_NAME.test(name) || live.has(name)) continue;
		const path = join(directory, name);
		try {
			if (statSync(path).mtimeMs >= since) continue;
			rmSync(path, { force: true });
			removed.push(path);
		} catch (failure: unknown) {
			failed.push(
				`${path}: ${failure instanceof Error ? failure.message : String(failure)}`,
			);
		}
	}
	return { removed, failed };
}

/** The skill for a launch: where its role's charter is written. */
export function orchestratorLaunchSkill(
	skill: OrchestratorSkill,
	userDataPath: string,
): OrchestratorLaunchSkill {
	return { ...skill, charterDirectory: charterDirectory(userDataPath) };
}

export function codexOrchestratorInstructions(
	skill: OrchestratorSkill,
): string {
	return `${charterFor(skill.role ?? "fork", skill.cli, skill.workerGuide)}\n\n${[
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
イベントの扱い、エスカレーション、ゲート、計画、配信をすでに定めている。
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
