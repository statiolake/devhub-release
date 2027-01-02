/**
 * `/devhub` and the skills beside it: their words, and how each CLI is handed
 * them (`docs/devhub-cli.md`, "The skills that teach it").
 * - Claude (terminal and GUI): `--add-dir=<root>`. Claude Code loads
 *   `<dir>/.claude/skills/*` from every added directory as ordinary,
 *   un-namespaced skills, so the person types `/devhub`, not the
 *   `/devhub:devhub` a `--plugin-dir` plugin would be. (Checked against Claude
 *   Code 2.1: the `skills` list `system/init` reports includes `devhub` with
 *   `--add-dir=<root>` and not without.)
 * - Codex (GUI): it has no flag that adds a skills directory, and its own skill
 *   roots are the person's, so the thread's `developerInstructions` say what
 *   `/devhub` and `$devhub` mean.
 */

import { SETTINGS_FILE_NAME } from "../../model/workspaceSettings.js";
import { TERMINAL_KINDS, type AgentProfile } from "../../model/agentProfile.js";
import { QUESTION_TAG } from "../../model/orchestratorEvents.js";
import { TROUBLE_SCREENING_MS } from "../../model/troubles.js";
import { fences } from "../../model/figureGuide.js";
import { PICTURE_SAMPLE } from "../../model/escalationVisuals.js";
import { IRREVERSIBLE } from "../../model/irreversibleActs.js";
import { SSH_ORIGIN } from "../../model/sshWords.js";
import {
	DIALOG_MARK,
	DOWNLOADS_PART,
	MODAL_PART,
	PAGE_URL_LINE,
	TAB_NOT_LOADED,
	NOT_IN_DEVHUBS_BROWSER,
} from "../../model/browserAnswerWords.js";
import { DEVHUB_VARIABLES } from "../cli/devhubLine.js";
import { CONTEXT_VARIABLE } from "../shell/agentEnvironment.js";
import { ENDED } from "../pane/paneWords.js";
import { REPOSITORY_URL_FORM } from "../../model/github.js";
import { MEMBER_ROLE } from "../orchestrator/sessionContext.js";
import { CLOSE_WORKSPACE } from "../../model/closing.js";
import { DEVHUB_FORM } from "../../model/secretRef.js";
import {
	DONE_YES,
	SUPPRESS_YES,
	APPROVE_YES,
	DEVHUB_RAISES,
} from "../../model/escalationKinds.js";
import { CHANGES_TOLD } from "../../model/row.js";
import { PRIVATE_FILE, PRIVATE_FOLDER } from "../../model/atomicFile.js";
import { WORKS_ON_FILLED } from "../browser/policy.js";
import {
	grantLabel,
	GRANTS_NAME,
	SSH_GRANT_OFF_SAYS,
	UNTIL_QUIT,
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
import { ID_PREFIX_MIN } from "../../model/idNames.js";
import { timeLength, limitLength } from "../../model/amounts.js";
import { LOGIN_CODE_MS } from "../../model/browserVerbCards.js";
import { SCRIPT_DEFAULT_TIMEOUT_MS } from "../../model/scriptLimits.js";
import {
	EXEC_TIMEOUT_MS,
	MAX_AGENT_WAIT_SECONDS,
	DEFAULT_READ_LAST,
} from "../../model/verbCards.js";
import { WAIT_CHECK_MS } from "../../model/waitVerdict.js";
import {
	CLOSE_SCOPES,
	DEFAULT_TERM_WAIT_SECONDS,
	EDIT_KEY_WORDS,
	RELATIVES,
	STARTING_SECONDS,
} from "../../model/paneCommands.js";
import { FIVE_HOUR_MINUTES, WEEK_MINUTES } from "../../model/usage.js";
import { ASK_TIMEOUT_MS } from "../questions/questions.js";
import { configSkillText } from "./configSkill.js";
import {
	guiAgentInstructions,
	CHILD_COMMAND,
} from "./conversation/linkInstructions.js";
import {
	groupRange,
	injected,
	EVERYONE_HANDLE,
	WAITING_FIRST,
} from "../../model/injectedTexts.js";
import {
	raiseFlags,
	memberSkillKinds,
	PLAN_FIRST_TITLE,
	raiseTrouble,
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

export interface DevhubSkill extends MachineSkill {
	/**
	 * Absent on an SSH host: the settings are this Mac's (`devhub --tell skill
	 * --config` prints them there).
	 */
	readonly configSkillFile?: string;
}

export type DevhubSkillName =
	| "devhub"
	| "devhub-member"
	| "devhub-terminal"
	| "devhub-browser";

/**
 * Every skill written on each machine an Agent runs on, an SSH host too. `when`
 * it is for is in its own frontmatter, which Claude is shown, and in the
 * pointer Codex is given.
 */
export const DEVHUB_SKILLS: Readonly<
	Record<
		DevhubSkillName,
		{ readonly text: (cli: string) => string; readonly when: string }
	>
> = {
	devhub: {
		text: (cli) => devhubSkillText(cli),
		when: "マスターのメッセージが /devhub か $devhub で始まるとき、または DevHub の操作 (ワークスペースを開く、ほかのエージェントを始める・作業を渡す、ほかのエージェントの様子を見る・答える) を頼まれたとき、作業の一部をほかに任せるとき (「子エージェントに任せて」「サブエージェントで」「Claude にやらせて」「並列で」。CLI 組み込みのサブエージェントではなく DevHub の子エージェントを始める)",
	},
	"devhub-member": {
		text: (cli) => memberSkillText(cli),
		when: `DevHub のタスクのメンバー (${CONTEXT_VARIABLE} に role=${MEMBER_ROLE}) として作業していて、エスカレーションを上げる前や完了を報告する前`,
	},
	"devhub-terminal": {
		text: (cli) => terminalSkillText(cli),
		when: "ターミナルの用意・オープン・使用・クローズを頼まれたとき、隣のペーン (「ターミナルを開いて」「右のターミナル」「下のターミナル」「左の」「隣の」) を指されたとき、そこを読む・入力するとき、そこでサーバー・テスト・REPL を動かすとき",
	},
	"devhub-browser": {
		text: (cli) => browserSkillText(cli),
		when: "成果物のスクリーンショットを撮りたいとき (見た目のある成果物 (UI や Web ページの変更) が完成したら、撮って報告に添える)、Web ページやローカルの開発サーバーを見る・試すとき (使うのは DevHub のブラウザだけ。Playwright・puppeteer・ヘッドレスブラウザを入れたり使ったり、自前のブラウザを起動するスクリプトを書いたりしない)",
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

/** Called on every start: the paths written in them move with the app. */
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

export interface SkillAnswer {
	readonly text: string;
	readonly cli: string;
	readonly skillFile: string;
}

export function configSkillAnswer(userDataPath: string): SkillAnswer {
	const skill = devhubSkillPaths(userDataPath);
	return {
		text: configSkillText(skill.cli),
		cli: skill.cli,
		skillFile: skill.configSkillFile,
	};
}

export function devhubSkillAnswer(
	userDataPath: string,
	name: DevhubSkillName = "devhub",
): Omit<SkillAnswer, "skillFile"> {
	const skill = devhubSkillPaths(userDataPath);
	return { text: DEVHUB_SKILLS[name].text(skill.cli), cli: skill.cli };
}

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
					`DevHub の設定のスキル: マスターのメッセージが /${CONFIG_SKILL_NAME} か $${CONFIG_SKILL_NAME} で始まるとき、または DevHub の設定 (${SETTINGS_FILE_NAME}。テーマ、フォント、エージェントのプロファイル、Smart Button、Orchestrator、キー割り当て…) を変える・説明する・確かめるよう頼まれたときは、${skill.configSkillFile} を読んで従う。`,
				]),
	].join(" ");
}

/**
 * Everything a Codex GUI Agent's thread is told; `more`: the pointers to the
 * skills this Agent alone has (the orchestrator's,
 * `orchestrator/orchestratorSkill.ts`).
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
description: DevHub (このエージェントが動いているアプリ) を操作する - ワークスペースを開く、エージェントを始める、GitHub の Issue を良いブランチ名で新しいエージェントに渡す、ほかのエージェントを見守る・メッセージを送る・質問に答える・止める・再起動する・再開する (1 つのセッションから複数を指揮する)。リーダーのスキルで、マスターに DevHub の操作を頼まれたエージェントも使う。マスターが /devhub と言ったとき、または DevHub に別のエージェントやワークスペースをはっきり求めたとき、「子エージェントに任せて」「サブエージェントで」「Codex にやらせて」「並列で」のように作業の一部をほかに任せるよう言ったとき (子エージェントを始める。CLI 組み込みのサブエージェントや codex・claude コマンドの直接実行より先に選ぶ) に使う。メンバー自身の作業は /devhub-member、ターミナルと隣のペーン (右のターミナル、下のターミナル) は /devhub-terminal、ブラウザは /devhub-browser (成果物のスクリーンショットを撮る、Web ページやローカルの開発サーバーを見る・試す。Playwright・puppeteer・ヘッドレスブラウザは使わない)。
---

# /devhub - ここから DevHub を操作する

あなたは DevHub の中で動いている。動いている DevHub にはコマンドで話す。DevHub のコマンドは \`"${cli}"\` (以下 \`devhub\`。いつもこのフルパスを二重引用符で)。引用符は、パスに空白があり得るから。例: \`"${cli}" --tell agent list\`。どれもマスターが DevHub の画面でできることで、それをマスターのために行う。

**DevHub が始めたのでないとき** (Claude Desktop など、シェルコマンドを実行するほかのツール。\`devhub --tell skill\` でこれを読んでいる): 以下はすべて同じように動き、違いは 3 つ。\`--tell\` の直後に \`--as NAME\` で名乗る (\`devhub --tell --as claude-desktop agent list\`): 質問に答えた者の名になり、\`agent wait --any\` の既読もこの名で数える。名乗らなければ外からの呼び手はすべて同じ "external" になる。自分のワークスペースがないので、\`--workspace\` を取るところでは必ず渡す (\`pane\` と \`term\` も。/devhub-terminal)。マスターのペーンでは、エージェントと同じくマスターに確認が行く。

**/devhub で頼まれたら任せる。自分では作業しない。** 「/devhub この Issue をやって」は、ほかのエージェントにそれを始めさせて報告すること。自分のセッションでその Issue のコードを編集し始めない。

