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

import { RELOAD_LABEL } from "../../model/pendingChange.js";
import { SETTINGS_SECTION_NAMES } from "../../model/settingsSections.js";
import { ORCHESTRATOR_NAME } from "../../model/windowTitles.js";
import { SETTINGS_FILE_NAME } from "../../model/workspaceSettings.js";
import { EVENT_PLACEHOLDER } from "../../model/orchestratorEvents.js";
import {
	APPEND_SYSTEM_PROMPT_FILE,
	withoutFlag,
} from "../../model/cliDefaults.js";
import type { MachineSkill } from "../runtime/runtime.js";
import { NOT_A_FILE } from "../runtime/wholeText.js";
import { sha256Hex } from "../../model/sha256.js";
import { ORCHESTRATOR } from "../../model/configTables/orchestrator.js";
import {
	closeSync,
	constants,
	fstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	skillFileIn,
	skillsArgumentFor,
	ORCHESTRATOR_SKILL_NAME,
} from "../../model/skillFile.js";
import type { AgentProfile } from "../../model/agentProfile.js";
import { failureText } from "../../model/failure.js";
import { devhubSkillPaths, type SkillAnswer } from "../agent/devhubSkill.js";
import {
	writeFileAtomic,
	PRIVATE_FILE,
	PRIVATE_FOLDER,
} from "../../model/atomicFile.js";
import { isMissing } from "../../model/isMissing.js";
import { ownDirectory } from "../../model/profile.js";
import { charterFor, type CharterRole } from "./orchestratorCharter.js";
import { unreadReason } from "../failureReason.js";
import { Refusal } from "../../model/refusal.js";
import { isAbsolutePath } from "../../model/pathNames.js";

export interface OrchestratorSkill extends MachineSkill {
	/** Whose charter the session gets (`charterFor`). Absent: the `fork` role's. */
	readonly role?: CharterRole;
	/** `[orchestrator] worker_guide`: the person's policy for choosing members. */
	readonly workerGuide?: string;
}

export function orchestratorSkillPaths(
	userDataPath: string,
): OrchestratorSkill {
	const root = join(ownDirectory(userDataPath), "orchestrator-skill");
	return {
		root,
		skillFile: skillFileIn(root, ORCHESTRATOR_SKILL_NAME),
		cli: devhubSkillPaths(userDataPath).cli,
	};
}

/** Write the skill. Called on every start: the launcher path in it moves with the app. */
export function writeOrchestratorSkill(skill: OrchestratorSkill): void {
	mkdirSync(dirname(skill.skillFile), {
		recursive: true,
		mode: PRIVATE_FOLDER,
	});
	writeFileSync(skill.skillFile, orchestratorSkillText(skill.cli), {
		mode: PRIVATE_FILE,
	});
}

/**
 * `devhub --tell skill --orchestrator`: the SKILL.md `writeOrchestratorSkill`
 * writes under `userDataPath`, the launcher it names, and where it is.
 */
export function orchestratorSkillAnswer(userDataPath: string): SkillAnswer {
	const skill = orchestratorSkillPaths(userDataPath);
	return {
		text: orchestratorSkillText(skill.cli),
		cli: skill.cli,
		skillFile: skill.skillFile,
	};
}

/** The skill as a launch takes it: with where its charter is written (`writeCharter`). */
export type OrchestratorLaunchSkill = OrchestratorSkill & {
	/** Where a Claude launch writes its charter (`charterDirectory`). */
	readonly charterDirectory: string;
};

/** The most of a profile's own prompt file DevHub puts before the charter. */
const PROMPT_FILE_BYTES = 1024 * 1024;

/**
 * The profile's own `--append-system-prompt-file`, taken out of `args`: its
 * path, and the arguments without it. Claude takes one such file (measured:
 * of two, only the last reaches the model), so the orchestrator's has to
 * carry the profile's too.
 */
