/**
 * `/devhub`: the skill DevHub gives the Agents it starts, so that an Agent can
 * be asked to drive DevHub itself — open a workspace, start another Agent,
 * hand an Issue on, watch the others and answer their questions — through
 * `devhub --tell`.
 *
 * Nothing of the person's is touched: no `~/.claude`, no `~/.codex`. DevHub
 * writes the skill into its own user-data directory on every start, beside a
 * `devhub` launcher that names this DevHub's socket, and points the Agents it
 * launches at it:
 *
 * - Claude (terminal and GUI): `--add-dir=<root>`. Claude Code loads
 *   `<dir>/.claude/skills/*` from every added directory as ordinary,
 *   un-namespaced skills — so the person types `/devhub`, not the
 *   `/devhub:devhub` a `--plugin-dir` plugin would be. (Checked against
 *   Claude Code 2.1: the `skills` list `system/init` reports includes
 *   `devhub` with `--add-dir=<root>` and not without.) The `=` form matters:
 *   `--add-dir` takes several directories, and a bare one would swallow the
 *   arguments after it.
 * - Codex (GUI): the thread's `developerInstructions` say that `/devhub` and
 *   `$devhub` mean "read and follow this SKILL.md". Codex has no flag that
 *   adds a skills directory, and its own skill roots are the person's.
 *
 * GUI Agents are also told to write the files they mention as Markdown links
 * to the local path, that ```mermaid and ```svg blocks are drawn, and to use
 * DevHub's browser — screenshots of a finished deliverable first — and never
 * a Playwright of their own (`guiAgentInstructions`,
 * `conversation/linkInstructions.ts`):
 * Claude by `--append-system-prompt` (`conversation/claude/argv.ts`), Codex in
 * the same `developerInstructions` (`codexGuiInstructions`). Terminal Agents
 * are not: their screen draws no Markdown.
 *
 * Agents on another machine (an SSH host) get the same text, written there
 * under `~/.devhub/terminal/skill-<tag>/` by `SshRuntime.terminalLauncher`
 * beside the `devhub` shim DevHub installs on that machine, whose full path
 * it names. That shim reaches this DevHub over the control socket
 * reverse-forwarded onto the host (`ssh -O forward -R`), and says which
 * machine it is on, so paths it sends are read there (`docs/remote-ssh.md`).
 */

import {
	DIALOG_MARK,
	DOWNLOADS_PART,
	MODAL_PART,
	NOT_IN_DEVHUBS_BROWSER,
	PAGE_URL_LINE,
	TAB_NOT_LOADED,
} from "../../model/browserAnswerWords.js";
import { DEVHUB_VARIABLES } from "../cli/devhubLine.js";
import { CONTEXT_VARIABLE } from "../shell/agentEnvironment.js";
import { PARENT_IS, LEADERS_PARENT } from "../../model/ownSessions.js";
import { IDLE_CLI_STOPPED, ONE_LOOP } from "../../model/agentLoopForAgents.js";
import { TASK_ISSUE } from "../../model/tasks.js";
import { ENDED } from "../pane/paneWords.js";
import { REPOSITORY_URL_FORM } from "../../model/github.js";
import { MEMBER_ROLE } from "../orchestrator/sessionContext.js";
import { CLOSE_WORKSPACE } from "../../model/closing.js";
import { TROUBLE_BUTTONS } from "../../model/troubles.js";
import { DEVHUB_FORM, ARGV_SEEN } from "../../model/secretRef.js";
import {
	APPROVE_YES,
	DEVHUB_RAISES,
	DONE_YES,
} from "../../model/escalationKinds.js";
import { AGENT_STATUSES } from "../../model/agentStatus.js";
import { SWITCH_WORDS } from "../../model/layoutShape.js";
import { CHANGES_TOLD } from "../../model/row.js";
import { PRIVATE_FILE, PRIVATE_FOLDER } from "../../model/atomicFile.js";
import {
	SURFACE_BY_KIND,
	PROFILE_CHOSEN_BY,
} from "../../model/agentProfile.js";
import { TEXT_RULE } from "../../model/tellArguments.js";
import {
	REFUSED_ON_FILLED,
	SERVE_LOCAL_FILE,
	WORKS_ON_FILLED,
} from "../browser/policy.js";
import { PER_TERMINAL } from "../../model/terminalAccess.js";
import {
	OWN_BROWSERS,
	grantLabel,
	ALL_TYPING,
	EACH_FILL,
	OWN_SCREENS_READ,
	NO_OWN_BROWSER,
	LEADER_ASKS,
	whereGranted,
	ASK_AS_REFUSED,
	ACCESS_COLUMN,
	NOT_RECEIVED_FROM,
	PER_AGENT,
	EACH_HANDED,
	EACH_SSH,
	SSH_GRANT_OFF_SAYS,
	valueUnseen,
} from "../../model/grants.js";
import { AGENT_DOWNLOADS } from "../../model/browserFiles.js";
import { ownDirectory } from "../../model/profile.js";
import {
	CONFIG_SKILL_NAME,
	skillFileIn,
	skillsArgumentFor,
} from "../../model/skillFile.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AgentProfile } from "../../model/agentProfile.js";
import {
	groupRange,
	ASKING_STOPPED,
	QUESTION_NOT_STOPPED,
	WORK_STOPPED,
} from "../../model/injectedTexts.js";
import { ID_PREFIX_MIN } from "../../model/idNames.js";
import { PAGE_ID_LETTERS } from "../../model/pageId.js";
import { timeLength, limitLength } from "../../model/amounts.js";
import {
	LOGIN_CODE_MS,
	NAVIGATE_FOR,
	SCRIPT_DEFAULT_TIMEOUT_MS,
} from "../../model/browserVerbCards.js";
import {
	EXEC_TIMEOUT_MS,
	EXEC_RUNS,
	MAX_AGENT_WAIT_SECONDS,
	WAIT_ALL_DOES,
	WAIT_ANY_DOES,
	DEFAULT_READ_LAST,
	CLONE_CHOSEN,
	LOOP_SENT,
	ESCALATION_SAYS,
	switchedTo,
} from "../../model/verbCards.js";
import { WAIT_CHECK_MS } from "../../model/waitVerdict.js";
import {
	CLOSE_SCOPES,
	DEFAULT_TERM_WAIT_SECONDS,
	EDIT_KEY_WORDS,
	RELATIVES,
	SIGNALS,
	STARTING_SECONDS,
} from "../../model/paneCommands.js";
import { FIVE_HOUR_MINUTES, WEEK_MINUTES } from "../../model/usage.js";
import { ASK_TIMEOUT_MS } from "../questions/questions.js";
import { NUMBER_NOTATION } from "../../model/numberNotation.js";
import { CONFIG_SKILL_WHEN, configSkillText } from "./configSkill.js";
import {
	guiAgentInstructions,
	SCREENSHOT_OF_WORK,
	UNTOUCHED_BEFORE_FILL,
	FINISHED_WITH_LOOKS,
	PAGES_LOOKED_AT,
	LOST_PAGES,
	FROM_THE_TOP_AGAIN,
	HUMAN_CHECK,
	PASSWORD_NOT_TYPED,
	PASSWORD_NOT_PASSED,
	OWN_SCHEDULE,
	CHILD_COMMAND,
} from "./conversation/linkInstructions.js";
import { devhubCommandIs } from "./devhubCommand.js";
import {
	FIGURE_PURPOSE,
	PICTURE_PLACED,
	TIME_AXIS,
	VISUAL_RULE,
} from "../../model/figureGuide.js";
import {
	injected,
	WAITABLE,
	NAME_WITHOUT_AT,
	EVERYONE_HANDLE,
	CALLED_WHEN,
	ASKING_TOOLS,
	NEVER_COMES,
	SAY_THE_WAIT,
	WAITING_FIRST,
} from "../../model/injectedTexts.js";
import {
	PRESS_GOES_TO_THE_CLI,
	TEAM_NAMES_USED,
	TROUBLE_CHECKED,
	TROUBLE_IS,
	ESCALATION_IS,
	RAISE_NEW,
	sentBackWays,
	askHow,
	memberSkillKinds,
	memberSkillScreener,
	TROUBLE_WHEN,
	TROUBLE_CASES,
	TROUBLE_EXAMPLE,
	TROUBLE_APART,
	TROUBLE_BLOCKS,
	GOES_FIRST,
	EDITS_DRAFTS,
	SCREENED,
	doneReport,
	PLAN_FIRST_TITLE,
	NOTICE_SAYS,
	NOTICE_ACTED_ON,
	TROUBLE_SEPARATED,
	raiseTrouble,
	DEVHUB_LEFT_ALONE,
	TROUBLE_TAKES_OVER,
	TROUBLE_REWORDED,
	LISTED_APART,
	MASTER_FIRST,
	ASKED_PR_OVER,
	RECHECKED_WHEN,
	DONE_WHEN,
	GATE_ONLY_QUIETS,
	PLAN_AGREED,
} from "../../model/ruleCards.js";
import type { MachineSkill } from "../runtime/runtime.js";
import { DEFAULT_ACTION_ID, NO_ACTION } from "../../model/agentActions.js";
import { MASK_FORM } from "../../model/redactions.js";
import {
	PERMISSION_ASKED,
	ANSWERED_IN_DEVHUB,
	ALLOW_IN_PANE,
} from "../../model/requestChoices.js";
import { ONE_AGENT_PER_TASK } from "../../model/taskAgents.js";

/** What a command that asks the person does meanwhile. */
const WAITS_FOR_PERSON =
	"答えが来るまで待つ: 時間切れはなく、マスターが答えるまで続く。";
const READ_THE_REFUSAL = "断られたら理由を読み、繰り返さない。";

/**
 * When each skill beside `/devhub` is for: said in its own frontmatter, which
 * Claude is shown, and in the pointer Codex is given (`DEVHUB_SKILLS`).
 */
/** Where the person approves the use of a secret an Agent asked for. */
const APPROVED_ON_CARD =
	"あなたの会話に出る DevHub のカードのボタン、Mac なら続けて Touch ID";

const MEMBER_WHEN = `DevHub のタスクのメンバー (${CONTEXT_VARIABLE} に role=${MEMBER_ROLE}) として作業していて、エスカレーションを上げる前や完了を報告する前`;
const TERMINAL_WHEN =
	"ターミナルの用意・オープン・使用・クローズを頼まれたとき、隣のペーン (「ターミナルを開いて」「右のターミナル」「下のターミナル」「左の」「隣の」) を指されたとき、そこを読む・入力するとき、そこでサーバー・テスト・REPL を動かすとき";
const BROWSER_WHEN = `成果物のスクリーンショットを撮りたいとき (${FINISHED_WITH_LOOKS}、撮って報告に添える)、${PAGES_LOOKED_AT}とき`;