**作業の一部をほかに任せるときは、子エージェントを使う。** マスターが「子エージェントに任せて」「サブエージェントで」「use a subagent」「Codex にやらせて」「並列で」のように言ったときも、自分で分けると決めたときも、\`${CHILD_COMMAND}\` で始める。CLI 組み込みのサブエージェント (Claude Code の Agent / Task ツール、Codex のサブエージェント) は使わず、\`codex exec\` や \`claude -p\` も直接動かさない: マスターが見て話せるのは子エージェントで、別の CLI やモデルにも同じ書き方で頼める。組み込みのほうを使うのは、マスターがそれを名指ししたとき、従っている手順 (憲章やスキル) が組み込みのもの (fork など) を指定しているとき、自分が子エージェントで子を始められないときだけ。断られたり失敗したりしたら、黙って組み込みに替えず、断りの言葉に従って直すか、マスターに伝える。

\`agent new\` は別の用途で、マスターのサイドバーに並ぶ独立したエージェントを始める。使うのは、マスターが /devhub と言ったとき、DevHub に別のエージェント・ペーン・ワークスペース (マスターが見て話せる新しいエージェント) をはっきり求めたとき、Issue を渡すときだけ。

結果を解析するなら \`--tell\` の直後に \`--json\`: \`devhub --tell --json agent list\`。1 つのコマンド (か \`task\` のような名詞) の説明は \`devhub --tell <コマンド> --help\`、全リファレンスは \`devhub --tell help\` (長い)。

子エージェントの使い方: 要るのは \`--text\` だけで、答えはコマンドの出力になる (長くなりそうなら \`--background\` を付けて先へ進む。答えはメッセージで届く。並列なら \`--background\` で人数分始める)。別の CLI やモデルに頼むときだけ \`--profile\` を付ける:

    devhub --tell profile list                                                  # どのプロファイルが、どの CLI の何のモデルと effort で動くか
    devhub --tell agent child --profile codex --text "…"                        # 「Codex にやらせて」: codex のプロファイルで
    devhub --tell agent child --profile codex --model M --effort low --text "…"  # モデルや effort も言われたら

プロファイルの名前は人によって違うので、一覧にあるものを使う。頼まれた CLI のプロファイルがいくつもあれば、言われたモデルで動くもの、なければ説明が作業に合うものを選ぶ。子は同じフォルダで始まり、番を終えてバックグラウンドの作業もなくなると閉じる。続きを頼むなら答えの末尾にある \`--resume <session>\`。子はこの会話を知らないので、目的・範囲・読むべきファイル・答えてほしい形を \`--text\` に書く。

**選択はすべて明示する。** 何かを始めるコマンドに既定はない: \`agent new\` には \`--workspace\`、\`--profile\`、\`--managed\` か \`--unmanaged\` が要る。\`issue assign\` には \`--branch\` か \`--root\`、\`--profile\`、\`--action\`、\`--managed\` か \`--unmanaged\` が要る (\`--managed\` はリーダーが管理するエージェント。マスターのためにほかの者が始めるなら \`--unmanaged\` で、\`--task\` も付けない: タスクのエージェントは Orchestrator のもの)。1 つのタスクのエージェントは 1 体で、\`--task\` は開いているエージェントのいるタスクでは断られる。値は先に \`profile list\` と \`issue actions\` で見る (W は \`workspace list\`)。プロファイルは自分で選ぶ: 毎回、それぞれの得手不得手とプランの残りで (得手不得手は説明にある)。タスクやリーダーのエージェントには \`member: yes\` のものだけ (素のもの、GUI がないもの、いま上限のものは断る。断りが使えるものを示す)。足りない呼び出しは何も変えず、足りないフラグとその値を言う。GUI か TUI かは選ばない: DevHub がプロファイルの種類で決め、GUI のある種類は GUI で始める (${TERMINAL_KINDS} だけが TUI)。画面でピッカーを開いたりマスターの画面を奪ったりする \`--tell\` コマンドはない: 始めたものはサイドバーに選ばれずに出て、そこへ移るのは \`focus\` (マスターが見せてと言ったとき) だけ。

## 見回す

    devhub --tell workspace list            # id、名前、フォルダ、ブランチ、ワークツリー、Issue、PR、未解決の会話、CI、エージェント
    devhub --tell --json workspace show W   # 1 つのワークスペース: Issue (レーン)、PR (ドラフト、レビュー判定)、未解決の会話、CI の件数、fetchedAt (null: 不明)
    devhub --tell agent list [--workspace W] # id、名前、種類、状態、未読、開いている依頼、meta
    devhub --tell profile list              # プロファイル: id、種類、GUI か TUI か、使えるか、プランの残り、member: yes/no、得意なこと
    devhub --tell issue actions             # Issue のアクション: id、ラベル、文言 (と ${NO_ACTION})
    devhub --tell board                     # 開いているタスクの一覧

W はワークスペースの id、フォルダのパス、名前、または \`scratch\`。パスは devhub が動くマシンのもの (SSH ホストならホストのもの)。どのワークスペースも開いていないパスも、\`agent new\`、\`session list\`、\`agent resume\` にはそのフォルダとして通る: \`agent new\` はそれを選択もフォーカスもせずに開いてそこで始める。クローンの本体に \`--branch\` と \`--worktree-name\` を付ければ、クローンは開かずにそのワークツリーを作って開く。ほかのコマンドには先に開いておく (\`workspace open PATH\`)。エージェントは id (${String(ID_PREFIX_MIN)} 文字以上の一意な先頭でよい) か名前で指す。状態は working、background、waiting、idle、error、unknown のどれか (waiting: 誰かを待っている)。

## ワークスペースを開いてエージェントを始める

    devhub --tell workspace open ~/src/app
    devhub --tell agent new --workspace ~/src/app --profile claude --unmanaged --name "API 修正" --prompt "api/ の落ちているテストを直してください"

\`workspace open\` はワークスペースの id を返す。プロファイルはマスターが設定したもの (\`profile list\`)。GUI で始まったものはトランスクリプトを読める。\`--prompt\` は新しいエージェントの準備ができたら入力される (なければ idle で待つ)。長いものは \`--prompt -\` で標準入力から渡す。\`agent rename A NAME\` (\`agent rename A --clear\` で外す) はエージェントに名前を付ける (自分にも)。

## GitHub の Issue (や PR) を新しいエージェントに渡す

    devhub --tell issue actions
    devhub --tell issue assign https://github.com/OWNER/REPO/issues/123 --branch feature/123-fix-login-timeout --profile claude --action ${DEFAULT_ACTION_ID} --unmanaged --name "123 ログイン修正"

- まず Issue (題と本文。例: \`gh issue view\`) を読み、短く中身の分かるブランチ名を選ぶ: \`feature/<番号>-<数語>\`、小文字、語は \`-\` でつなぐ (例: \`feature/123-fix-login-timeout\`)。\`/\` の直後は Issue 番号: DevHub はそれでワークスペースを Issue に結びつける。コードとは別のリポジトリ (トラッカー、\`--repo\` 付き) の Issue は GitHub の書き方どおり完全に書く: \`feature/OWNER/TRACKER#123-fix-login-timeout\` (番号だけだとコードのリポジトリの #123 になり、それのないブランチは断られる)。ワークツリーのフォルダにもトラッカーが入る (\`<repo>_OWNER-TRACKER-123\`)。PR ならその PR のブランチ (\`gh pr view N --json headRefName\`)。どちらでも新しいエージェントはその項目に結びつく (meta \`issue=<URL>\`。DevHub が書く): リーダーにとって Issue と PR は同じ種類の項目。ほかの方法で始めたエージェントは \`agent meta A set issue <URL>\` で結びつける。
- コードのリポジトリは Issue のもの。別にあるなら \`--repo ${REPOSITORY_URL_FORM}\` で指す (\`--task\` ならタスクのワークスペースが決める)。クローンは、ワークスペースとしてもう開いているもの (このマシンでも SSH ホストでも)。開いていなければこのマシンのもの、なければ SSH ホストのもの。複数またはなしなら、各クローンとそれを開いているワークスペースを示して断る。--workspace <w> は使うクローンの開いているワークスペースを指す (どのマシンでも。コードのリポジトリのものであること)。ワークスペースがなければ先に \`workspace open <path>\` で開く。\`--branch\` のワークツリーは \`--worktree-name <folder>\` でクローンの隣に作る (あれば開く)。\`--root\` はクローンそのもので作業する (--branch もあればそれに切り替え、なければそのまま)。
- \`--action\` は \`issue actions\` のどれか (\`${NO_ACTION}\` なら何も伝えない)。その文言が新しいエージェントの最初のメッセージになる。
- \`--prompt "..."\` で新しいエージェントへの指示 (範囲、制約、マスターの言ったこと) を足す。\`--editor-only\` はエージェントなしでエディタを開く (エージェントについてのフラグは付けられない)。
- \`--name "..."\` は \`agent new --name\` と同じく最初から名前を付ける (なければ DevHub のラベル)。
- 管理下のエージェントやリーダーが呼ぶときは DevHub は何も名付けない: \`--branch\`、\`--worktree-name\` (\`--root\` では不要)、\`--name\` が必須で、クローンの本体での \`agent new\` にも \`--branch\` と \`--worktree-name\` が要る。名前はすべて自分で決める。
- --branch なら、ブランチを探したり始めたりする前に一度 origin を fetch する。fetch に失敗すると git の理由で止まる。\`--offline\` は、このマシンの写しで作業してよいとマスターが言ったときだけ付ける。

済んだら、どのエージェントが引き受けたか (id、ワークスペース、ブランチ) をマスターに伝える。

## Issue がまだない作業 (例: ログを調べて Issue を書く)

    devhub --tell workspace open ~/src/REPO --worktree investigate-api-500s --worktree-name REPO_investigate-api-500s
    devhub --tell task new --title "API 500 エラーの調査" --scope src/api/     # id を出す (ここでは 12)
    devhub --tell agent new --workspace ~/src/REPO_investigate-api-500s --profile claude --managed --task 12 --name "API 500" --prompt "..."

\`--worktree\` は、まだなければブランチ (origin の既定から) とそのワークツリーを、クローンの隣の \`--worktree-name\` のフォルダに作る (リーダー側では必須。マスター自身の既定は \`<repo>_<branch>\`)。名前は作業から付け、Issue 番号は入れない: \`investigate-<数語>\`。Issue を出したら URL をリーダーに伝える: 作業はその Issue のために作るタスクで続く (タスクの Issue は作るときに決めた 1 つだけで、あとから付けたり替えたりしない)。

## ほかのエージェントを見守る

    devhub --tell agent wait A --until any --timeout 300   # A が止まったら返る (idle、waiting、error)
    devhub --tell agent read A --last ${String(DEFAULT_READ_LAST)}                   # トランスクリプトの末尾 (GUI エージェント)
    devhub --tell agent ask A --text "…"                   # A の会話について横で聞く。A の番は止まらず、会話にも残らない (GUI エージェント。許可「${grantLabel("ask_agents")}」が要る。リーダーが自分のメンバーに聞くのに、この許可はいらない)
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

**文はどのコマンドでもフラグの値で渡す (位置引数では渡さない)。相手に伝える言葉は --text、題は --title、本文は --body、始めのメッセージは --prompt、理由は --reason、記録は --note。空白を含むならクォートし、長い文は - で標準入力から読む (1 コマンドに 1 つ)。** フラグのない文は断られる (\`agent send A --text "…"\` と書く)。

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

エージェントの名前を省くと自分のこと。DevHub が時間になったら指示をメッセージとして送る。番の最中なら終わってから、止まっていれば起こして送る。DevHub が再起動しても続く。\`sleep\` で番を引き延ばしたり、CLI 自身の予定 (CronCreate、ScheduleWakeup、/loop など) を使ったりしない: DevHub は待機中の CLI を止めるので、その予定は動かない。設定したら、いつ何をするかを答えに書いて番を終える。1 つのエージェントに繰り返しは 1 つで、マスターが入力欄の上で見て止められる。用が済んだら自分で \`stop\` する。マスターやほかのエージェントが設定した繰り返しを自分のもので置き換えることはできない。

## グループ (そのメンバーのとき)

マスターはワークスペースの GUI エージェントを 1 つのグループ (グループ タブ) に入れられる。\`${groupRange("N", "M")}\` で始まるメッセージがあなたのグループの番: 前の番からグループで言われたことすべて (マスターのメッセージと各メンバーの最終テキスト。ツール呼び出しやその出力は入らない) を、古い順に全文で運ぶ。

- **返答の最終テキストがあなたの発言**: グループの全員に、次のグループの番の先頭で全文が届く。番の中でしたほかのことは届かない。
- **ほかのメンバーの返事が要るときだけ呼ぶ**: 発言に \`@handle \` と書く (後ろに空白。\`@${EVERYONE_HANDLE}\` は全員) と、その者に番が来る。名前を出すだけなら @ を付けない。番の中でコマンドでも呼べる: \`devhub --tell group ask <handle> [<handle>...]\`。本文は取らず (読まれるのはあなたの最終テキスト)、すぐに答える: 予約した (ラウンドの残り予算付き)、もう番が来る、保留 (予算切れ。マスターが決める)。誰も呼ばなければ発言権はマスターに戻る。足すことがなければ一行でそう言う。
- **番は 1 人ずつ**: グループのせいで 2 人が同時に作業することはない。手を動かす作業を誰がするかはマスターが決める。
- **ほかのメンバーへの \`agent send\` は断られる**: グループが通り道。\`agent read\` と \`agent wait\` は使える。
- \`devhub --tell group show\` でグループ (メンバー、次の番、ログ) を出す。

## 質問に答える

    devhub --tell agent requests A
    devhub --tell agent answer A REQUEST_ID --option 2
    devhub --tell agent answer A REQUEST_ID --text "PostgreSQL を使う"
    devhub --tell agent answer A REQUEST_ID --q 1 --option 2 --q 2 --option 1 --option 3 --q 3 --text "PostgreSQL を使う"
    devhub --tell agent forward A REQUEST_ID --note "マスターにしか決められない"   # リーダーだけ

管理下のメンバーの質問ツールは、DevHub がその場で断り、エスカレーションで上げるよう伝える。断れなかった質問だけが [${QUESTION_TAG}] でリーダーに届く: 答えるか、マスターにしか決められないときだけマスターに回す。放置しない: \`agent answer\` も \`agent forward\` (マスターの答えはその質問に届く) もせずに番を終えると戻ってくる。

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

\`agent wait --any\`: GUI エージェントのどれかに知らせが出たらすぐ戻る: 未読の項目を持って待機しているか、まだ見ていない依頼がある。どれが、なぜかと、読み始める --since を出す。<a> なしなら自分以外のすべての GUI エージェント。未読は agent read (依頼なら agent requests) まで知らせのままなので、2 回の待ちの間のものも逃さない。だから待ち直す前に必ず読む。\`agent wait --all\`: すべて (<a> なしなら自分以外のすべての GUI エージェント) がその状態になったら戻る。

- **${PERMISSION_ASKED}はマスターのもの。** wait が報告したら、DevHub がエスカレーションとしてマスターに上げる。ほかを進める。承認しようとしない。マスターがボタンで答えれば DevHub がそのまま CLI に渡し、言葉で答えたときだけリーダーに届く。届いた言葉はリーダーが \`agent answer\` で渡す。
- \`agent stop A\` は終わった・おかしくなったエージェントを止める。\`agent restart A\` は同じセッションで CLI を始め直す (固まったとき、設定を変えたあと)。\`agent restart A --profile P\` は同じ CLI の別のプロファイルに切り替える (profile list): 同じセッションを P で続け、エージェントとペーンは残る。CLI は P の環境変数・シークレット・アカウントで起動し直し、モデルと effort は P のもの (P の引数、なければ既定) で、前に --model と --effort で選んだものは引き継がない。答えは会話を引き継いだか (引き継げない CLI ではそう言う) とモデルを言う。忙しければ agent stop と同じく番も止まる。別の CLI のプロファイルは断る (それは新しいエージェント)。どちらも走っている番を止める。自分は止めることも再起動することもできない。番だけを止めるなら \`agent interrupt A\`。
- ワークスペースを閉じる (画面の「${CLOSE_WORKSPACE}」と同じ。自分のものは閉じない):

      devhub --tell workspace close W --worktree keep --agents stop --terminals close --discard-unsaved

  各フラグは画面が聞く問い 1 つに答え、その問いがあるときは必須 (\`--worktree remove\` はワークツリーのフォルダを消す)。まずフラグなしで実行する: 何も閉じず、残っている問いを並べる。マスターのエージェントを止めたり保存していない作業を捨てたりする前にはマスターに聞く。
- \`session list [--workspace W] [--meta K=V]...\` は過去のセッションを (止まったエージェントが持っていた meta 付きで) 並べる。\`agent resume ID [--name N]\` はその 1 つを新しい GUI エージェントで続ける (名前と meta も戻る)。\`session meta ID [set K V | unset K]\` は止まったものに印を付ける。\`session list --workspace PATH\` (開いていないフォルダをパスで) や \`--all\` で自分のワークスペースの外も見る。
- リーダーは作業をタスクとして持つ (\`task list\`、\`task show T\`)。どこで止めたかは自分の返答で言う。
- **リーダーの片付け。** リーダー (メインのリーダー、その CLI のサブエージェント、fork) は、何も走っていないタスクを \`task drop\` で落とせる (DevHub がそのエージェントを止め、ワークツリーを消す)。先にリンクとエージェントを、作業を引き継ぐタスクへ移す。使うのは作業を変えない整理だけ: 重複するタスクや Issue をまとめる、タスクを分ける・合わせる、題を直す、並べ直す (\`task priority\`)、依存を直す (\`task deps set\`)。完了は、ワークフローが許すところ (done のある状態、またはワークフローなし)で \`task done T --body -\` で言う: マスターの「${DONE_YES}」でタスクが閉じる (\`done = "self"\` か \`"auto"\` の状態なら確かめずにすぐ閉じる)。
- **始めたエージェントに印を付ける**: \`--meta\` を付けられるのは \`agent new\` と \`issue assign\` (印を付ける) と \`agent list\`、\`session list\` (印で絞る) だけ (\`task new\` などには付けない)。\`agent new\` と \`issue assign\` に \`--meta role=reviewer\` のように付け、あとで \`agent list --meta role=reviewer\` で探す。\`parent\` は始めたエージェントの id で、DevHub だけが付ける (リーダーの側が始めたものにはメインリーダーの id。\`agent list --meta parent=<id>\` で探せる)。\`agent meta A [set KEY VALUE | unset KEY]\` はエージェントの組を読む・変える (行のツールチップに出る)。自分の id は \`${DEVHUB_VARIABLES.origin}\` の最後の欄。

## 数

**番号の書き方** (DevHub の画面・CLI の出力と同じ): タスクは %12、エスカレーションは !12、GitHub の Issue / PR は #12 (別のリポジトリなら owner/repo#12)。task=12・esc=12・「タスク 12」とは書かない。リンクにするときは Markdown のリンクで: [%12 題名](devhub:task/12)、[!34 題名](devhub:escalation/34)、Issue / PR は URL。リンクにし忘れた %12 / !12 / #12 も、そのタスク・エスカレーション・Issue があれば画面ではリンクになる (コードの中は除く)。CLI の引数は番号だけでよい (task show 12、escalation show 34。%12 も通る)。

## シークレットの要るコマンド (API トークンなど)

API トークンやパスワードを自分で探したり、引数に書いたり、ファイルに書き出したりしない。マスターが [secrets] for_agents に書いた参照 (\`${DEVHUB_FORM}\` など) だけを、DevHub にプログラムへ渡してもらう: 環境変数なら \`--env 変数=参照\`、標準入力なら \`--stdin 参照\`。値はあなたに渡らない。出力の中の値は \`${MASK_FORM}\` に伏せられて返る。

    devhub --tell secrets exec --env GITHUB_TOKEN=devhub://local/github-token -- gh api user   # 変数から読むプログラムに
    devhub --tell secrets exec --stdin devhub://local/api-header -- curl -sS -H @- https://api.example.com/v1/items   # 参照にヘッダーの行全体 (Authorization: Bearer …) があり、curl は -H @- で標準入力から読む

- **値は引数に入れない。** 引数はマシンのどのプロセスからも見える (ps)。引数の中の参照は展開されず、断られる。シェルが \`curl -H "Authorization: Bearer $TOKEN" …\` のように変数を引数に展開するのも、値を引数に入れるのと同じなのでしない: 変数か標準入力から自分で読むプログラムに渡す。
- 渡すたびにマスターが承認する。例外は渡す参照がすべて、マスターが設定の [secrets] remember_until_quit に書いた出どころのもののときだけで、同じエージェントが同じ参照を同じマシンとフォルダの同じコマンド（引数まで）に渡す承認を、長くても DevHub を終えるまで覚える (承認はあなたの会話に出る DevHub のカードのボタン、Mac なら続けて Touch ID。カードはあなたのリクエストではなく、あなたには読めも答えられもしない)。答えが来るまで待つ: 時間切れはなく、マスターが答えるまで続く。承認の画面にはあなたの名前、参照、コマンド全体、作業フォルダが出る: 何のためのコマンドか分かる形で頼む。断られたら理由を読み、繰り返さない。
- **「${grantLabel("secrets_for_programs")}」の許可が要る** (マスターがあなたのペーンのステータスバーの許可の項目（ブラウザの印の項目）で付ける。決めるのはマスターだけ)。ないと断られる: 断りの言葉のとおりマスターに一度、メンバーならエスカレーションで頼み、繰り返さず、値を別の方法で手に入れようとしない。
- 参照が \`[secrets] for_agents\` にないと断られる: 断りの言葉のとおり、マスターに加えてもらうよう頼む。
- \`op://…\` の参照は 1Password から読む。そのとき 1Password もマスターに承認 (Touch ID) を求めることがある。1Password の断り (op が見つからない、サインインしていない、承認されなかった、項目がない) も、その言葉のとおりマスターに一度頼み、繰り返さない。
- TTY なしで、devhub を実行したフォルダで動く (環境はそのマシンのログインの環境)。終了コードが 0 でなければ devhub も失敗し、出力はそのまま返る。${timeLength(EXEC_TIMEOUT_MS)}で止められる。マスクは値そのものとよくある符号化 (URL、JSON、base64、hex) だけを見つける: 値を加工して出力しない。

## SSH (パスワード、鍵)

DevHub のあるマシンで動くエージェントの ssh には DevHub が設定済み (\`git\` の ssh も): \`SSH_AUTH_SOCK\` はあなた専用の DevHub の ssh-agent (マスターの \`[[ssh.keys]]\` の鍵と、マスター自身のエージェントの鍵)、\`SSH_ASKPASS\` は \`devhub --tell secrets askpass …\` (\`SSH_ASKPASS_REQUIRE=force\`)。ssh が何か聞くと、DevHub がマスターに尋ねる (あなたの会話に質問のカードが出る。答えられるのはマスターだけで、時間切れはない)。パスワードは、マスターがオリジン \`${SSH_ORIGIN}\` のログイン情報から選ぶか、その場で入力する。サーバーの問い (確認コードなど) はマスターが入力する。DevHub はパスフレーズを ssh にも誰にも渡さない: マスターが入力すると DevHub のエージェントが鍵を開いて持ち、その ssh は終わるので、断りの言葉のとおり同じコマンドをもう一度実行する (今度は署名の承認だけになる)。

- **これらの変数を変えたり消したりしない。** \`secrets askpass\` を自分で実行しない (ssh が実行する。自分で実行して値を読むのは、値を別の方法で手に入れることと同じ)。パスワードを引数や sshpass で渡さない。
- 使うたびにマスターが承認するか入力する。例外は鍵での署名で、マスターがその質問で「${UNTIL_QUIT}」を選んだときだけ、同じエージェントが同じ鍵で同じホストに接続する承認を、長くても DevHub を終えるまで覚える (DevHub の鍵での署名も、マスター自身の ssh-agent の鍵 (1Password など) での署名も同じ)。パスワードの承認は覚えない。「${grantLabel("ssh")}」の許可が要る (マスターがあなたのペーンのステータスバーの許可の項目（ブラウザの印の項目）で付ける)。許可がなければ、エージェントの ssh には何も渡さない (断りの言葉は ssh の標準エラーに出る): 断りの言葉のとおりマスターに一度、メンバーならエスカレーションで頼み、繰り返さず、別の鍵も探さない。そのあいだ、鍵は一覧に出るが署名はされず、鍵のコメントが \`${SSH_GRANT_OFF_SAYS} …\` になる (\`ssh-add -l\` や、ssh の \`signing failed for … from agent: agent refused operation\` の行に出る)。
- **初めてのホストの鍵** (\`Are you sure you want to continue connecting\`) は、DevHub が指紋をマスターに見せ、マスターが受け入れたときだけ進む。**ホスト鍵が変わっていた** (\`REMOTE HOST IDENTIFICATION HAS CHANGED\`) ときは誰もボタンでは受け入れられない: 成りすましのおそれがあるので、\`StrictHostKeyChecking=no\` や \`ssh-keygen -R\` で自分で通そうとせず、ssh の言葉をそのままマスターに伝えて止まる。HTTPS の git が聞く \`Username\` や \`Password\`、PIN などには DevHub は答えない (断りの言葉に次にすることがある)。
- **このソケットを使えるのは、そのエージェントのペーンで動くプログラムと、そこから始まったプロセスだけ (nohup や二重の fork で切り離され、親が init になったプロセスは含まない)。** ほかからの接続は DevHub が丸ごと断る (ssh には「agent refused operation」と出る)。ほかのソケットを使わず、ssh はあなたのコマンドから直接実行する。
- 鍵に \`hosts\` があると、その鍵はそのホストにだけ使える (ほかのホストでは出てこない)。ssh のエージェント転送 (-A、ForwardAgent) の先では DevHub の鍵は使えない。
- \`-o IdentityAgent=…\` や別のソケットで DevHub を通らずに署名させようとしない (マスターの承認を避けることになる)。

## そのほか

    devhub --tell command list        # DevHub のコマンド (id 付き)
    devhub --tell run next_agent      # id で 1 つ実行 (ピッカーを開くものは断られる)
    devhub --tell focus A             # DevHub でエージェント (かワークスペース W) を選ぶ
    devhub --tell notify --text "エージェント X が移行を終えました"
    devhub --tell usage               # 各 CLI のプラン上限 (${timeLength(FIVE_HOUR_MINUTES * 60_000)}・${timeLength(WEEK_MINUTES * 60_000)}の %、リセット)。サイドバーと同じ
    devhub --tell usage --by agent    # 今の ${timeLength(FIVE_HOUR_MINUTES * 60_000)}枠で誰がどれだけトークンを使ったか (--since today|week|7d|12h、--cache weighted)

コマンドが失敗したら、メッセージが理由を言う: 同じことを繰り返さず引数を直す。

**行き詰まったとき・動かないとき・断られたとき・通知や断りが不適当で何もできないとき (例: CI がとても長く、待ちが誤りと判定された) は、困りごとで上げる** (誰でも上げてよい。エスカレーションではない): \`${raiseTrouble("T")}\`。上げるとすぐ出て、下書きはない。マスターに知らせる前にリーダーが確かめ、誤解ならやり方を伝えて閉じ、本当の問題ならマスターに知らせる (聞けるリーダーがいなければすぐに、${timeLength(TROUBLE_SCREENING_MS)}で済まなければそのまま知らせる)。既定では別タスクに置かれ、作業は止まらないので続ける。続けられないときだけ \`--blocking\`: あなたのタスクに置かれ、マスターが扱うまでタスクが止まる。出ていたエスカレーションはタスクの下書きに戻り、困りごとが片付くとまた出る (誰にも知らされず、上げ直しも要らない)。その間に上げたものも下書きで待つ。止めている困りごとを回避する道が見つかったら trouble separate N --reason …。文言は誰でも trouble edit N … で直せる (元の文言も残る)。開いているものは \`trouble list\`、1 つ読むのは \`trouble show N\`。DevHub を自分で変えない。
エスカレーション (!N) は、自分のタスクについてマスターにしか決められない問い、困りごと (trouble N) は、行き詰まった・動かない・断られた・通知や断りが不適当で何もできないという知らせで、別の名詞。互いの list には出ない。
どのタスクの話でもなければ \`--task\` の代わりに \`--no-task\`。
`;
}