function ownPromptFile(args: readonly string[]): {
	readonly path: string | undefined;
	readonly rest: readonly string[];
} {
	const { args: rest, value: path } = withoutFlag(
		args,
		APPEND_SYSTEM_PROMPT_FILE,
	);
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
	if (skill === undefined) return profile;
	const flag = skillsArgumentFor(profile, skill.root);
	if (flag === undefined) return profile;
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
		if (!isAbsolutePath(own.path)) {
			throw new Refusal(
				`プロファイルの ${APPEND_SYSTEM_PROMPT_FILE} の ${own.path} は絶対パスではありません。Orchestrator の指示も同じファイルに入れて渡すため、絶対パスで指定してください。`,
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
				if (!found.isFile())
					throw new Refusal(
						NOT_A_FILE[found.isDirectory() ? "directory" : "special"],
					);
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
					throw new Refusal(
						`DevHub が受け取れる大きさ (${String(PROMPT_FILE_BYTES)} バイト) を超えています`,
					);
				theirs = buffer.toString("utf8", 0, length);
			} finally {
				closeSync(fd);
			}
		} catch (failure: unknown) {
			const unread = (why: string) =>
				`プロファイルの ${APPEND_SYSTEM_PROMPT_FILE} の ${own.path} を読めませんでした: ${why}`;
			throw new Refusal(
				unread(failureText(failure)),
				unread(unreadReason(failure, own.path)),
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
	return join(ownDirectory(userDataPath), "orchestrator-charter");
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
	const path = join(directory, `${sha256Hex(text, CHARTER_HASH)}.md`);
	let present: string | undefined;
	try {
		present = readFileSync(path, "utf8");
	} catch (failure: unknown) {
		if (!isMissing(failure)) throw failure;
	}
	if (present === text) {
		// Taken again: a sweep running meanwhile (`sweepCharters`) leaves it.
		const now = new Date();
		utimesSync(path, now, now);
		return path;
	}
	writeFileAtomic(path, text);
	return path;
}

/** A charter's file name (`writeCharter`): this many hex digits of its text's sha256, `.md`. */
const CHARTER_HASH = 32;
const CHARTER = String.raw`[0-9a-f]{${String(CHARTER_HASH)}}\.md`;
const CHARTER_NAME = new RegExp(`^${CHARTER}$`, "u");
const CHARTER_NAMES = new RegExp(
	`(?<![0-9a-f])${CHARTER}(?![A-Za-z0-9])`,
	"gu",
);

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
export function sweepCharters(
	directory: string,
	commandLines: string,
	since: number,
): { readonly removed: readonly string[]; readonly failed: readonly string[] } {
	let names: string[];
	try {
		names = readdirSync(directory);
	} catch (failure: unknown) {
		if (isMissing(failure)) return { removed: [], failed: [] };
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
			failed.push(`${path}: ${failureText(failure)}`);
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
3. 置き場所 (root は \`devhub --tell orchestrator status\`、既定 \`${ORCHESTRATOR.keys.root.default}\`):
   - Claude: \`${skillFileIn("<root>", "<name>")}\` (frontmatter の \`name\` と \`description\`)。
   - Codex: 同じ SKILL.md と、\`<root>/AGENTS.md\` に「/<name> か $<name> で始まったら ${skillFileIn(".", "<name>")} を読む」。
4. **${SETTINGS_FILE_NAME} は書かない** (マスターのファイル)。必要なら次の行を示して、自分で入れてもらう
   (設定ウインドウの「${SETTINGS_SECTION_NAMES.General}」の ${ORCHESTRATOR_NAME} でも可)。ファイルなら、マスターが DevHub の通知で「${RELOAD_LABEL}」を押すと、次の配信から使われる。

       [orchestrator]
       event_prompt = "/make-progress ${EVENT_PLACEHOLDER}"

   スキルは Context に一度だけ展開されることがあるので、毎回読み直す前提を置かず、SKILL.md は短く保つ。
5. 改訂の依頼には、同じ手順で差分だけ直す。
`;
}