export interface DevhubSkill extends MachineSkill {
	/**
	 * `/devhub-config`'s SKILL.md (`configSkill.ts`), in the same root. This
	 * Mac's only: an SSH host's skill root has `/devhub` alone, since the
	 * settings are this Mac's (`devhub --tell skill --config` prints it there).
	 */
	readonly configSkillFile?: string;
}

/** The skills an Agent has by name. */
export type DevhubSkillName =
	| "devhub"
	| "devhub-member"
	| "devhub-terminal"
	| "devhub-browser";

/**
 * The on-demand skills beside `/devhub` in the same root, each its own
 * SKILL.md: a member's work, the terminal, the browser. Written on every
 * machine an agent runs on (an SSH host too), by name.
 */
export const DEVHUB_SKILLS: Readonly<
	Record<
		DevhubSkillName,
		{ readonly text: (cli: string) => string; readonly when: string }
	>
> = {
	devhub: {
		text: (cli) => devhubSkillText(cli),
		when: "マスターのメッセージが /devhub か $devhub で始まるとき、または DevHub の操作 (ワークスペースを開く、ほかのエージェントを始める・作業を渡す、ほかのエージェントの様子を見る・答える) を頼まれたとき",
	},
	"devhub-member": {
		text: (cli) => memberSkillText(cli),
		when: MEMBER_WHEN,
	},
	"devhub-terminal": {
		text: (cli) => terminalSkillText(cli),
		when: TERMINAL_WHEN,
	},
	"devhub-browser": {
		text: (cli) => browserSkillText(cli),
		when: `${BROWSER_WHEN} (使うのは DevHub のブラウザだけ。${NO_OWN_BROWSER})`,
	},
};

export function devhubSkillPaths(userDataPath: string): Required<DevhubSkill> {
	const root = join(ownDirectory(userDataPath), "agent-skill");
	return {
		root,
		skillFile: skillFileIn(root, "devhub"),
		configSkillFile: skillFileIn(root, CONFIG_SKILL_NAME),
		cli: join(root, "bin", "devhub"),
	};
}

/** Write the skill and its launcher. Called on every start: the paths in them move with the app. */
export function writeDevhubSkill(
	skill: Required<DevhubSkill>,
	launcher: string,
): void {
	mkdirSync(dirname(skill.skillFile), {
		recursive: true,
		mode: PRIVATE_FOLDER,
	});
	mkdirSync(join(skill.root, "bin"), { recursive: true, mode: PRIVATE_FOLDER });
	writeFileSync(skill.cli, launcher, { mode: 0o700 });
	for (const [name, one] of Object.entries(DEVHUB_SKILLS)) {
		const file = skillFileIn(skill.root, name);
		mkdirSync(dirname(file), { recursive: true, mode: PRIVATE_FOLDER });
		writeFileSync(file, one.text(skill.cli), { mode: PRIVATE_FILE });
	}
	mkdirSync(dirname(skill.configSkillFile), {
		recursive: true,
		mode: PRIVATE_FOLDER,
	});
	writeFileSync(skill.configSkillFile, configSkillText(skill.cli), {
		mode: PRIVATE_FILE,
	});
}

/** A skill's text, the command it is about and the file it is in. */
export interface SkillAnswer {
	readonly text: string;
	readonly cli: string;
	readonly skillFile: string;
}

/** `devhub --tell skill --config`: the `/devhub-config` SKILL.md, as written. */
export function configSkillAnswer(userDataPath: string): SkillAnswer {
	const skill = devhubSkillPaths(userDataPath);
	return {
		text: configSkillText(skill.cli),
		cli: skill.cli,
		skillFile: skill.configSkillFile,
	};
}

/**
 * `devhub --tell skill`: the SKILL.md `writeDevhubSkill` writes under
 * `userDataPath`, and the launcher it names — for an agent DevHub did not
 * start, which has no skill directory handed to it.
 */
export function devhubSkillAnswer(
	userDataPath: string,
	name: DevhubSkillName = "devhub",
): Omit<SkillAnswer, "skillFile"> {
	const skill = devhubSkillPaths(userDataPath);
	return { text: DEVHUB_SKILLS[name].text(skill.cli), cli: skill.cli };
}

/**
 * The profile an Agent on this machine is launched with: the person's own
 * arguments, then the one that makes `/devhub` a skill. Codex is told in its
 * thread instead (`codexDevhubInstructions`), so its argv is left alone.
 */
export function withDevhubSkill<T extends Pick<AgentProfile, "kind" | "args">>(
	profile: T,
	skill: DevhubSkill | undefined,
): T {
	if (skill === undefined) return profile;
	const flag = skillsArgumentFor(profile, skill.root);
	if (flag === undefined) return profile;
	return { ...profile, args: [...profile.args, flag] };
}

export function codexDevhubInstructions(skill: DevhubSkill): string {
	return [
		...Object.entries(DEVHUB_SKILLS).map(
			([name, one]) =>
				`DevHub のスキル /${name}: ${one.when}は、${skillFileIn(skill.root, name)} を読んで従う。`,
		),
		`どれも \`"${skill.cli}" --tell\` コマンドの使い方を書いている。`,
		...(skill.configSkillFile === undefined
			? []
			: [
					`DevHub の設定のスキル: マスターのメッセージが /${CONFIG_SKILL_NAME} か $${CONFIG_SKILL_NAME} で始まるとき、または ${CONFIG_SKILL_WHEN}は、${skill.configSkillFile} を読んで従う。`,
				]),
	].join(" ");
}

/**
 * Everything a Codex GUI Agent's thread is told: the `/devhub` skill's
 * pointer once the skill is written on the Agent's machine, any further
 * skill's pointer this Agent alone has (the orchestrator's,
 * `orchestrator/orchestratorSkill.ts`), and always how to link files.
 */
export function codexGuiInstructions(
	skill: DevhubSkill | undefined,
	more: readonly string[] = [],
): string {
	return [
		...(skill === undefined ? [] : [codexDevhubInstructions(skill)]),
		...more,
		guiAgentInstructions(skill?.cli),
	].join("\n\n");
}