export function memberSkillText(cli: string): string {
	return `---
name: devhub-member
description: DevHub のメンバー (リーダーがタスクに付けたエージェント) のためのスキル - 誰が誰か、エスカレーションをいつどう上げるか (ただの問い、--step で工程の承認。マスターにそのまま見せられる文で)、待たないこと、PR や Issue をタスクに付けること。DevHub のタスクのメンバー (${CONTEXT_VARIABLE} に role=${MEMBER_ROLE}) として作業していて、エスカレーションを上げる前や完了を報告する前に使う。
---

# /devhub-member - DevHub でのメンバーの仕事

DevHub のコマンドは \`"${cli}"\` (以下 \`devhub\`。いつもこのフルパスを二重引用符で)。

**チーム**: マスターは DevHub を使う本人。リーダーは Orchestrator 行のセッションとその fork で、タスクを計画し、エスカレーションにマスターの代わりに答える。メンバー (あなた) はタスクの作業をする。誰かの言葉は話し手から始まる (\`${injected("master_prefix")}\`、\`${injected("leader_prefix")}\`、DevHub が規則で出す通知は \`${injected("system_prefix")}\`)。マスターの言葉が何より優先する。誰のこともこの呼び名で書く。

## エスカレーション

**自分で決められないことだけを上げる。** エスカレーションはマスターへの 1 つの問いで、種類を名前で選ぶことはない: マスターに聞くことは escalation new --task N --title T --body - で上げる (N は自分のタスク) (ただの問い。ボタンは --option)。ワークフローの工程 S を通る許しなら --step S を足す (「${APPROVE_YES}」で承認が記録される)。イベントを止めてよいかなら --event KIND [--pr URL] を足す (「${SUPPRESS_YES}」で止まる)。

${memberSkillKinds()}

取り消せる選択はあなたのもの: 決めて、報告で言う。

**マスターがそのまま読めるように書く** (マスターに出るものは書き直されない): 何をなぜしたか、証拠 (--attach、PR の URL)、何が要るか、答えのあと何をするか。「前回」「先ほど」「上記タスク」や番号だけの PR・Issue は書かない。題は事柄を言葉で言う。
**見せる**: エスカレーションと完了の報告の本文には視覚資料を 1 つ以上置くか (数えるのは、本文に置いた画像ファイル、${fences(true)}。${fences(false)} は描かれるが数えない)、文や表、出力の引用で足りるなら --no-visual-appropriate を付ける (それも正しい選択。どちらもない本文は断られる)。埋めるための図は、ないより悪い。図は、文では伝わりにくいこと (画面のどこか、何が何に変わったか、どれだけか、何と何がどの順で重なるか、何が何に触れるか) を見せるもので、図だけを見た人に要点が伝わるように描く。図を消しても何も失われないなら図ではない: 箱の中身を箇条書きにできるなら、箇条書きで書く。順序や競合なら \`\`\`svg の時間軸。動くものごとに 1 段、出来事を起きた時刻の位置に置き、まずい重なりに印。画像は --attach shot.png=説明 で添付し、本文の見せたい箇所に ${PICTURE_SAMPLE} と、パスを付けずファイル名だけで置く (置かない添付は断られる)。画面は /devhub-browser の \`take-screenshot\` で撮り、示されたファイルを Read して確かめる。何を示すかは言葉でも添える。
--option で選択肢を付けると、マスターはボタンで答えられる。答えが選べる質問では必ずそうする。
**番号の書き方** (DevHub の画面・CLI の出力と同じ): タスクは %12、エスカレーションは !12、GitHub の Issue / PR は #12 (別のリポジトリなら owner/repo#12)。task=12・esc=12・「タスク 12」とは書かない。リンクにするときは Markdown のリンクで: [%12 題名](devhub:task/12)、[!34 題名](devhub:escalation/34)、Issue / PR は URL。リンクにし忘れた %12 / !12 / #12 も、そのタスク・エスカレーション・Issue があれば画面ではリンクになる (コードの中は除く)。CLI の引数は番号だけでよい (task show 12、escalation show 34。%12 も通る)。

上げたエスカレーションは、まずスクリーナー (経緯もトランスクリプトも知らず、文面だけを読む新しいセッション) が読む。次の 2 つを満たさなければ、マスターにしか決められない内容を含んでいても先に、理由をつけてあなたに差し戻す:
- 自己完結している: 経緯を知らない人がこの文面だけで判断できる。何についての問いか (対象) が特定できる。すでにあるもの (Issue、PR、ファイル、ブランチ、環境など) は、どれのことかが URL や名前で書いてあれば特定できている。まだなく、これから作るもの (起票する Issue、出す PR、切るブランチなど。作ってよいかがこの問いそのもののこともある) は、何をどこに作るか (題、作る先、中身) が書いてあれば特定できている: まだないのだから URL がないのは当たり前で、足りないものではない。外を指す言葉 (「前回の件」「先ほどの」「上記」) がなく、何が起きたか、何を決めてほしいか、選択肢ごとに何が起きるかが書いてある。前の問いの文面に「追記」「追加の質問」などを後から書き足した形 (前の問いと足したものを読み合わせないと、いま何を決めてほしいのかが分からない) は自己完結していない: 前の情報と新しい問いを合わせ、いま確認したいことを 1 つの問いに書き直してもらう。
- エスカレーションに値する: 上げた本人が自分の作業では決められない、進められない問いがある (経過報告、調べれば分かること、自分で決めてよい実装上の選択ではない)。
マスターに上がるのは次に当たるものだけ: マスターにしか決められない: 取り消せない・壊す・外に届くこと (${IRREVERSIBLE.ja})、マスターにしかないもの (サインイン、鍵やトークン、OAuth の承認、アクセス権)、イベントの通知を止める許し (--event)。これ以外 (設計・実装・方針の選び方、順番や優先度、どのエージェントに任せるか、マスターの決定から決まること、取り消せる選択) はリーダーがマスターの代わりに決める。
工程の承認 (--step) はスクリーナーを通らず、そのままマスターのボードに出る。工程が守る動き (状態を進める、レビューを公開する、マージする等) をしてよいかを聞くときは、マスターに事前に「よい」と言われていても、必ず --step <工程> を付けて上げる: --step のない問いは差し戻される。
差し戻されたら、下のとおり理由に返事をするか、自分で進める。リーダーに回ったものは、リーダーが文面だけで決めるか (リーダーはメンバーのトランスクリプトを読めない)、足りないものを書いて差し戻すか、マスターにしか決められなければボードに出す。

**マスターの答えは、ただの承認や選択、その問いだけの答えならそのまま届き (\`${injected("master_prefix")}…\`)、異を唱えたもの・理由がほかの件にも通じる学びになるもの・メンバーだけでは果たせない指示はリーダーを通して届く** (\`${injected("leader_prefix")}…\`)。CLI の${PERMISSION_ASKED}には、その場に答えが入る。**CLI の質問ツール (Claude の AskUserQuestion、Codex の requestUserInput) は使わない**: Orchestrator に管理されている間は、DevHub がその場で断り、エスカレーションで上げるよう伝える (マスターとの直接の会話の間を除く)。

**上げたもの (\`escalation new\`、\`task done\`、\`escalation reraise\`) はまずタスクの下書きで、あなたの番が終わると出る。** それまでは作業を続け、\`escalation edit 12 --title T --body - < escalation.md\` で直せる。もう 1 つ上げても断られない。タスクに出るのは 1 つずつで、強いもの (困りごと、メンバーの生きた依頼: ${DEVHUB_RAISES}) が出ると下書きに戻って待つ (取り下げではない。上げ直さなくてよい)。

**出ているエスカレーションは、あなたが止まっている間だけ続く。** タスクのメンバーが動き出すと、DevHub が取り下げて上げた者に伝える (CI・レビュー・コメント・指示が届いた、マスターが書いた、何で動き出しても)。マスターが作業を再開して一括で再確認したときも取り下げられる (DevHub の外で済んでいることが多いので、確かめ直す)。承認を求めた PR がマージ済みかクローズ済みになったときも DevHub が取り下げ、上げた者に伝える (答えはもう要らない)。古くなったから取り下げられることはなく、タスクが閉じれば一緒に閉じる。
まだマスターが要り、文面がそのままでよいなら、同じ文面のまま上げ直す (題も添付もすべてそのまま。文面は変えられない):

    devhub --tell escalation reraise 12

**スクリーナーに差し戻されたら、理由に返事をする** (同意できなければそう言う。黙って同じものを上げ直さない): \`${injected("system_prefix")}…\` で届く知らせが、理由と、文面をそのままで上げ直すコマンド、書き直して上げるコマンドを言う。返事と前の理由は繰り返した分だけスクリーナーに渡る。前の文面は渡らない。

文面を変えるなら、上げ直さず escalation new で新しいエスカレーションとして上げてください。前の文面に書き足すのではなく、前の情報と新しく分かったこと・聞きたいことを合わせて、いま確認したいことを 1 つの問いとして題 (--title) と本文 (--body -) を書きます。何も引き継がれないので、要るものは付け直します (${raiseFlags()}。--step・--event の問いはボタンが規則で決まるので --option は付けません (--option はただの問いのボタン)。タスクにエージェントがいれば、エージェントが上げるときは --agent <そのタスクのエージェント> で問いの元 (答えの届くエージェント) を名指します。リーダーが上げるときも要ります (メンバーが上げるときは、名指さなければ自分です))。前の本文の画像は、escalation show <id> --body に出るパスのまま本文に置けます。読む者は前の文面を知らない。答えが出たものの続きも同じく \`escalation new\` で上げる。escalation edit で直せるのは下書きだけで、審査中・ボードに出ているもの・取り下げたものは直せない (断られるときは、いまの状態で使えるコマンドが示される)。\`--to-master\` はない: どれもスクリーナーが読み、マスターのものはマスターに上がる。

## 完了

作業が終わり残りがなければ、ワークフローが許すところ (done のある状態、またはワークフローなし)で (どの状態かは \`task show\` が示す) \`task done 12 --body -\` で報告する: したこと、その証拠、残りがないこと。番が終わるまで下書きで、そのあとマスターのボードに出る。マスターの「${DONE_YES}」でタスクが閉じる: エージェントは止まり、worktree は消える (コミット・push していないものを残さない。残っていると後片付けが止まり、リーダーが残すか捨てるかを決める)。\`done = "self"\` の状態ならマスターを通らずにその場で閉じる (先に push する)。完了は残作業がないときだけ (\`--follow-up\` にはこう答える)。ほかの状態でも \`task done\` は上がる (いまの状態が報告の先頭に書かれる) が、ワークフローに工程が残っていればそちらを進める (\`done = "auto"\` の状態なら、タスクがその状態に入るとすぐ DevHub が閉じる)。

**ゲートは催促を止めるだけ。** タスクがほかのタスクを待っている (待機) 間も、起きたこと (CI、レビュー、コメント) は「${WAITING_FIRST}」と添えて届き、催促はされないだけで、進められることがあれば進めてよい。前のタスクを待つだけならエスカレーションは要らない。

## 通知と困りごと

**DevHub の通知は事実と次の一手を述べる。** 事実を成り立たなくする (GitHub の編集も含む) か、エスカレーションか困りごとで上げる。事実が変わらないまま番を終えない: 終えると、リーダーが確かめに来る。通知は一度だけ届く。

**行き詰まったとき・動かないとき・断られたとき・通知や断りが不適当で何もできないとき (例: CI がとても長く、待ちが誤りと判定された) は、困りごとで上げる** (誰でも上げてよい。エスカレーションではない): \`${raiseTrouble("12")}\`。上げるとすぐ出て、下書きはない。マスターに知らせる前にリーダーが確かめ、誤解ならやり方を伝えて閉じ、本当の問題ならマスターに知らせる (聞けるリーダーがいなければすぐに、${timeLength(TROUBLE_SCREENING_MS)}で済まなければそのまま知らせる)。既定では別タスクに置かれ、作業は止まらないので続ける。続けられないときだけ \`--blocking\`: あなたのタスクに置かれ、マスターが扱うまでタスクが止まる。出ていたエスカレーションはタスクの下書きに戻り、困りごとが片付くとまた出る (誰にも知らされず、上げ直しも要らない)。その間に上げたものも下書きで待つ。止めている困りごとを回避する道が見つかったら trouble separate N --reason …。文言は誰でも trouble edit N … で直せる (元の文言も残る)。開いているものは \`trouble list\`、1 つ読むのは \`trouble show N\`。DevHub を自分で変えない。
エスカレーション (!N) は、自分のタスクについてマスターにしか決められない問い、困りごと (trouble N) は、行き詰まった・動かない・断られた・通知や断りが不適当で何もできないという知らせで、別の名詞。互いの list には出ない。
通知の事実が実際と違うときは、通知の内容と確かめた状態を添える。

**GitHub での移動は承認ではない。** タスクの Issue が承認の要る状態に、マスターの「${APPROVE_YES}」なしで入った (出た) ら、GitHub で示された状態に戻す (閉じた Issue は先に開き直す) か、\`escalation new … --step S\` で承認を求める。承認されればその移動は通る。

**方針を先に**: 方針を先に上げるよう言われたら (リーダーの指示やチームのスキルで)、大きな変更 (複数ファイル、設計や構造) の前に \`escalation new --task 12 --title "${PLAN_FIRST_TITLE}" --body -\` で方針 (何をどう変えるか、ファイル、採らなかった案とその理由、確かめ方) を上げ、実装せずに番を終える (読み進めるのはよい)。リーダーが答える (マスターには行かない)。「${PLAN_AGREED}」なら実装し、指摘が返れば方針を直して上げ直す。1 ファイルの機械的な修正のような小さな変更は方針なしで進める。

**別の目や手が要るときは子エージェントに頼む** (調査、レビュー、並行の作業): \`${CHILD_COMMAND}\` (書き方は \`devhub --tell agent child --help\`)。

**終わりのない待ちをしない**: 待ってよいのは、タスクに必要で、いま動いていて、ひとりでに終わるもの (機械学習の学習、長いビルドやテスト、CI、ワークフロー)。何を待っていていつ終わる見込みかを書いて待つ。待ってはいけないのは、待っても進まないもの: 翌日やある時刻まで待つ、自分の PR のマージや自分のタスクの完了を待つ、終わらない開発サーバーや watch を待つ、誰にも頼んでいない返事を待つ、sleep やポーリングで居座る。タスクが停滞し、届いたイベントも処理できなくなる。DevHub は ${timeLength(WAIT_CHECK_MS)}続いた番と、番が終わって ${timeLength(WAIT_CHECK_MS)}たっても動いているバックグラウンドの作業を見て、正当な待ちならそのまま待たせ、そうでなければ番を中断し (作業は止めない) 代わりにすることを伝える。同じ待ち方を繰り返すと DevHub が困りごとにする。DevHub の見立てが誤りなら \`trouble new\` でそう伝える。前景でほかの作業を進めるか、何をなぜ待つかをエスカレーションで上げる。変化 (${CHANGES_TOLD}) は DevHub が伝える。誰もタスクを動かしておらず、あなたの作業もエスカレーションもゲートもなければ、DevHub が一度そう伝える (作業が止まっています)。

## コマンド

    devhub --tell escalation new --task 12 --title T --body - [--option O]... [--attach shot.png=CAPTION]... [--link URL=LABEL]...   # ただの問い (12: 自分のタスク)
    devhub --tell escalation new --task 12 --step S --title T --body - [--attach …]   # ワークフローの工程 S の承認
    devhub --tell escalation new --task 12 --event KIND [--pr URL] --title T --body -   # タスクのイベントを止める
    devhub --tell escalation edit 12 --title T --body - [--attach shot.png=CAPTION]...   # 12: 自分の下書き。番が終わる前に直す
    devhub --tell escalation show 12           # エスカレーション 12 を読む
    devhub --tell task done 12 --body - [--attach shot.png=CAPTION]...   # 作業が終わった (ワークフローが許すところで)。見た目のある成果物 (UI や Web ページの変更) が完成したら、報告にスクリーンショットを添える。
    ${raiseTrouble("12")} [--blocking]   # 困った・断られた・規則が合わない
    devhub --tell trouble edit 3 --body -      # 困りごと 3 の文言を直す
    devhub --tell trouble list                 # 開いている困りごと
    devhub --tell trouble show 3               # 困りごと 3 のすべて
    devhub --tell task link 12 <PR URL>        # PR を自分のタスクに付ける
    devhub --tell task show 12                 # 自分のタスク (ワークフローの状態、要るもの)
    devhub --tell board                     # 開いているタスクの一覧

## タスクと PR

タスクの Issue は作るときに決めた 1 つだけで、あとから付けたり替えたりしない。PR はタスクに付けたもの。作った PR はすべて、作業を報告する前に \`task link 12 <PR URL>\` で付ける (GitHub の表示によらず、それがタスクの PR になる。GitHub が Issue に関係づけた PR は DevHub も付ける)。外すのは \`task unlink 12 <PR URL>\`。ほかの Issue や URL は断られる。

タスクのために始まったメンバーには \`${CONTEXT_VARIABLE}=role=${MEMBER_ROLE} task=T [item=<Issue URL>]\` がある。自動では何も埋まらない: \`escalation new\`、\`trouble new\`、\`agent new\` など \`--task\` を取るコマンドには自分のタスクを渡す。あなたの仕事は自分のタスク: ほかのタスクへの操作、\`task edit\` や \`task workflow enter\`、計画の順などリーダーの操作は実行され、DevHub がリーダーに伝える (戻されることがある)。タスクを外す・後片付けは実行されず、リーダーへの依頼になる。断られるのはマスター自身の操作 (秘密、拡張など) と、リーダーだけがすること (代理判断、リーダーの記憶の直しなど) だけで、断りは代わりにすることを言う。断りが誤っていると思えば \`trouble new\`。管理下の \`issue assign\` には URL、\`--task\`、\`--name\` を明示する。Issue のないタスクは GitHub を読まずワークフローもない: Issue を作ったら (\`gh issue create\`) リーダーに伝える。リーダーがそのタスクを作ってあなたを付ける (PR はそのあと)。チームがブランチを Issue で名付けるなら、push の前に \`git branch -m\` で直す。

ターミナルは /devhub-terminal、ブラウザは /devhub-browser。成果物のスクリーンショットを撮りたいとき: 見た目のある成果物 (UI や Web ページの変更) が完成したら、報告にスクリーンショットを添える。撮るのは /devhub-browser で (devhub --tell browser navigate <入口の URL>、wait-for --load、中の画面なら snapshot と click で開き、take-screenshot のあと、示されたファイルを読んで確かめ、そのファイルを報告に埋め込む)。Web ページやローカルの開発サーバーを見る・試すのも同じくそこで。Playwright・puppeteer・ヘッドレスブラウザを入れたり使ったり、自前のブラウザを起動するスクリプトを書いたりしない。ブラウザの許可がなくて断られたら、断りのとおりエスカレーションでマスターに頼む。
`;
}