export function devhubSkillText(cli: string): string {
	return `---
name: devhub
description: DevHub (このエージェントが動いているアプリ) を操作する - ワークスペースを開く、エージェントを始める、GitHub の Issue を良いブランチ名で新しいエージェントに渡す、ほかのエージェントを見守る・メッセージを送る・質問に答える・止める・再起動する・再開する (1 つのセッションから複数を指揮する)。リーダーのスキルで、マスターに DevHub の操作を頼まれたエージェントも使う。マスターが /devhub と言ったとき、または DevHub に別のエージェントやワークスペースをはっきり求めたときに使う。メンバー自身の作業は /devhub-member、ターミナルと隣のペーン (右のターミナル、下のターミナル) は /devhub-terminal、ブラウザは /devhub-browser (成果物のスクリーンショットを撮る、${PAGES_LOOKED_AT}。${OWN_BROWSERS}は使わない)。サブエージェントには使わない: 「サブエージェントで」「use a subagent」や並列の助っ人は自分の CLI のサブエージェントで、DevHub のエージェントではない。
---

# /devhub - ここから DevHub を操作する

あなたは DevHub の中で動いている。動いている DevHub にはコマンドで話す。${devhubCommandIs(cli)}引用符は、パスに空白があり得るから。例: \`"${cli}" --tell agent list\`。どれもマスターが DevHub の画面でできることで、それをマスターのために行う。

**DevHub が始めたのでないとき** (Claude Desktop など、シェルコマンドを実行するほかのツール。\`devhub --tell skill\` でこれを読んでいる): 以下はすべて同じように動き、違いは 3 つ。\`--tell\` の直後に \`--as NAME\` で名乗る (\`devhub --tell --as claude-desktop agent list\`): 質問に答えた者の名になり、\`agent wait --any\` の既読もこの名で数える。名乗らなければ外からの呼び手はすべて同じ "external" になる。自分のワークスペースがないので、\`--workspace\` を取るところでは必ず渡す (\`pane\` と \`term\` も。/devhub-terminal)。マスターのペーンでは、エージェントと同じくマスターに確認が行く。

**/devhub で頼まれたら任せる。自分では作業しない。** 「/devhub この Issue をやって」は、ほかのエージェントにそれを始めさせて報告すること。自分のセッションでその Issue のコードを編集し始めない。

**サブエージェントは DevHub のエージェントではない。** マスターがサブエージェントや助っ人、並列の作業者を使うよう言ったら (「サブエージェントで」「use a subagent」「並列で」)、自分の CLI の仕組み (Claude Code なら Agent / Task ツール、Codex なら自身のサブエージェント) か、子エージェント (下) を使い、作業はこのセッションに置く。\`agent new\` で DevHub のエージェントを始めるのは、マスターが /devhub と言ったとき、DevHub に別のエージェント・ペーン・ワークスペース (マスターが見て話せる新しいエージェント) をはっきり求めたとき、Issue を渡すときだけ。

結果を解析するなら \`--tell\` の直後に \`--json\`: \`devhub --tell --json agent list\`。1 つのコマンド (か \`task\` のような名詞) の説明は \`devhub --tell <コマンド> --help\`、全リファレンスは \`devhub --tell help\` (長い)。

**子エージェント: 自分の作業の一部を別のエージェントに頼む。** \`${CHILD_COMMAND}\` で、同じフォルダ・同じプロファイルの子が始まり、その最後の返答がコマンドの出力になる。子はあなたの会話の中にサブエージェントとして出て、終わると閉じる。別のモデルや別の CLI に頼むなら \`--profile <id>\`、待たずに進めるなら \`--background\` (答えはメッセージで届く)、続きを頼むなら答えの末尾にある \`--resume <session>\`。子はこの会話を知らないので、目的・範囲・読むべきファイル・答えてほしい形を \`--text\` に書く。

**選択はすべて明示する。** 何かを始めるコマンドに既定はない: \`agent new\` には \`--workspace\`、\`--profile\`、\`--managed\` か \`--unmanaged\` が要る。\`issue assign\` には \`--branch\` か \`--root\`、\`--profile\`、\`--action\`、\`--managed\` か \`--unmanaged\` が要る (\`--managed\` はリーダーが管理するエージェント。マスターのためにほかの者が始めるなら \`--unmanaged\` で、\`--task\` も付けない: タスクのエージェントはリーダーのもの)。${ONE_AGENT_PER_TASK}で、\`--task\` は開いているエージェントのいるタスクでは断られる。値は先に \`profile list\` と \`issue actions\` で見る (W は \`workspace list\`)。プロファイルは自分で選ぶ: 毎回、それぞれの${PROFILE_CHOSEN_BY}で (得手不得手は説明にある)。タスクやリーダーのエージェントには \`member: yes\` のものだけ (素のもの、GUI がないもの、上限に達したものは断られ、使えるものが示される)。どれかが欠けた呼び出しは何もせず、足りないフラグとその値を言う。${SURFACE_BY_KIND}。画面でピッカーを開いたりマスターの画面を奪ったりする \`--tell\` コマンドはない: 始めたものはサイドバーに選ばれずに出て、そこへ移るのは \`focus\` (マスターが見せてと言ったとき) だけ。

## 見回す

    devhub --tell workspace list            # id、名前、フォルダ、ブランチ、ワークツリー、Issue、PR、未解決の会話、CI、エージェント
    devhub --tell --json workspace show W   # 1 つのワークスペース: Issue (レーン)、PR (ドラフト、レビュー判定)、未解決の会話、CI の件数、fetchedAt (null: 不明)
    devhub --tell agent list [--workspace W] # id、名前、種類、状態、未読、開いている依頼、meta
    devhub --tell profile list              # プロファイル: id、種類、GUI か TUI か、使えるか、プランの残り、member: yes/no、得意なこと
    devhub --tell issue actions             # Issue のアクション: id、ラベル、文言 (と ${NO_ACTION})
    devhub --tell board                     # 開いているタスクの一覧

W はワークスペースの id、フォルダのパス、名前、または \`scratch\`。パスはあなたが動いているマシンのもの (SSH ホストならホストの)。どのワークスペースも開いていないパスも、\`agent new\`、\`session list\`、\`agent resume\` にはそのフォルダとして通る: \`agent new\` はそれを (選ばずフォーカスもせず) 開いてそこで始める。クローンの本体に \`--branch\` と \`--worktree-name\` を付ければ、クローンは開かずにそのワークツリーを作って開く。ほかのコマンドには先に開いておく (\`workspace open PATH\`)。エージェントは id (${String(ID_PREFIX_MIN)} 文字以上の一意な先頭でよい) か名前で指す。状態は ${AGENT_STATUSES.join("、")} のどれか (waiting: 誰かを待っている)。

## ワークスペースを開いてエージェントを始める

    devhub --tell workspace open ~/src/app
    devhub --tell agent new --workspace ~/src/app --profile claude --unmanaged --name "API 修正" --prompt "api/ の落ちているテストを直してください"

\`workspace open\` はワークスペースの id を返す。プロファイルはマスターが設定したもの (\`profile list\`)。GUI で始まったものはトランスクリプトを読める。\`--prompt\` は新しいエージェントの準備ができたら入力される (なければ idle で待つ)。長いものは \`--prompt -\` で標準入力から渡す。\`agent rename A NAME\` (\`agent rename A --clear\` で外す) はエージェントに名前を付ける (自分にも)。

## GitHub の Issue (や PR) を新しいエージェントに渡す

    devhub --tell issue actions
    devhub --tell issue assign https://github.com/OWNER/REPO/issues/123 --branch feature/123-fix-login-timeout --profile claude --action ${DEFAULT_ACTION_ID} --unmanaged --name "123 ログイン修正"

- まず Issue (題と本文。例: \`gh issue view\`) を読み、短く中身の分かるブランチ名を選ぶ: \`feature/<番号>-<数語>\`、小文字、語は \`-\` でつなぐ (例: \`feature/123-fix-login-timeout\`)。\`/\` の直後は Issue 番号: DevHub はそれでワークスペースを Issue に結びつける。コードとは別のリポジトリ (トラッカー、\`--repo\` 付き) の Issue は GitHub の書き方どおり完全に書く: \`feature/OWNER/TRACKER#123-fix-login-timeout\` (番号だけだとコードのリポジトリの #123 になり、それのないブランチは断られる)。ワークツリーのフォルダにもトラッカーが入る (\`<repo>_OWNER-TRACKER-123\`)。PR ならその PR のブランチ (\`gh pr view N --json headRefName\`)。どちらでも新しいエージェントはその項目に結びつく (meta \`issue=<URL>\`。DevHub が書く): リーダーにとって Issue と PR は同じ種類の項目。ほかの方法で始めたエージェントは \`agent meta A set issue <URL>\` で結びつける。
- コードのリポジトリは、\`--repo ${REPOSITORY_URL_FORM}\` で別のもの (コードが別にあるトラッカーの Issue。\`--task\` ならタスクのワークスペースが決める) を指さない限り Issue のもの。DevHub はそのクローンを探す: ${CLONE_CHOSEN}。複数ある、または 1 つもないときは、各クローンとそこに開いているワークスペースを添えて断られる: \`--workspace W\` (どのマシンでもよい。そのリポジトリのもの) で選ぶ。ワークスペースがなければ先に \`workspace open <path>\` で開く。\`--branch\` はそのブランチのワークツリーを、クローンの隣の \`--worktree-name <folder>\` に作る (あれば開く)。\`--root\` はクローンそのもので作業する (\`--branch\` 付きならそのブランチに切り替え、なしなら今のまま)。
- \`--action\` は \`issue actions\` のどれか (\`${NO_ACTION}\` なら何も伝えない)。その文言が新しいエージェントの最初のメッセージになる。
- \`--prompt "..."\` で新しいエージェントへの指示 (範囲、制約、マスターの言ったこと) を足す。\`--editor-only\` はエージェントなしでエディタを開く (エージェントについてのフラグは付けられない)。
- \`--name "..."\` は \`agent new --name\` と同じく最初から名前を付ける (なければ DevHub のラベル)。
- 管理下のエージェントやリーダーが呼ぶときは DevHub は何も名付けない: \`--branch\`、\`--worktree-name\` (\`--root\` では不要)、\`--name\` が必須で、クローンの本体での \`agent new\` にも \`--branch\` と \`--worktree-name\` が要る。名前はすべて自分で決める。
- \`--branch\` があると、まず \`origin\` を 1 度 fetch する。失敗すると git の理由を添えて止まる。\`--offline\` は、このマシンの写しで作業してよいとマスターが言ったときだけ付ける。

済んだら、どのエージェントが引き受けたか (id、ワークスペース、ブランチ) をマスターに伝える。

## Issue がまだない作業 (例: ログを調べて Issue を書く)

    devhub --tell workspace open ~/src/REPO --worktree investigate-api-500s --worktree-name REPO_investigate-api-500s
    devhub --tell task new --title "API 500 エラーの調査" --scope src/api/     # id を出す (ここでは 12)
    devhub --tell agent new --workspace ~/src/REPO_investigate-api-500s --profile claude --managed --task 12 --name "API 500" --prompt "..."

\`--worktree\` は、まだなければブランチ (origin の既定から) とそのワークツリーを、クローンの隣の \`--worktree-name\` のフォルダに作る (リーダー側では必須。マスター自身の既定は \`<repo>_<branch>\`)。名前は作業から付け、Issue 番号は入れない: \`investigate-<数語>\`。Issue を出したら URL をリーダーに伝える: 作業はその Issue のために作るタスクで続く (${TASK_ISSUE})。

## ほかのエージェントを見守る

    devhub --tell agent wait A --until any --timeout 300   # A が止まったら返る (idle、waiting、error)
    devhub --tell agent read A --last ${String(DEFAULT_READ_LAST)}                   # トランスクリプトの末尾 (GUI エージェント)
    devhub --tell agent ask A --text "…"                   # A の会話について横で聞く。A の番は止まらず、会話にも残らない (GUI エージェント。許可「${grantLabel("ask_agents")}」が要る。${LEADER_ASKS})
    devhub --tell agent read A --since CURSOR              # 前回読んだあとの分だけ
    devhub --tell agent read A --entry ID                  # 切り詰めた 1 件を全文で (--full: すべて)

\`agent read\` は最終行にカーソルを出す (\`cursor ...\`。JSON では \`cursor\`)。次はそれを \`--since\` に渡す。待つのは \`agent wait\` で。短い間隔でポーリングしない。

## 話しかける

    devhub --tell agent send A --text "空の場合のテストも足してください。"
    devhub --tell agent send A --text - < message.md   # 長い文は標準入力から
    devhub --tell agent interrupt A
    devhub --tell agent goal A --text "全テストが通るまで直す"   # 目標: 達成までエージェントが自分で続ける
    devhub --tell agent goal A clear                      # 目標を外す (Claude Code 以外は pause・resume も)
    devhub --tell agent loop A --every 30m --text "CI を見て、落ちていたら直す"   # 繰り返し: 同じ指示を 30 分ごとに送る (pause・resume・stop)

**${TEXT_RULE}。** フラグのない文は断られる (\`agent send A --text "…"\` と書く)。

### 典型的な使い方 (リーダーやメンバーがよく使う形)

    devhub --tell agent send A --text "レビューの指摘 3 件を直して、直したら教えてください。"
    devhub --tell trouble new --title "CI の待ちが不当と判定された" --body - --task 12 < trouble.md   # 困りごと (マスターへの問いではない)

作業中のエージェントへのメッセージは、マスターの入力欄と同じく番が終わってから届く。ターミナルのエージェントには idle になってから入力される。読む・割り込む・答えるには GUI のエージェントが要る。

## あとで、または繰り返し (自分の繰り返し)

    devhub --tell agent loop --every 45m --times 1 --text "デプロイが終わったか確かめ、結果を書く"   # 45 分後に 1 回だけ
    devhub --tell agent loop --every 10m --text "CI を見る。通ったら agent loop stop"                 # 10 分ごと
    devhub --tell agent loop --text "レビューの返事を見る"                                            # 間隔は毎回自分で決める
    devhub --tell agent loop next 20m                                                                 # 次は 20 分後
    devhub --tell agent loop stop                                                                     # 終える

エージェントの名前を省くと自分のこと。DevHub が時間になったら指示をメッセージとして送る。${LOOP_SENT}。DevHub が再起動しても続く。\`sleep\` で番を引き延ばしたり、${OWN_SCHEDULE} を使ったりしない: ${IDLE_CLI_STOPPED}、その予定は動かない。設定したら、いつ何をするかを答えに書いて番を終える。${ONE_LOOP}で、マスターが入力欄の上で見て止められる。用が済んだら自分で \`stop\` する。マスターやほかのエージェントが設定した繰り返しを自分のもので置き換えることはできない。

## グループ (そのメンバーのとき)

マスターはワークスペースの GUI エージェントを 1 つのグループ (グループ タブ) に入れられる。\`${groupRange("N", "M")}\` で始まるメッセージがあなたのグループの番: 前の番からグループで言われたことすべて (マスターのメッセージと各メンバーの最終テキスト。ツール呼び出しやその出力は入らない) を、古い順に全文で運ぶ。

- **返答の最終テキストがあなたの発言**: グループの全員に、次のグループの番の先頭で全文が届く。番の中でしたほかのことは届かない。
- **${CALLED_WHEN}呼ぶ**: 発言に \`@handle \` と書く (後ろに空白。\`@${EVERYONE_HANDLE}\` は全員) と、その者に番が来る。${NAME_WITHOUT_AT}ない。番の中でコマンドでも呼べる: \`devhub --tell group ask <handle> [<handle>...]\`。本文は取らず (読まれるのはあなたの最終テキスト)、すぐに答える: 予約した (ラウンドの残り予算付き)、もう番が来る、保留 (予算切れ。マスターが決める)。誰も呼ばなければ発言権はマスターに戻る。足すことがなければ一行でそう言う。
- **番は 1 人ずつ**: グループのせいで 2 人が同時に作業することはない。手を動かす作業を誰がするかはマスターが決める。
- **ほかのメンバーへの \`agent send\` は断られる**: グループが通り道。\`agent read\` と \`agent wait\` は使える。
- \`devhub --tell group show\` でグループ (メンバー、次の番、ログ) を出す。

## 質問に答える

    devhub --tell agent requests A
    devhub --tell agent answer A REQUEST_ID --option 2
    devhub --tell agent answer A REQUEST_ID --text "PostgreSQL を使う"
    devhub --tell agent answer A REQUEST_ID --q 1 --option 2 --q 2 --option 1 --option 3 --q 3 --text "PostgreSQL を使う"
    devhub --tell agent forward A REQUEST_ID --note "マスターにしか決められない"   # リーダー: 管理下のメンバーの質問をマスターのボードへ

管理下のメンバーの質問ツールは、${ASKING_STOPPED}。${QUESTION_NOT_STOPPED}: \`agent answer\` も \`agent forward\` (マスターの答えはその質問に届く) もせずに番を終えると戻ってくる。

1 つの依頼に複数の質問があり得る (Claude は一度に 4 つまで): \`agent requests\` は各質問を \`--q N\` として、その中で番号を振った選択肢と、複数選べるか (\`multiSelect\`)、自分の言葉を取るか (\`--text\`) を示す。1 回の呼び出しで全部に答える: \`--q\` のあとにその質問の \`--option\` と \`--text\`。答えない質問は \`--q\` を置かなければ、答えがないとエージェントに伝わる。依頼への答えは 1 回だけなので、あとから足せない。

ここで答えられるのは質問 (AskUserQuestion 形式) だけ。${PERMISSION_ASKED} (ツールを実行してよいか) は「${ANSWERED_IN_DEVHUB}」と出る: マスターが決めること。マスターに伝え、回避しようとしない。マスターの意向が分からなければ、答えずにマスターに聞く。あなたの答えは、そのエージェントのトランスクリプトに、あなたが devhub CLI で答えたものとして残る (リーダーの答えはマスター自身のものとして残る)。

## ほかのエージェントを指揮する

マスターに複数の DevHub エージェントを動かす・まとめるよう頼まれたら、これを繰り返す:

    devhub --tell --json agent list                # または agent show A (1 つを詳しく)
    devhub --tell --json agent wait --any [A B ...] [--workspace W] --timeout ${String(MAX_AGENT_WAIT_SECONDS)}
    devhub --tell --json agent read A --since SINCE # wait の since (null なら --last ${String(DEFAULT_READ_LAST)})
    devhub --tell agent answer A REQ --option 1     # 質問だけ
    devhub --tell agent send A --text "次の手順 ..."
    # ... そしてまた wait --any

\`agent wait --any\`: ${WAIT_ANY_DOES}。だから待ち直す前に必ず読む。\`agent wait --all\`: ${WAIT_ALL_DOES}。

- **${PERMISSION_ASKED}はマスターのもの。** wait が報告したら、DevHub がエスカレーションとしてマスターに上げる。ほかを進める。承認しようとしない。${PRESS_GOES_TO_THE_CLI}。届いた言葉はリーダーが \`agent answer\` で渡す。
- \`agent stop A\` は終わった・おかしくなったエージェントを止める。\`agent restart A\` は同じセッションで CLI を始め直す (固まったとき、設定を変えたあと)。\`agent restart A --profile P\` は同じ CLI の別のプロファイル (\`profile list\`) で、会話とペーンを保って始め直す (${switchedTo("P")}。会話を引き継げない CLI では答えがそう言う。別の CLI のプロファイルは断られる: 新しいエージェントを始める)。どちらも走っている番を止める。自分は止めることも再起動することもできない。番だけを止めるなら \`agent interrupt A\`。
- ワークスペースを閉じる (画面の「${CLOSE_WORKSPACE}」と同じ。自分のものは閉じない):

      devhub --tell workspace close W --worktree keep --agents stop --terminals close --discard-unsaved

  各フラグは画面が聞く問い 1 つに答え、その問いがあるときは必須 (\`--worktree remove\` はワークツリーのフォルダを消す)。まずフラグなしで実行する: 何も閉じず、残っている問いを並べる。マスターのエージェントを止めたり保存していない作業を捨てたりする前にはマスターに聞く。
- \`session list [--workspace W] [--meta K=V]...\` は過去のセッションを (止まったエージェントが持っていた meta 付きで) 並べる。\`agent resume ID [--name N]\` はその 1 つを新しい GUI エージェントで続ける (名前と meta も戻る)。\`session meta ID [set K V | unset K]\` は止まったものに印を付ける。\`session list --workspace PATH\` (開いていないフォルダをパスで) や \`--all\` で自分のワークスペースの外も見る。\`agent resume\` は閉じたフォルダをフォーカスせずに開く。
- リーダーは作業をタスクとして持つ (\`task list\`、\`task show T\`)。どこで止めたかは自分の返答で言う。
- **リーダーの片付け。** リーダー (メインのリーダー、その CLI のサブエージェント、fork) は、何も走っていないタスクを \`task drop\` で落とせる (DevHub がそのエージェントを止め、ワークツリーを消す)。先にリンクとエージェントを、作業を引き継ぐタスクへ移す。使うのは作業を変えない整理だけ: 重複するタスクや Issue をまとめる、タスクを分ける・合わせる、題を直す、並べ直す (\`task priority\`)、依存を直す (\`task deps set\`)。完了は、ワークフローが許すところ (\`done\` のある状態、またはワークフローなし) で \`task done T --body -\` で言う: マスターの「${DONE_YES}」で閉じる (\`done = "self"\` か \`"auto"\` の状態なら確かめずにすぐ閉じる)。
- **始めたエージェントに印を付ける**: \`--meta\` を付けられるのは \`agent new\` と \`issue assign\` (印を付ける) と \`agent list\`、\`session list\` (印で絞る) だけ (\`task new\` などには付けない)。\`agent new\` と \`issue assign\` に \`--meta role=reviewer\` のように付け、あとで \`agent list --meta role=reviewer\` で探す。\`parent\` は${PARENT_IS} (${LEADERS_PARENT}。\`agent list --meta parent=<id>\` で探せる)。\`agent meta A [set KEY VALUE | unset KEY]\` はエージェントの組を読む・変える (行のツールチップに出る)。自分の id は \`${DEVHUB_VARIABLES.origin}\` の最後の欄。

## 数

${NUMBER_NOTATION}

## シークレットの要るコマンド (API トークンなど)

API トークンやパスワードを自分で探したり、引数に書いたり、ファイルに書き出したりしない。マスターが \`[secrets] for_agents\` に書いた参照 (\`${DEVHUB_FORM}\` など) だけを、DevHub にプログラムへ渡してもらう: 環境変数なら \`--env 変数=参照\`、標準入力なら \`--stdin 参照\`。${valueUnseen("あなた")}。出力の中の値は \`${MASK_FORM}\` に伏せられて返る。

    devhub --tell secrets exec --env GITHUB_TOKEN=devhub://local/github-token -- gh api user   # 変数から読むプログラムに
    devhub --tell secrets exec --stdin devhub://local/api-header -- curl -sS -H @- https://api.example.com/v1/items   # 参照にヘッダーの行全体 (Authorization: Bearer …) があり、curl は -H @- で標準入力から読む

- **値は引数に入れない。** ${ARGV_SEEN}。引数の中の参照は展開されず、断られる。シェルが \`curl -H "Authorization: Bearer $TOKEN" …\` のように変数を引数に展開するのも、値を引数に入れるのと同じなのでしない: 変数か標準入力から自分で読むプログラムに渡す。
- ${EACH_HANDED} (承認は${APPROVED_ON_CARD}。カードはあなたのリクエストではなく、あなたには読めも答えられもしない)。${WAITS_FOR_PERSON}承認の画面にはあなたの名前、参照、コマンド全体、作業フォルダが出る: 何のためのコマンドか分かる形で頼む。${READ_THE_REFUSAL}
- **「${grantLabel("secrets_for_programs")}」の許可が要る** (マスターが${whereGranted("あなた")}で付ける。決めるのはマスターだけ)。ないと断られる: ${ASK_AS_REFUSED}、値を別の方法で手に入れようとしない。
- 参照が \`[secrets] for_agents\` にないと断られる: 断りの言葉のとおり、マスターに加えてもらうよう頼む。
- \`op://…\` の参照は 1Password から読む。そのとき 1Password もマスターに承認 (Touch ID) を求めることがある。1Password の断り (op が見つからない、サインインしていない、承認されなかった、項目がない) も、その言葉のとおりマスターに一度頼み、繰り返さない。
- ${EXEC_RUNS} (環境はそのマシンのログインの環境)。終了コードが 0 でなければ devhub も失敗し、出力はそのまま返る。${timeLength(EXEC_TIMEOUT_MS)}で止められる。マスクは値そのものとよくある符号化 (URL、JSON、base64、hex) だけを見つける: 値を加工して出力しない。

## SSH (パスワード、鍵)

このマシンで動くあなたの \`ssh\` (\`git\` の ssh も) には、DevHub が設定済み: \`SSH_AUTH_SOCK\` はあなた専用の DevHub の ssh-agent (マスターの \`[[ssh.keys]]\` の鍵と、マスター自身のエージェントの鍵)、\`SSH_ASKPASS\` は \`devhub --tell secrets askpass …\` (\`SSH_ASKPASS_REQUIRE=force\`)。ssh が何か聞くと、DevHub がマスターに尋ねる (あなたの会話に質問のカードが出る。答えられるのはマスターだけで、時間切れはない)。パスワード (\`<user>@<host>'s password:\`) は、マスターが登録したオリジン \`ssh://<ホスト>\` のログイン情報から選ぶか、その場で入力する。サーバーの問い (確認コードなど) はマスターが入力する。値は ssh が読むもので、あなたが読むものではない。鍵のパスフレーズは ssh には決して渡らない: マスターが入力すると DevHub のエージェントが鍵を開いて持ち、その ssh は終わるので、断りの言葉のとおり同じコマンドをもう一度実行する (今度は聞かれず、署名の承認だけになる)。パスフレーズのある \`[[ssh.keys]]\` の鍵は初めから DevHub のエージェントが持つ。

- **これらの変数を変えたり消したりしない。** \`secrets askpass\` を自分で実行しない (ssh が実行する。自分で実行して値を読むのは、値を別の方法で手に入れることと同じ)。${PASSWORD_NOT_PASSED}。
- ${EACH_SSH} (DevHub の鍵での署名も同じ)。パスワードの承認は覚えられず、毎回尋ねられる (渡す先が ssh だと確かめられないため)。「${grantLabel("ssh")}」の許可が要る (マスターが${whereGranted("あなた")}で付ける)。ないと、パスワードも署名もほかの問いも断られる (断りの言葉は ssh の標準エラーに出る): ${ASK_AS_REFUSED}、別の鍵も探さない。許可がないあいだ、鍵は一覧に出るが署名はされず、鍵のコメントが \`${SSH_GRANT_OFF_SAYS} …\` になる (\`ssh-add -l\` や、ssh の \`signing failed for … from agent: agent refused operation\` の行に出る)。それを見たら、許可をマスターに一度頼む。マスター自身の ssh-agent の鍵 (1Password など) での署名も、同じ許可と同じ承認が要る。
- **初めてのホストの鍵** (\`Are you sure you want to continue connecting\`) は、DevHub が指紋をマスターに見せ、マスターが受け入れたときだけ進む。**ホスト鍵が変わっていた** (\`REMOTE HOST IDENTIFICATION HAS CHANGED\`) ときは誰もボタンでは受け入れられない: 成りすましのおそれがあるので、\`StrictHostKeyChecking=no\` や \`ssh-keygen -R\` で自分で通そうとせず、ssh の言葉をそのままマスターに伝えて止まる。HTTPS の git が聞く \`Username\` や \`Password\`、PIN などには DevHub は答えない (断りの言葉に次にすることがある)。
- **あなた専用のソケットにつなげるのは、あなたのペーンから始まったプロセスだけ。** DevHub はつないできたプロセスを確かめ、ほかのエージェントのプロセスや、\`nohup\`・二重の fork で切り離したプロセス (親が init になったもの) からの接続は丸ごと断る (ssh には「agent refused operation」と出て、DevHub の鍵もマスター自身のエージェントの鍵も渡らない)。ほかのソケットを使わず、ssh はあなたのコマンドから直接実行する。DevHub 自身の ssh 用のソケットでは、DevHub が始めた ssh 以外に DevHub の鍵は見えない。
- 鍵に \`hosts\` があると、その鍵はそのホストにだけ使える (ほかのホストでは出てこない)。ssh のエージェント転送 (\`-A\`) の先では DevHub の鍵は使えない。
- どの ssh-agent を使うかは ssh の設定 (\`~/.ssh/config\` のそのホストの \`IdentityAgent\`) が決める。DevHub の設定にはない。あなたの \`SSH_AUTH_SOCK\` から届くのは、DevHub の鍵と、DevHub を起動したときの \`SSH_AUTH_SOCK\` のエージェントの鍵。\`-o IdentityAgent=…\` や別のソケットで DevHub を通らずに署名させようとしない (マスターの承認を避けることになる)。

## そのほか

    devhub --tell command list        # DevHub のコマンド (id 付き)
    devhub --tell run next_agent      # id で 1 つ実行 (ピッカーを開くものは断られる)
    devhub --tell focus A             # DevHub でエージェント (かワークスペース W) を選ぶ
    devhub --tell notify --text "エージェント X が移行を終えました"
    devhub --tell usage               # 各 CLI のプラン上限 (${timeLength(FIVE_HOUR_MINUTES * 60_000)}・${timeLength(WEEK_MINUTES * 60_000)}の %、リセット)。サイドバーと同じ
    devhub --tell usage --by agent    # 今の ${timeLength(FIVE_HOUR_MINUTES * 60_000)}枠で誰がどれだけトークンを使ったか (--since today|week|7d|12h、--cache weighted)

コマンドが失敗したら、メッセージが理由を言う: 同じことを繰り返さず引数を直す。${TROUBLE_CASES.join("、")} (${TROUBLE_EXAMPLE}) ときは、誰でも困りごとを上げてよい: \`${raiseTrouble("T")}\` (どのタスクの話でもなければ \`--no-task\`)。${TROUBLE_CHECKED}。${DEVHUB_LEFT_ALONE}。${TROUBLE_APART} (その別タスクがあなたのタスクを名指す)。続けられないときだけ \`--blocking\`: あなたのタスクに置かれ、${TROUBLE_BLOCKS}。${TROUBLE_TAKES_OVER} (誰にも知らされず、上げ直しも要らない)。その間に上げたものも下書きで待つ。止めている困りごとを${TROUBLE_SEPARATED}。困りごとはマスターが扱う (どれにもある 2 つのボタン「${TROUBLE_BUTTONS.retry}」か「${TROUBLE_BUTTONS.close}」) まで残る。${TROUBLE_REWORDED}。

取り違えない 2 つの名詞: ${ESCALATION_IS}。${TROUBLE_IS}。
書き方は同じで、\`<noun> new\` で上げ、\`<noun> show N\` で 1 つ読む (\`trouble show 3\`)。開いている困りごとは \`trouble list\`。${LISTED_APART}。
`;
}