export function terminalSkillText(cli: string): string {
	return `---
name: devhub-terminal
description: DevHub のワークスペースのターミナルと、隣のペーン (あなたのペーンの右や下のターミナル、そのタブとペーン) - マスターが指すペーンを見つける、読む、文字やキーを入れる、コマンドを実行して出力と終了状態を得る、サーバーを始めて待つ、ターミナルを見せる、分割する、動いているものにシグナルを送る。すべて devhub --tell pane … と devhub --tell term … で。ターミナルの用意・オープン・使用・クローズを頼まれたとき、隣のペーン (「ターミナルを開いて」「右のターミナル」「下のターミナル」「左の」「隣の」) を指されたとき、そこを読む・入力するとき、そこでサーバー・テスト・REPL を動かすときに使う。
---

# /devhub-terminal - あなたのターミナル

DevHub のコマンドは \`"${cli}"\` (以下 \`devhub\`。いつもこのフルパスを二重引用符で)。

ワークスペースのレイアウトは 1 つ: タブがあり、それぞれがペーンに分かれていて、あなたはその 1 つにいる。ペーンにはターミナル (ワークスペースのマシンで、そのフォルダで動く)、エージェント、エディタ、ブラウザ、ほかのページが入る。ワークスペースのどのエージェントにもマスターにも同じレイアウトで、\`devhub <file>\` で開いたファイルはあなたの隣のエディタのペーンに開く。**「右のターミナル」「下のターミナル」「隣の」「ターミナル」「あなたのターミナル」は、どれもこのレイアウトのターミナルのペーンのこと。** そこには \`pane\` (タブとペーン) と \`term\` (ペーンで動くもの) でだけ触れ、ほかの手段は使わない。

## マスターが指すペーンを 4 手で

「下のターミナルでテストを実行して」「右のターミナルを見て」:

    devhub --tell pane list                       # 1. 見つける: id、タブの中の位置、動いているもの、誰のものか
    devhub --tell term capture bottom --lines 40  # 2. 読む (id か位置で: bottom、right、t2/left)
    devhub --tell term type bottom npm test       # 3. 1 行入力する: 文字だけで Return は押さない
    devhub --tell term keys bottom '<CR>'         # 4. Return を押す: これが実行で、マスターに確認が行く
    devhub --tell term wait bottom --idle 3 --timeout 120   # そのあともう一度 capture

**マスターに確認が行くもの。** 見る (\`pane list\`、\`term capture\`、\`term wait\`)、文字の入力、編集や移動だけのキー (文字、${EDIT_KEY_WORDS}) は確認なし。ターミナルで何かを実行するときは先に DevHub の画面でマスターに確認が行く: Return やほかのキー (Ctrl・Alt の組み合わせ、ファンクションキー)、改行や制御文字を含む \`term type\` と \`term paste\`、コマンド付きの新しいターミナル (\`term run\`、\`-- CMD\` 付きの \`pane split\` や \`pane tab new\`)。自分で開いたペーンも含めて、どのペーンでも確認が行く。ただしマスターがそのペーンを任せた (確認に「${ALLOW_IN_PANE.label}」と答えた、または \`pane share\`。\`pane list\` に共有と出る) ときは行かない。自分のものでも任されたものでもないペーンでは、シグナルや、閉じる・動かすなどの操作も確認が行く (自分のペーンでは行かない)。コマンドは答えを最大 ${limitLength(ASK_TIMEOUT_MS)}待ち、答えがなければ不許可として、マスターが許さなかったと言って失敗する。そうなったら繰り返さず、会話でマスターに聞く。

これは、そのターミナルがエージェントに「${grantLabel("read")}」と「${grantLabel("type")}」を許可しているとき (マスターが変えない限りどのターミナルもこれで始まる)。許可はターミナルごとで、マスターがそのターミナルのステータスバーで決める (\`pane list\` の各行の「${GRANTS_NAME}」と \`pane access <pane>\` で見える): 「${grantLabel("run")}」もあれば実行に確認は要らない。「${grantLabel("type")}」がなければそのターミナルには何も書けない (文字もキーもコマンドも。自分で開いたペーンや任されたペーンでも)。「${grantLabel("read")}」がなければ画面を読めない (\`term capture\`、\`term wait\`。自分で開いたペーンと任されたペーンは読める)。許可がないものは誰にも聞かずにすぐ断られる: 断りの言葉のとおりマスターに一度、メンバーならエスカレーションで頼み、繰り返さず、別の方法でそのターミナルに届こうとしない。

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
    devhub --tell term wait <id> --text 'ready on' --timeout 120
    devhub --tell term capture <id> --lines 50
    devhub --tell pane close <id>

\`--detach\` はペーンの id をすぐ返す。\`term wait\` は \`--text REGEX\` (画面に出た)、\`--exit\` (プログラムが終わった。終了状態付き)、\`--idle SECONDS\` (その間何も変わらない) のどれかを待ち、\`--timeout\` を過ぎると失敗する。sleep でポーリングしない。隣に出すには \`devhub --tell pane show terminal\` (\`--focus\` を付けるとマスターのキーボードも移る。ふつうは触らない)。ペーンを閉じる (\`pane close\`) と止まる。

## ペーン

    devhub --tell pane list

全タブのペーンを並べる: id、タブの中の位置 \`where\` (\`whole\`、\`left\`、\`right\`、\`top\`、\`bottom\`、\`top-left\`、\`bottom-right\`、\`middle\`…)、動いているもの、フォルダ、誰のものか (\`yours\`、マスターの、ほかのエージェントの)、そのタブが画面に出ているか。\`pane\` と \`term\` はペーンを id、\`focused\` (キーボードのあるもの)、\`self\`、または画面に出ているタブの中の位置 (\`bottom-right\`。タブ 2 なら \`t2/right\`) で指す。自分のペーンを作る:

    devhub --tell pane split right --size 40% -- npm run watch
    devhub --tell pane tab new
    devhub --tell term type <id> echo hello
    devhub --tell term keys <id> '<CR>'
    devhub --tell term capture <id> --screen
    devhub --tell term signal <id> INT

始めて ${String(STARTING_SECONDS)} 秒以内に終わったコマンドのペーンは、出力と終了コードを残したまま開いている (\`pane list\` に「${ENDED}」と出る)。\`term capture\` で読み、\`pane close\` で閉じる。それより後に終わったものは、終わると同時に閉じる。

\`term type\` は語をそのまま文字として入力し、Return は押さない。シェルが読む記号や空白を含む行は、引用符で全体を 1 語にする (\`devhub --tell term type bottom '[ -f .env ] && make'\`。語を分けると空白 1 つでつながる)。\`[\`、\`{\`、引用符で始まる文字もそのまま入る。\`-v\` のようなオプションの形の語は \`--\` のあとに書く (\`term type bottom -- -v\`。\`-\` だけの語も、\`--\` の前なら標準入力、あとなら文字)。\`term keys\` は Vim の書き方でキーを押す (\`<CR>\` は Return、\`<C-c>\`、\`<Esc>\`、\`<Tab>\`、\`<Up>\`、\`x\`)。\`term paste <pane> -\` はパイプで渡したものを貼る。\`term signal\` は前面で動くものに INT、TERM、HUP、KILL を送る。\`pane move\`、\`pane swap\`、\`pane rotate\`、\`pane resize\`、\`pane zoom\`、\`pane close\` (\`--scope ${CLOSE_SCOPES.filter((one) => one !== "pane").join("|")}\` で複数をまとめて。全部か何もしないか) で並べ替える。フォーカスのあるペーンから ${RELATIVES.map((one) => `\`${one}\``).join("、")}、表示しているもの (\`editor:3\`) でも指せる。\`pane broadcast on|off|toggle\` はマスターの入力のブロードキャスト: タブの 1 つのターミナルに打ったものを、タブのすべてのターミナルに送る (あなたの \`term type\` は広がらない)。すべての形は \`devhub --tell pane --help\`。

**マスターが分割したとき。** マスターはペーンを分割したりタブを開いたりして、「右下のペーン」「左の」「上の」と言うことがある。フォーカスのあるペーンに決め打ちで入力しない: \`pane list\` で画面のタブの \`where\` から選ぶか、位置そのものを指す (\`devhub --tell term capture bottom-right\`)。言われたことに合うペーンが 2 つあれば、選ばずにどちらかをマスターに聞く。

パスワードを待っているペーンには入力しない。
`;
}