export function memberSkillText(cli: string): string {
	return `---
name: devhub-member
description: DevHub のメンバー (リーダーがタスクに付けたエージェント) のためのスキル - 誰が誰か、エスカレーションをいつどう上げるか (ただの問い、--step で工程の承認。マスターにそのまま見せられる文で)、待たないこと、PR や Issue をタスクに付けること。${MEMBER_WHEN}に使う。
---

# /devhub-member - DevHub でのメンバーの仕事

${devhubCommandIs(cli)}

**チーム**: マスターは DevHub を使う本人。リーダーは Orchestrator 行のセッションとその fork で、タスクを計画し、エスカレーションにマスターの代わりに答える。メンバー (あなた) はタスクの作業をする。誰かの言葉は話し手から始まる (\`${injected("master_prefix")}\`、\`${injected("leader_prefix")}\`、DevHub が規則で出す通知は \`${injected("system_prefix")}\`)。${MASTER_FIRST}。${TEAM_NAMES_USED}。

## エスカレーション

**自分で決められないことだけを上げる。** エスカレーションはマスターへの 1 つの問いで、種類を名前で選ぶことはない: ${askHow()}。

${memberSkillKinds()}

取り消せる選択はあなたのもの: 決めて、報告で言う。

**マスターにそのまま見せられる文で書く** (マスターに出るものは書き直されない): ${ESCALATION_SAYS}。「前回」「先ほど」「上記タスク」や番号だけの PR・Issue は書かない。題は事柄を言葉で言う。
**見せる**: エスカレーションと完了の報告の${VISUAL_RULE}。${FIGURE_PURPOSE}。順序や競合なら ${TIME_AXIS}。${PICTURE_PLACED}。画面は /devhub-browser の \`take-screenshot\` で撮り、示されたファイルを Read して確かめる。何を示すかは言葉でも添える。
答えが選べる質問には \`--option\` で選択肢を付けてください。マスターはボタンで答えられます。
${NUMBER_NOTATION}

${memberSkillScreener()}
差し戻されたら、下のとおり理由に返事をするか、自分で進める。リーダーに回ったものは、リーダーが文面だけで (あなたのトランスクリプトは読めない) 決めるか、足りないものを書いて差し戻すか、マスターにしか決められなければボードに出す。

**マスターの答えは、ただの承認や選択、この問いだけの答えならそのまま届き (\`${injected("master_prefix")}…\`)、異を唱えるものやほかにも当てはまる理由のあるものはリーダーを通して届く** (\`${injected("leader_prefix")}…\`)。CLI の${PERMISSION_ASKED}には、その場に答えが入る。**CLI の${ASKING_TOOLS} は使わない**: Orchestrator に管理されている間は、${ASKING_STOPPED} (マスターとの直接の会話の間を除く)。

**上げたもの (\`escalation new\`、\`task done\`、\`escalation reraise\`) はまずタスクの下書きで、あなたの番が終わると出る。** それまでは作業を続け、\`escalation edit 12 --title T --body - < escalation.md\` で直せる。もう 1 つ上げても断られない。タスクに出るのは 1 つずつで、強いもの (${GOES_FIRST.join("、")}: ${DEVHUB_RAISES}) が出ると下書きに戻って待つ (取り下げではない。上げ直さなくてよい)。

**出ているエスカレーションは、あなたが止まっている間だけ続く。** あなたが動き出すと (CI・レビュー・コメント・指示が届いた、マスターが書いた、何でも) DevHub が取り下げて伝える。${RECHECKED_WHEN}も取り下げられる (DevHub の外で済んでいることが多いので、確かめ直す)。${ASKED_PR_OVER}も取り下げられる (答えはもう要らない)。古くなったから取り下げられることはなく、タスクが閉じれば一緒に閉じる。
まだマスターが要り、文面がそのままでよいなら、同じ文面のまま上げ直す (題も添付もすべてそのまま。文面は変えられない):

    devhub --tell escalation reraise 12

**スクリーナーに差し戻されたら、理由に返事をする** (同意できなければそう言う。黙って同じものを上げ直さない): \`${injected("system_prefix")}…\` で理由が届く。${sentBackWays("12")} 返事と前の理由は繰り返した分だけスクリーナーに渡る。前の文面は渡らない。

**文面を変えるなら上げ直さない**: 別のエスカレーションとして ${RAISE_NEW}。読む者は前の文面を知らない。答えが出たものの続きも同じく \`escalation new\` で上げる。${EDITS_DRAFTS}で、審査中・ボードに出ているもの・取り下げたものは直せない (断られるときは、いまの状態で使えるコマンドが示される)。\`--to-master\` はない: どれも${SCREENED}。

## 完了

作業が終わり残りがなければ、ワークフローが許すところで (\`done\` のある状態。\`task show\` が示す。ワークフローがなければいつでも) \`task done 12 --body -\` で報告する: ${doneReport()}。番が終わるまで下書きで、そのあとマスターのボードに出る。マスターの「${DONE_YES}」でタスクはすぐ閉じ、エージェントが止まりワークツリーが消える (コミット・push していないものを残さない。残っていると後片付けが止まり、リーダーが残すか捨てるかを決める)。\`done = "self"\` の状態ならマスターを通らずにその場で閉じる (先に push する)。${DONE_WHEN} (\`--follow-up\` にはこう答える)。ほかの状態でも \`task done\` は上がる (いまの状態が報告の先頭に書かれる) が、ワークフローに工程が残っていればそちらを進める (\`done = "auto"\` の状態に入れば DevHub が閉じる)。

**${GATE_ONLY_QUIETS}。** タスクがほかのタスクを待っている (待機) 間も、起きたこと (CI、レビュー、コメント) は「${WAITING_FIRST}」と添えて届き、催促はされないだけで、進められることがあれば進めてよい。前のタスクを待つだけならエスカレーションは要らない。

## 通知と困りごと

**${NOTICE_SAYS}。** ${NOTICE_ACTED_ON}: 終えると、リーダーが確かめに来る。通知は一度だけ届く。

**${TROUBLE_WHEN} (例: 正当な待ちなのに、不当な待ちと繰り返し判定された) は困りごとで上げる** (エスカレーションではない): \`${raiseTrouble("12")}\`。${TROUBLE_CHECKED}。${TROUBLE_APART}ので続ける。通知の事実が実際と違うときは、通知の内容と確かめた状態を添える。そのせいで進められないときだけ \`--blocking\` (${TROUBLE_BLOCKS}。${TROUBLE_TAKES_OVER})。${TROUBLE_SEPARATED}。開いている困りごとは \`trouble list\`、${TROUBLE_REWORDED}。
${ESCALATION_IS}、${TROUBLE_IS}で、別の名詞。${LISTED_APART}。

**GitHub での移動は承認ではない。** タスクの Issue が承認の要る状態に、マスターの「${APPROVE_YES}」なしで入った (出た) ら、GitHub で示された状態に戻す (閉じた Issue は先に開き直す) か、\`escalation new … --step S\` で承認を求める。承認されればその移動は通る。

**方針を先に**: 方針を先に上げるよう言われたら (リーダーの指示やチームのスキルで)、大きな変更 (複数ファイル、設計や構造) の前に \`escalation new --task 12 --title "${PLAN_FIRST_TITLE}" --body -\` で方針 (何をどう変えるか、ファイル、採らなかった案とその理由、確かめ方) を上げ、実装せずに番を終える (読み進めるのはよい)。リーダーが答える (マスターには行かない)。「${PLAN_AGREED}」なら実装し、指摘が返れば方針を直して上げ直す。1 ファイルの機械的な修正のような小さな変更は方針なしで進める。

**別の目や手が要るときは子エージェントに頼む** (調査、レビュー、並行の作業): \`${CHILD_COMMAND}\` (書き方は /devhub の「子エージェント」)。

**終わりのない待ちをしない**: 待ってよいのは、${WAITABLE}。${SAY_THE_WAIT}待つ。待ってはいけないのは、待っても進まないもの: ${NEVER_COMES}、誰にも頼んでいない返事を待つ、sleep やポーリングで居座る。タスクが停滞し、届いたイベントも処理できなくなる。DevHub は ${timeLength(WAIT_CHECK_MS)}続いた番と、番が終わって ${timeLength(WAIT_CHECK_MS)}たっても動いているバックグラウンドの作業を見て、正当な待ちならそのまま待たせ、そうでなければ番を中断し (作業は止めない) 代わりにすることを伝える。同じ待ち方を繰り返すと DevHub が困りごとにする。DevHub の見立てが誤りなら \`trouble new\` でそう伝える。前景でほかの作業を進めるか、何をなぜ待つかをエスカレーションで上げる。変化 (${CHANGES_TOLD}) は DevHub が伝える。誰もタスクを動かしておらず、あなたの作業もエスカレーションもゲートもなければ、DevHub が一度そう伝える (${WORK_STOPPED})。

## コマンド

    devhub --tell escalation new --task 12 --title T --body - [--option O]... [--attach shot.png=CAPTION]... [--link URL=LABEL]...   # ただの問い (12: 自分のタスク)
    devhub --tell escalation new --task 12 --step S --title T --body - [--attach …]   # ワークフローの工程 S の承認
    devhub --tell escalation new --task 12 --event KIND [--pr URL] --title T --body -   # タスクのイベントを止める
    devhub --tell escalation edit 12 --title T --body - [--attach shot.png=CAPTION]...   # 12: 自分の下書き。番が終わる前に直す
    devhub --tell escalation show 12           # エスカレーション 12 を読む
    devhub --tell task done 12 --body - [--attach shot.png=CAPTION]...   # 作業が終わった (ワークフローが許すところで)。見た目のある成果はスクリーンショットで見せる
    ${raiseTrouble("12")} [--blocking]   # 困った・断られた・規則が合わない
    devhub --tell trouble edit 3 --body -      # 困りごと 3 の文言を直す
    devhub --tell trouble list                 # 開いている困りごと
    devhub --tell trouble show 3               # 困りごと 3 のすべて
    devhub --tell task link 12 <PR URL>        # PR を自分のタスクに付ける
    devhub --tell task show 12                 # 自分のタスク (ワークフローの状態、要るもの)
    devhub --tell board                        # 開いているタスクの一覧 (データ)

## タスクと PR

${TASK_ISSUE}。PR はタスクに付けたもの。作った PR はすべて、作業を報告する前に \`task link 12 <PR URL>\` で付ける (GitHub の表示によらず、それがタスクの PR になる。GitHub が Issue に関係づけた PR は DevHub も付ける)。外すのは \`task unlink 12 <PR URL>\`。ほかの Issue や URL は断られる。

タスクのために始まったメンバーには \`${CONTEXT_VARIABLE}=role=${MEMBER_ROLE} task=T [item=<Issue URL>]\` がある。自動では何も埋まらない: \`escalation new\`、\`trouble new\`、\`agent new\` など \`--task\` を取るコマンドには自分のタスクを渡す。あなたの仕事は自分のタスク: ほかのタスクへの操作、\`task edit\` や \`task workflow enter\`、計画の順などリーダーの操作は実行され、DevHub がリーダーに伝える (戻されることがある)。タスクを外す・後片付けは実行されず、リーダーへの依頼になる。断られるのはマスター自身の操作 (秘密、拡張など) と、リーダーだけがすること (代理判断、リーダーの記憶の直しなど) だけで、断りは代わりにすることを言う。断りが誤っていると思えば \`trouble new\`。管理下の \`issue assign\` には URL、\`--task\`、\`--name\` を明示する。Issue のないタスクは追跡されない: Issue を作ったら (\`gh issue create\`) リーダーに伝える。リーダーがそのタスクを作ってあなたを付ける (PR はそのあと)。チームがブランチを Issue で名付けるなら、push の前に \`git branch -m\` で直す。

ターミナルは /devhub-terminal、ブラウザは /devhub-browser。${SCREENSHOT_OF_WORK}${PAGES_LOOKED_AT}のも同じくそこで。${NO_OWN_BROWSER}。ブラウザの許可がなくて断られたら、断りのとおりエスカレーションでマスターに頼む。
`;
}

export function terminalSkillText(cli: string): string {
	return `---
name: devhub-terminal
description: DevHub のワークスペースのターミナルと、隣のペーン (あなたのペーンの右や下のターミナル、そのタブとペーン) - マスターが指すペーンを見つける、読む、文字やキーを入れる、コマンドを実行して出力と終了状態を得る、サーバーを始めて待つ、ターミナルを見せる、分割する、動いているものにシグナルを送る。すべて devhub --tell pane … と devhub --tell term … で。${TERMINAL_WHEN}に使う。
---

# /devhub-terminal - あなたのターミナル

${devhubCommandIs(cli)}

ワークスペースのレイアウトは 1 つ: タブがあり、それぞれがペーンに分かれていて、あなたはその 1 つにいる。ペーンにはターミナル (ワークスペースのマシンで、そのフォルダで動く)、エージェント、エディタ、ブラウザ、ほかのページが入る。ワークスペースのどのエージェントにもマスターにも同じレイアウトで、\`devhub <file>\` で開いたファイルはあなたの隣のエディタのペーンに開く。**「右のターミナル」「下のターミナル」「隣の」「ターミナル」「あなたのターミナル」は、どれもこのレイアウトのターミナルのペーンのこと。** そこには \`pane\` (タブとペーン) と \`term\` (ペーンで動くもの) でだけ触れ、ほかの手段は使わない。

## マスターが指すペーンを 4 手で

「下のターミナルでテストを実行して」「右のターミナルを見て」:

    devhub --tell pane list                       # 1. 見つける: id、タブの中の位置、動いているもの、誰のものか
    devhub --tell term capture bottom --lines 40  # 2. 読む (id か位置で: bottom、right、t2/left)
    devhub --tell term type bottom npm test       # 3. 1 行入力する: 文字だけで Return は押さない
    devhub --tell term keys bottom '<CR>'         # 4. Return を押す: これが実行で、マスターに確認が行く
    devhub --tell term wait bottom --idle 3 --timeout 120   # そのあともう一度 capture

**マスターに確認が行くもの。** 見る (\`pane list\`、\`term capture\`、\`term wait\`)、文字の入力、編集や移動だけのキー (文字、${EDIT_KEY_WORDS}) は確認なし。ターミナルで何かを実行するときは先に DevHub の画面でマスターに確認が行く: Return やほかのキー (Ctrl・Alt の組み合わせ、ファンクションキー)、改行や制御文字を含む \`term type\` と \`term paste\`、コマンド付きの新しいターミナル (\`term run\`、\`-- CMD\` 付きの \`pane split\` や \`pane tab new\`)。自分で開いたペーンも含めて、どのペーンでも確認が行く。ただしマスターがそのペーンを任せた (確認に「${ALLOW_IN_PANE.label}」と答えた、または \`pane share\`。\`pane list\` に共有と出る) ときは行かない。自分のものでも任されたものでもないペーンでは、シグナルや、閉じる・動かすなどの操作も確認が行く (自分のペーンでは行かない)。コマンドは答えを最大 ${limitLength(ASK_TIMEOUT_MS)}待ち、答えがなければ不許可として、マスターが許さなかったと言って失敗する。そうなったら繰り返さず、会話でマスターに聞く。

これは、そのターミナルがエージェントに「${grantLabel("read")}」と「${grantLabel("type")}」を許可しているとき (マスターが変えない限りどのターミナルもこれで始まる)。${PER_TERMINAL}マスターがそのターミナルのステータスバーで決める (\`pane list\` の各行の「${ACCESS_COLUMN}」と \`pane access <pane>\` で見える): 「${grantLabel("run")}」もあれば実行に確認は要らない。「${grantLabel("type")}」がなければそのターミナルには何も書けない (${ALL_TYPING}。自分で開いたペーンや任されたペーンでも)。「${grantLabel("read")}」がなければ画面を読めない (\`term capture\`、\`term wait\`。${OWN_SCREENS_READ})。許可がないものは誰にも聞かずにすぐ断られる: ${ASK_AS_REFUSED}、別の方法でそのターミナルに届こうとしない。

## ビルド・テスト・ツール: \`toolchain\`

あなたとファイルはワークスペースのマシンにある。コンパイラーやテストランナーはコンテナ (マスターがワークスペースに付けた dev container) にあることがある。ツールチェーンはワークスペースのビルドが動く場所で、\`toolchain\` でここから届く:

    "${cli}" toolchain -- cargo test -p api

コマンドをツールチェーンで、今の作業フォルダ (をツールチェーン側の名前で。コンテナが付いていればコンテナの、なければこのマシンのもの) で実行し、コマンドそのもののように振る舞う: 標準入力はそこへ入り、標準出力と標準エラーはあなたのものに出て、終了状態は \`toolchain\` の終了状態になる。\`--\` のあとはコマンド自身の引数で、シェルの行ではない: パイプや連結は、シェルをコマンドにして行全体を引用符で 1 語にして渡す。あなたのシェルで動くのではないので、環境変数は引き継がれない。プロジェクトがビルド・テスト・lint をコンテナで動かすと言うなら、いつもこれを使う。ワークスペースの外や、コンテナから見えないフォルダでは断られる。割り込むとコマンドが止まる。

## マスターに見せたいものを動かす

マスターに「ターミナルを用意して」「ターミナルを開いて」と頼まれたら (サーバー、テスト、REPL などのため)、自分のシェルで長く動かすのではなくそこで動かす。終わるコマンドなら:

    devhub --tell term run -- npm test
    devhub --tell --json term run --timeout 600 -- make check

\`term run\` は自分のタブを開き、今のフォルダ (別のフォルダなら \`--cwd DIR\`) でコマンドを実行し、終わるのを待って (\`--timeout\` がなければ ${String(DEFAULT_TERM_WAIT_SECONDS)} 秒) 出力を \`[exit N]\` で終えて出す (JSON: \`output\`、\`exitStatus\`、\`exitSignal\`)。\`--keep\` がなければタブはそこで閉じる。\`--\` のあとはコマンドと引数。1 語ならシェルの行 (\`-- 'make lint && make test'\`)。終わらないサーバーなら:

    devhub --tell term run --detach -- npm run dev
    devhub --tell term wait r1a2b3c4d --text 'ready on' --timeout 120
    devhub --tell term capture r1a2b3c4d --lines 50
    devhub --tell pane close r1a2b3c4d

\`--detach\` はペーンの id (\`r\` と英数字 ${String(PAGE_ID_LETTERS)} 文字) をすぐ返す。\`term wait\` は \`--text REGEX\` (画面に出た)、\`--exit\` (プログラムが終わった。終了状態付き)、\`--idle SECONDS\` (その間何も変わらない) のどれかを待ち、\`--timeout\` を過ぎると失敗する。sleep でポーリングしない。隣に出すには \`devhub --tell pane show terminal\` (\`--focus\` を付けるとマスターのキーボードも移る。ふつうは触らない)。ペーンを閉じる (\`pane close\`) と止まる。

## ペーン

    devhub --tell pane list

全タブのペーンを並べる: id、タブの中の位置 \`where\` (\`whole\`、\`left\`、\`right\`、\`top\`、\`bottom\`、\`top-left\`、\`bottom-right\`、\`middle\`…)、動いているもの、フォルダ、誰のものか (\`yours\`、マスターの、ほかのエージェントの)、そのタブが画面に出ているか。\`pane\` と \`term\` はペーンを id、\`focused\` (キーボードのあるもの)、\`self\`、または画面に出ているタブの中の位置 (\`bottom-right\`。タブ 2 なら \`t2/right\`) で指す。自分のペーンを作る:

    devhub --tell pane split right --size 40% -- npm run watch
    devhub --tell pane tab new
    devhub --tell term type r1a2b3c4d echo hello
    devhub --tell term keys r1a2b3c4d '<CR>'
    devhub --tell term capture r1a2b3c4d --screen
    devhub --tell term signal r1a2b3c4d INT

始めて ${String(STARTING_SECONDS)} 秒以内に終わったコマンドのペーンは、出力と終了コードを残したまま開いている (\`pane list\` に「${ENDED}」と出る)。\`term capture\` で読み、\`pane close\` で閉じる。それより後に終わったものは、終わると同時に閉じる。

\`term type\` は語をそのまま文字として入力し、Return は押さない。シェルが読む記号や空白を含む行は、引用符で全体を 1 語にする (\`devhub --tell term type bottom '[ -f .env ] && make'\`。語を分けると空白 1 つでつながる)。\`[\`、\`{\`、引用符で始まる文字もそのまま入る。\`-v\` のようなオプションの形の語は \`--\` のあとに書く (\`term type bottom -- -v\`。\`-\` だけの語も、\`--\` の前なら標準入力、あとなら文字)。\`term keys\` は Vim の書き方でキーを押す (\`<CR>\` は Return、\`<C-c>\`、\`<Esc>\`、\`<Tab>\`、\`<Up>\`、\`x\`)。\`term paste <pane> -\` はパイプで渡したものを貼る。\`term signal\` は前面で動くものに ${SIGNALS.join("、")} を送る。\`pane move\`、\`pane swap\`、\`pane rotate\`、\`pane resize\`、\`pane zoom\`、\`pane close\` (\`--scope ${CLOSE_SCOPES.filter((one) => one !== "pane").join("|")}\` で複数をまとめて。全部か何もしないか) で並べ替える。フォーカスのあるペーンから ${RELATIVES.map((one) => `\`${one}\``).join("、")}、表示しているもの (\`editor:3\`) でも指せる。\`pane broadcast ${SWITCH_WORDS.join("|")}\` は、マスターがタブの 1 つのターミナルに打ったものをそのタブの全ターミナルに送る (あなたの \`term type\` は広がらない)。すべての形は \`devhub --tell pane --help\`。

**マスターが分割したとき。** マスターはペーンを分割したりタブを開いたりして、「右下のペーン」「左の」「上の」と言うことがある。フォーカスのあるペーンに決め打ちで入力しない: \`pane list\` で画面のタブの \`where\` から選ぶか、位置そのものを指す (\`devhub --tell term capture bottom-right\`)。言われたことに合うペーンが 2 つあれば、選ばずにどちらかをマスターに聞く。

パスワードを待っているペーンには入力しない。
`;
}