export function browserSkillText(cli: string): string {
	return `---
name: devhub-browser
description: 成果物のスクリーンショットを撮りたいとき (見た目のある成果物 (UI や Web ページの変更) が完成したら、撮って報告に添える)、Web ページやローカルの開発サーバーを見る・試すときに使う。DevHub の内蔵ブラウザ (あなたのペーンの右のブラウザ タブ。マスターとしてサインイン済み) - 移動、スナップショット、クリック、入力、待機、スクリーンショット (読む PNG ファイル)、マスターへのコードの依頼、Playwright の API で書いた手順を DevHub のブラウザの中で実行 (DevHub が実行する。Playwright を入れるのではない)。Playwright・puppeteer・ヘッドレスブラウザを入れたり使ったり、自前のブラウザを起動するスクリプトを書いたりしない。
---

# /devhub-browser - DevHub のブラウザ

DevHub のコマンドは \`"${cli}"\` (以下 \`devhub\`。いつもこのフルパスを二重引用符で)。

ワークスペースにはブラウザがある: DevHub 自身のもので、ワークスペースのレイアウトのブラウザのペーンに出て、マスターがサインインしたところにはサインイン済み (DevHub 全体で 1 つのプロファイル)。**Web ページやローカルの開発サーバーを見る・試す・スクリーンショットを撮るには、これを使う。** Playwright・puppeteer・ヘッドレスブラウザを入れたり使ったり、自前のブラウザを起動するスクリプトを書いたりしない。Playwright MCP、Chrome (Claude in Chrome) も使わない。マスターのサインインが要るページ (ステージングのコンソール、ダッシュボード、セッションの要る GitHub のページ) を curl で取らない。マスターは隣でそれを見ていて、操作を引き取れる。

    devhub --tell browser navigate http://localhost:5173/
    devhub --tell browser wait-for --load
    devhub --tell browser take-screenshot --full-page   # 保存先のファイルが出るので、それを Read する

**成果物のスクリーンショットを撮りたいとき** (いちばんよく使う): 見た目のある成果物 (UI や Web ページの変更) が完成したら、上の 3 つで撮り、ファイルを読んで見た目を確かめ、報告にそのファイルを埋め込む (\`![画面](path)\`)。開発サーバーが動いていなければバックグラウンドで起動してから撮る。変えた画面ごと、状態ごと (空、エラー、狭い幅など) に 1 枚ずつ。

スクリーンショットは \`--full-page\` がなければ見えている範囲、\`--ref e6\` なら 1 つの要素 (ref は \`snapshot\` から)。\`--filename F\` で保存先を決める。答えがファイルを示すので、それを読んでページを見る。\`file:\` は開けない: ローカルの HTML ファイルは、そのフォルダを http で配信して localhost で開く (バックグラウンドで: python3 -m http.server 8000 --directory <folder>、http://localhost:8000/<file>)。

**サイトの中は、人と同じようにたどる。** いまのページで \`snapshot\` を取り、そこにあるリンク・ボタン・メニューを \`click\` し、欄は \`type\` で埋め、ページ自身のボタンで送信し、戻るときは \`navigate-back\`。1 手ずつ進め、次の手の前に \`wait-for\` で待つ。こうすれば、サインインの途中、絞り込み、ウィザードの手順、フォームのトークンなど、ページが持つ状態が保たれる。

- **\`navigate\` は入口だけ**: サイトを最初に開くとき、渡された URL、ローカルの開発サーバー。サインイン済みのサイトの中の URL を、推測したり組み立てたりして開かない。
- **開いた先がエラー、サインイン画面、空のページなら** (サイトがほかへ移すと、\`navigate\` の答えが「… を開いたら … に移った」と言う。いまいる場所はどの答えでも \`${PAGE_URL_LINE}\`)、ほかの URL を試さない: サイトのトップページに戻り、そこからクリックでたどる。トップページでもサインインを求められたら、下の「ログイン画面では」のとおりに。
- **操作は \`click\` や \`type\` で**: \`evaluate\` は読むためのもので、押す・入力する・送信する代わりには使わない。

**使えるのは、マスターがあなた (このエージェント) に許可したときだけ。** 許可はエージェントごとで、マスターがあなたのペーンのステータスバーの許可の項目（ブラウザの印の項目）でチェックする: 「${grantLabel("full_session")}」(マスターのサインインのある既定のセッション)、「${grantLabel("private")}」(何も残さないプライベートタブと名前付きのコンテナ)、「${grantLabel("send_files")}」(アップロードを 1 つずつ承認しない)、「${grantLabel("receive_files")}」(ダウンロードをサイトごとに許可しない)、「${grantLabel("fill_logins")}」(下の fill-login。入力のたびにマスターの承認は要る)。マスターの \`[browser] agent_access\` がなければ、どれも外れて始まる: ほかのエージェントに許可があっても、あなたにはない。許可がないコマンドは断られる: 断りの言葉のとおりマスターに一度、メンバーならエスカレーションで頼み、繰り返さず、Playwright などの自前のブラウザに逃げない。頼めないなら、ブラウザなしで進めてできなかったこと (スクリーンショットなど) を報告に書く。\`browser status\` で今の許可が見える。ページに最初のコマンドを送ってから番が終わるまで、そのページはあなたのもの: マスターのクリック・スクロール・キーは効かない。マスターは引き取りボタン (かそのキー) でだけ引き取り、返すまであなたのコマンドは断られる。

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

**マスターが要るとき** — 2 要素認証のコード、captcha などの人かどうかの確認、マスターにしかできないサインイン:

    devhub --tell browser ask --text "認証アプリの 6 桁のコードを入れて、返してください"

ブラウザでマスターに問いを見せ、マスターが返す (終了コード 0) か、できないと言う (終了コード 1、その言葉付き) まで待つ。captcha などの人かどうかの確認 (「ロボットではありません」も) に答えるのはマスター: 自分で解いたり避けたりしようとせず、出たらすぐ頼む。パスワードを自分で入力しない (type や fill で打たない): 下の fill-login で DevHub に入れさせる。

**ログイン画面では** (「${grantLabel("fill_logins")}」の許可が要る) DevHub がマスターの登録したログイン情報を入れる。値はあなたに渡らない: DevHub が欄に直接入れ、答え・スナップショット・ログでは \`${MASK_FORM}\` と伏せる。

    devhub --tell browser logins                          # このページのオリジンに合う ID とヒント (秘密は出ない)
    devhub --tell browser fill-login --user alice@example.test   # ヒントで選んだ ID。1 つしかなければ --user は要らない
    devhub --tell browser click --ref e9 --element "Sign in"     # 送信は自分で

- 入力のたびにマスターが承認する。例外はマスターが設定の [secrets] remember_until_quit に書いた出どころのものだけで、同じエージェントが同じ項目を同じオリジンに入れる承認を、長くても DevHub を終えるまで覚える (承認はあなたの会話に出る DevHub のカードのボタン、Mac なら続けて Touch ID)。答えが来るまで待つ: 時間切れはなく、マスターが答えるまで続く。断られたら理由を読み、繰り返さない。
- 欄は DevHub がページから見つける。見つからない・違うときは \`--username-ref eN --password-ref eN\` (ref は \`snapshot\` から) で指す。ユーザー名とパスワードが別のページなら、それぞれのページで fill-login する。
- **入力する前のページで evaluate も CDP の直接の命令も使わない。** 使ったページ (スクリプトを入れた、DOM を書き換えた) には入力されない: 断りのとおり読み込み直してから、使わずに頼む。入力したあとは、このページが変わるまで drag、evaluate と CDP の直接の命令は使えない (${WORKS_ON_FILLED} は使える)。
- http のページには https のログイン情報を入れない: https の URL で開き直す。合うものがなければ、断りの言葉にあるとおりマスターに登録を頼む (メンバーならエスカレーションで)。
- ワンタイムパスワードは、1Password の項目なら fill-login がコードの欄にいっしょに入れる。欄が次の画面にあるなら、承認されたログインのあと ${timeLength(LOGIN_CODE_MS)}以内に同じタブで \`fill-login --otp\` (承認は要らない)。DevHub の項目はコードを持たない: そのときや項目にコードがないときは、コードは \`browser ask\` でマスターに頼む。
- 1Password が断ったとき、承認を求めるときは、/devhub の「シークレットの要るコマンド」と同じ。
- PIN や API キーのように 1 つの欄に入れるものは \`browser fill-secret --ref eN <参照>\`。入れられるのはマスターが [secrets] for_agents に書いた参照だけ。
- 入力した欄がパスワードとして伏せられていない (表示に切り替えた) 間は、スクリーンショットは断られる。

プライベートタブ (\`tabs new URL --incognito\`) は何も残さない: サインインの流れを最初から試すのに使う。複数のアカウントを同時に使うなら、自分のコンテナに名前を付ける: \`tabs new URL --container admin\`、\`--container guest\` (同じ名前は同じサインイン)。見て操作できるのは自分のコンテナのタブだけで、あなたが終わると閉じる。タブに働く verb はどれも \`--tab N\` を取る (スクリプトの \`run\` は取らない: 先に \`tabs select N\`)。既定は自分の今のタブで (まだなければ、いま前に出ているタブがそれになる)、マスターがあとで前に出したタブではない。前回の DevHub から残ったタブは、マスターが表示するかあなたが操作するまで読み込まれない: \`tabs\` には「${TAB_NOT_LOADED}」と前回のタイトルと URL で出て、そのタブへの verb (\`tabs select N\` を含む) はまず読み込み、読み込み終えてから行う。すべての verb は \`devhub --tell help\` にある。ホストからも同じソケットで同じ verb が使える。

**ファイル。** あなたのためにダイアログが出ることはなく、ダイアログで止まることもない:

- **ダウンロード** (クリックでダウンロードが始まったもの) はワークスペースの \`${AGENT_DOWNLOADS}/\` に保存される (既存のファイルは上書きしない)。既定では、そのサイトからのダウンロードをマスターがブラウザのペーンで許可するまで、何も保存されない (あなたは答えられない)。マスターがあなたに「${grantLabel("receive_files")}」を許可していれば (\`browser status\` に出る)、聞かずにすぐ保存される (マスターがいつも拒否すると決めたサイトは除く)。次の答えの \`### ${DOWNLOADS_PART}\` に、保存先、許可待ち、ダウンロード中、失敗とその理由が出る。\`devhub --tell browser downloads\` で全部を並べる。
- **アップロード**: ページのアップロードの操作を押してもダイアログは出ず、答えの \`### ${MODAL_PART}\` にファイル選択が待っていると出る。ファイルを指す:

      devhub --tell browser file-upload --path ./report.pdf     # ファイルごとに --path。input 要素なら --ref eN

  既定ではマスターが DevHub でファイルごとに承認する (別のものを選ぶ、断るもある。断られたら終了コード 1 で理由が出る: 繰り返さずマスターに聞く)。マスターがあなたに「${grantLabel("send_files")}」を許可していれば (\`browser status\` に出る)、ワークスペースのフォルダの中のファイルはすぐ送られ、それ以外は断られる: 先にフォルダへコピーする。ファイルは DevHub のあるマシンのもの: ホストからならマスターに頼む。

**ページのダイアログ** (\`alert\`・\`confirm\`・\`prompt\`、入力の途中で離れようとしたときの「離れますか」) もネイティブには出ない。あなたのコマンドでページがダイアログを開くと、そのコマンドはすぐ答えを返し、\`### ${MODAL_PART}\` に \`${DIALOG_MARK}\` として種類・サイト・ページの言葉 (prompt なら既定の入力) が出る。ページは答えを待って止まっているので、内容を読んで自分で判断して答える:

    devhub --tell browser handle-dialog --accept                      # OK (alert を閉じる、離れる)
    devhub --tell browser handle-dialog --dismiss                     # キャンセル (とどまる)
    devhub --tell browser handle-dialog --accept --prompt-text "東京"  # prompt に入れて OK

答えるまで、そのタブへのほかのコマンドはダイアログを添えて断られる。同じ問いはブラウザのペーンにもマスター向けに出ていて、マスターが先に答えることもある (そのときは次の答えにダイアログが出なくなる)。削除や送信の確認など、取り返しのつかない操作の確認は、頼まれた作業の範囲かどうかを確かめてから OK する。CDP でつないでいるなら \`Page.javascriptDialogOpening\` が届き、\`Page.handleJavaScriptDialog\` で答える (Playwright は \`page.on("dialog")\` を付けなければ自動でキャンセルするので、判断するなら付ける)。ダイアログとその答えは \`browser log\` に残る。

DevHub のあるマシンでは、DevHub のブラウザに CDP でつなぐこともできる (許可がなければ同じく断られる)。Playwright・puppeteer・ヘッドレスブラウザを入れたり使ったり、自前のブラウザを起動するスクリプトを書いたりしない。すでにある Playwright のライブラリや Playwright MCP がこの先につなぐのはよい:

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