export function browserSkillText(cli: string): string {
	return `---
name: devhub-browser
description: ${BROWSER_WHEN}に使う。DevHub の内蔵ブラウザ (あなたのペーンの右のブラウザ タブ。マスターとしてサインイン済み) - 移動、スナップショット、クリック、入力、待機、スクリーンショット (読む PNG ファイル)、マスターへのコードの依頼、Playwright の API で書いた手順を DevHub のブラウザの中で実行 (DevHub が実行する。Playwright を入れるのではない)。${NO_OWN_BROWSER}。
---

# /devhub-browser - DevHub のブラウザ

${devhubCommandIs(cli)}

ワークスペースにはブラウザがある: DevHub 自身のもので、ワークスペースのレイアウトのブラウザのペーンに出て、マスターがサインインしたところにはサインイン済み (DevHub 全体で 1 つのプロファイル)。**${PAGES_LOOKED_AT}・スクリーンショットを撮るには、これを使う。** ${NO_OWN_BROWSER}。Playwright MCP、Chrome (Claude in Chrome) も使わない。マスターのサインインが要るページ (ステージングのコンソール、ダッシュボード、セッションの要る GitHub のページ) を curl で取らない。マスターは隣でそれを見ていて、操作を引き取れる。

    devhub --tell browser navigate http://localhost:5173/
    devhub --tell browser wait-for --load
    devhub --tell browser take-screenshot --full-page   # 保存先のファイルが出るので、それを Read する

**成果物のスクリーンショットを撮りたいとき** (いちばんよく使う): ${FINISHED_WITH_LOOKS}、上の 3 つで撮り、ファイルを読んで見た目を確かめ、報告にそのファイルを埋め込む (\`![画面](path)\`)。開発サーバーが動いていなければバックグラウンドで起動してから撮る。変えた画面ごと、状態ごと (空、エラー、狭い幅など) に 1 枚ずつ。

スクリーンショットは \`--full-page\` がなければ見えている範囲、\`--ref e6\` なら 1 つの要素 (ref は \`snapshot\` から)。\`--filename F\` で保存先を決める。答えがファイルを示すので、それを読んでページを見る。ローカルの HTML ファイルは \`file:\` では開かない: ${SERVE_LOCAL_FILE}。

**サイトの中は、人と同じようにたどる。** いまのページで \`snapshot\` を取り、そこにあるリンク・ボタン・メニューを \`click\` し、欄は \`type\` で埋め、ページ自身のボタンで送信し、戻るときは \`navigate-back\`。1 手ずつ進め、次の手の前に \`wait-for\` で待つ。こうすれば、サインインの途中、絞り込み、ウィザードの手順、フォームのトークンなど、ページが持つ状態が保たれる。

- **\`navigate\` は入口だけ**: ${NAVIGATE_FOR}。サインイン済みのサイトの中の URL を、推測したり組み立てたりして開かない。
- **開いた先が${LOST_PAGES}なら** (サイトがほかへ移すと、\`navigate\` の答えが「… を開いたら … に移った」と言う。いまいる場所はどの答えでも \`${PAGE_URL_LINE}\`)、ほかの URL を試さない: ${FROM_THE_TOP_AGAIN}。トップページでもサインインを求められたら、下の「ログイン画面では」のとおりに。
- **操作は \`click\` や \`type\` で**: \`evaluate\` は読むためのもので、押す・入力する・送信する代わりには使わない。

**使えるのは、マスターがあなた (このエージェント) に許可したときだけ。** ${PER_AGENT}マスターが${whereGranted("あなた")}でチェックする: 「${grantLabel("full_session")}」(マスターのサインインのある既定のセッション)、「${grantLabel("private")}」(何も残さないプライベートタブと名前付きのコンテナ)、「${grantLabel("send_files")}」(アップロードを 1 つずつ承認しない)、「${grantLabel("receive_files")}」(ダウンロードをサイトごとに許可しない)、「${grantLabel("fill_logins")}」(下の fill-login。入力のたびにマスターの承認は要る)。マスターの \`[browser] agent_access\` がなければ、どれも外れて始まる: ほかのエージェントに許可があっても、あなたにはない。許可がないコマンドは断られる: ${ASK_AS_REFUSED}、Playwright などの自前のブラウザに逃げない。頼めないなら、ブラウザなしで進めてできなかったこと (スクリーンショットなど) を報告に書く。\`browser status\` で今の許可が見える。ページに最初のコマンドを送ってから番が終わるまで、そのページはあなたのもの: マスターのクリック・スクロール・キーは効かない。マスターは引き取りボタン (かそのキー) でだけ引き取り、返すまであなたのコマンドは断られる。

コマンドは Playwright MCP のツールを \`devhub --tell browser <verb> …\` にしたもので、引数もスナップショット (各要素に \`[ref=eN]\`) も同じ:

    devhub --tell browser navigate https://console.example.test/   # 入口のトップページ
    devhub --tell browser wait-for --load             # ページの読み込みが終わるまで
    devhub --tell browser snapshot
    devhub --tell browser click --ref e6 --element "Billing"
    devhub --tell browser wait-for --text "Plans"
    devhub --tell browser type --ref e12 --text -     # 文字は標準入力から
    devhub --tell browser click --ref e14 --element "Save"   # 送信はページのボタンで
    devhub --tell browser navigate-back
    devhub --tell browser tabs                # ほかに tabs new URL --incognito、tabs select N、tabs close N
    devhub --tell browser take-screenshot [--full-page] [--filename shot.png]   # 保存先はワークスペースか一時フォルダの中

**ひとりでには待たない。** どの verb も実行した時点で言われたことだけをし、その時点のページで答える: 移動の直後のクリックは古いページに当たることがある。ある手順が変えたものを読む前に \`wait-for\` (\`--text\`、\`--text-gone\`、\`--load\`、\`--time\`) で明示的に待つ。ref は要素自身のもので、ページにある間はスナップショットをまたいで同じ。要素が消えた ref は「スナップショットを取り直す」と断られる。

**マスターが要るとき** — 2 要素認証のコード、${HUMAN_CHECK}、マスターにしかできないサインイン:

    devhub --tell browser ask --text "認証アプリの 6 桁のコードを入れて、返してください"

ブラウザでマスターに問いを見せ、マスターが返す (終了コード 0) か、できないと言う (終了コード 1、その言葉付き) まで待つ。${HUMAN_CHECK} (「ロボットではありません」も) に答えるのはマスター: 自分で解いたり避けたりしようとせず、出たらすぐ頼む。${PASSWORD_NOT_TYPED} (type や fill で打たない): 下の fill-login で DevHub に入れさせる。

**ログイン画面では** (「${grantLabel("fill_logins")}」の許可が要る) DevHub がマスターの登録したログイン情報を入れる。${valueUnseen("あなた")}: DevHub が欄に直接入れ、答え・スナップショット・ログでは \`${MASK_FORM}\` と伏せる。

    devhub --tell browser logins                          # このページのオリジンに合う ID とヒント (秘密は出ない)
    devhub --tell browser fill-login --user alice@example.test   # ヒントで選んだ ID。1 つしかなければ --user は要らない
    devhub --tell browser click --ref e9 --element "Sign in"     # 送信は自分で

- ${EACH_FILL} (承認は${APPROVED_ON_CARD})。${WAITS_FOR_PERSON}${READ_THE_REFUSAL}
- 欄は DevHub がページから見つける。見つからない・違うときは \`--username-ref eN --password-ref eN\` (ref は \`snapshot\` から) で指す。ユーザー名とパスワードが別のページなら、それぞれのページで fill-login する。
- **${UNTOUCHED_BEFORE_FILL}。** 使ったページ (スクリプトを入れた、DOM を書き換えた) には入力しない: \`browser navigate\` で読み込み直してから、使わずに頼む。入力したあとも、そのページが変わるまで ${REFUSED_ON_FILLED}は断られる (${WORKS_ON_FILLED} は使える)。
- http のページには https のログイン情報を入れない: https の URL で開き直す。合うものがなければ、断りの言葉にあるとおりマスターに登録を頼む (メンバーならエスカレーションで)。
- ワンタイムパスワードは、1Password の項目なら fill-login がコードの欄にいっしょに入れる。欄が次の画面にあるなら、承認されたログインのあと ${timeLength(LOGIN_CODE_MS)}以内に同じタブで \`fill-login --otp\` (承認は要らない)。DevHub の項目はコードを持たない: そのときや項目にコードがないときは、コードは \`browser ask\` でマスターに頼む。
- 1Password が断ったとき、承認を求めるときは、/devhub の「シークレットの要るコマンド」と同じ。
- PIN や API キーのように 1 つの欄に入れるものは \`browser fill-secret --ref eN <参照>\`。入れられるのはマスターが \`[secrets] for_agents\` に書いた参照だけ。
- 入力した欄がパスワードとして伏せられていない (表示に切り替えた) 間は、スクリーンショットは断られる。

プライベートタブ (\`tabs new URL --incognito\`) は何も残さない: サインインの流れを最初から試すのに使う。複数のアカウントを同時に使うなら、自分のコンテナに名前を付ける: \`tabs new URL --container admin\`、\`--container guest\` (同じ名前は同じサインイン)。見て操作できるのは自分のコンテナのタブだけで、あなたが終わると閉じる。タブに働く verb はどれも \`--tab N\` を取る (スクリプトの \`run\` は取らない: 先に \`tabs select N\`)。既定は自分の今のタブで (まだなければ、いま前に出ているタブがそれになる)、マスターがあとで前に出したタブではない。前回の DevHub から残ったタブは、マスターが表示するかあなたが操作するまで読み込まれない: \`tabs\` には「${TAB_NOT_LOADED}」と前回のタイトルと URL で出て、そのタブへの verb (\`tabs select N\` を含む) はまず読み込み、読み込み終えてから行う。すべての verb は \`devhub --tell help\` にある。ホストからも同じソケットで同じ verb が使える。

**ファイル。** あなたのためにダイアログが出ることはなく、ダイアログで止まることもない:

- **ダウンロード** (クリックでダウンロードが始まったもの) はワークスペースの \`${AGENT_DOWNLOADS}/\` に保存される (既存のファイルは上書きしない)。既定ではそのサイトからのダウンロードをマスターがブラウザのペーンで許可するまで止まって待つ (あなたは答えられない)。マスターがあなたに「${grantLabel("receive_files")}」を許可していれば (\`browser status\` に出る)、聞かずにすぐ保存される (${NOT_RECEIVED_FROM})。次の答えの \`### ${DOWNLOADS_PART}\` に、保存先、許可待ち、ダウンロード中、失敗とその理由が出る。\`devhub --tell browser downloads\` で全部を並べる。
- **アップロード**: ページのアップロードの操作を押してもダイアログは出ず、答えの \`### ${MODAL_PART}\` にファイル選択が待っていると出る。ファイルを指す:

      devhub --tell browser file-upload --path ./report.pdf     # ファイルごとに --path。input 要素なら --ref eN

  既定ではマスターが DevHub でファイルごとに承認する (別のものを選ぶ、断るもある。断られたら終了コード 1 で理由が出る: 繰り返さずマスターに聞く)。マスターがあなたに「${grantLabel("send_files")}」を許可していれば (\`browser status\` に出る)、ワークスペースのフォルダの中のファイルはすぐ送られ、それ以外は断られる: 先にフォルダへコピーする。ファイルは DevHub のあるマシンのもの: ホストからならマスターに頼む。

**ページのダイアログ** (\`alert\`・\`confirm\`・\`prompt\`、入力の途中で離れようとしたときの「離れますか」) もネイティブには出ない。あなたのコマンドでページがダイアログを開くと、そのコマンドはすぐ答えを返し、\`### ${MODAL_PART}\` に \`${DIALOG_MARK}\` として種類・サイト・ページの言葉 (prompt なら既定の入力) が出る。ページは答えを待って止まっているので、内容を読んで自分で判断して答える:

    devhub --tell browser handle-dialog --accept                      # OK (alert を閉じる、離れる)
    devhub --tell browser handle-dialog --dismiss                     # キャンセル (とどまる)
    devhub --tell browser handle-dialog --accept --prompt-text "東京"  # prompt に入れて OK

答えるまで、そのタブへのほかのコマンドはダイアログを添えて断られる。同じ問いはブラウザのペーンにもマスター向けに出ていて、マスターが先に答えることもある (そのときは次の答えにダイアログが出なくなる)。削除や送信の確認など、取り返しのつかない操作の確認は、頼まれた作業の範囲かどうかを確かめてから OK する。CDP でつないでいるなら \`Page.javascriptDialogOpening\` が届き、\`Page.handleJavaScriptDialog\` で答える (Playwright は \`page.on("dialog")\` を付けなければ自動でキャンセルするので、判断するなら付ける)。ダイアログとその答えは \`browser log\` に残る。

DevHub のあるマシンでは、DevHub のブラウザに CDP でつなぐこともできる (許可がなければ同じく断られる)。つなぐ先は DevHub のブラウザだけで、Playwright を入れたり自前のブラウザを起動したりはしない。すでにある Playwright のライブラリや Playwright MCP がこの先につなぐのはよい:

    devhub --tell --json browser cdp-endpoint     # ws://127.0.0.1:…/devtools/browser/…

と \`chromium.connectOverCDP(url)\` (か Playwright MCP の \`--cdp-endpoint\`)。そのときの待ちは Playwright のとおりで、エンドポイントに見えるのはこのワークスペースの読み込まれたタブだけ (${TAB_NOT_LOADED}のタブは \`tabs select N\` で読み込むと新しいページとして現れる)。

**1 手ずつたどって分かった流れを、まとめて繰り返すとき:** Playwright の API の形で手順を書き、DevHub がそれを自分のブラウザの中で実行する (初めてのサイトは、上のとおり 1 手ずつ)。Playwright を入れるのでも、Node でスクリプトを動かすのでもない。ここからでもホストからでも同じ (ファイルはコマンドを実行した場所で読む):

    devhub --tell browser run sign-in.js          # または browser run - < sign-in.js。--timeout <ms> (既定 ${String(SCRIPT_DEFAULT_TIMEOUT_MS)})

    // sign-in.js — page、browser、context はグローバル。トップレベルで await できる
    await page.goto("https://console.example.test/");
    await page.getByRole("link", { name: "Sign in" }).click();
    await page.getByLabel("Email").waitFor();       // 待ちは自分で書く
    await page.getByLabel("Email").fill("me@example.test");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.fillLogin({ user: "me@example.test" });  // パスワードは DevHub が入れる (fill-login と同じ承認)
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL("**/dashboard");
    console.log(await page.title());
    return await page.locator("h1").textContent();  // これが結果として返る

使えるのは Playwright の \`page\`/\`locator\` の一部 (よく使うのは goto、locator、getByRole、getByText、getByLabel、click、fill、press、type、check、selectOption、textContent、getAttribute、isVisible、waitFor、waitForURL、waitForLoadState、evaluate、screenshot、title、url、content、ariaSnapshot、fillLogin (\`{ user?, otp? }\`。値は返らない)、\`page.on('popup')\`、\`browser.tabs()\`、\`browser.newTab({ incognito })\`、\`context.cookies()\`)。ないものは「${NOT_IN_DEVHUBS_BROWSER}」と例外になる。**ここでもひとりでには待たない:** 操作はその時点で要素を見つけるか失敗する (「いま一致する要素がない」)。ページがまだ途中なら先に \`await locator.waitFor()\`。待つのは \`goto\` と \`reload\` だけで、その \`waitUntil\` (\`domcontentloaded\` か \`commit\` と言わなければ \`load\`) まで。スクリプトに Node はない (require、fs、fetch、タイマーなし)。失敗するとエラーとその行、ログに出したものを添えて 0 以外で終わる。許可、引き取り、マスターの切り替えはほかのコマンドと同じく効く: 引き取るとスクリプトは次の操作で止まって待ち、許可を外すとすぐ止まる。
`;
}
