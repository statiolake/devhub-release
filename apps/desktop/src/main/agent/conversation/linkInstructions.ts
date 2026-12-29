import { SCHEDULE_TOOLS } from "./claude/tools.js";
import {
	grantLabel,
	EACH_FILL,
	NO_OWN_BROWSER,
	ASK_AS_REFUSED,
	EACH_HANDED,
	EACH_SSH,
	valueUnseen,
} from "../../../model/grants.js";
import { NAVIGATE_FOR } from "../../../model/browserVerbCards.js";
import { CHART_DATA_RULE } from "../../../model/figures.js";
import { devhubCommandIs } from "../devhubCommand.js";

/** What a deliverable with something to see is. */
export const WORK_WITH_LOOKS = "UI や Web ページの変更";

/** When its pictures are due. */
export const FINISHED_WITH_LOOKS = `見た目のある成果物 (${WORK_WITH_LOOKS}) が完成したら`;

/** A deliverable that has something to see is reported with pictures of it. */
export const SCREENSHOT_WITH_REPORT = `${FINISHED_WITH_LOOKS}、報告にスクリーンショットを添える。`;

/**
 * What DevHub tells every GUI Agent about naming files: write each file it
 * mentions as a Markdown link to the local path, so the person can click it
 * open in the レビュー tab beside the Agent, at that line, with its changes
 * drawn in place (`docs/review.md`, "File links"; a file outside the
 * Workspace opens in the editor).
 *
 * A bare word is linked only when it names one file, and `a.ts` in a
 * Workspace with three of them names whichever the Agent's directory finds
 * first; a link to GitHub opens the browser, not the file the Agent edited. A
 * Markdown link to the path says which file, and the conversation opens it
 * (`ExternalLink` in `shell/conversation/Markdown.tsx`, read by `pathOfHref`
 * against the Agent's directory).
 *
 * The position is asked for as `#L12` / `#L12-L20` only: the transcript's
 * Markdown drops a target whose first `:` comes before any `/` as an unknown
 * scheme, so `[a.ts:12](a.ts:12)` for a file at the top of the Workspace —
 * and every `file:` URL — would be drawn as a link to nothing. `#L` survives
 * in every path.
 *
 * Only GUI Agents are told: their transcript renders Markdown links, and a
 * terminal's would only show the brackets. Claude gets it as
 * `--append-system-prompt` (`claude/argv.ts`), Codex in the thread's
 * `developerInstructions` (`devhubSkill.ts`, `codexGuiInstructions`). Both
 * are sent again every time the CLI starts or a thread is resumed, so a
 * resumed session is told too.
 */
export const FILE_LINK_INSTRUCTIONS = [
	"ファイルのリンク: この会話は DevHub に表示され、ローカルのファイルへの Markdown リンクは、あなたの隣のレビュー タブでそのファイルを変更を描いた形でその行に開く (ワークスペースの外のものはエディタで開く)。",
	"ファイルに触れるときはいつも、作業フォルダからの相対パス (その外のファイルだけ絶対パス) を行き先にした Markdown リンクで書く。",
	"行は #L42、範囲は #L42-L50。例: [src/app.ts:42](src/app.ts#L42)、[README.md](README.md)。",
	"空白を含む行き先は山かっこで囲む: [my file.ts](<docs/my file.ts#L3>)。",
	"このマシンにあるファイルを GitHub などリモートの URL でリンクしない。",
].join(" ");

/**
 * What every GUI Agent is told about rich output: the transcript draws a
 * closed block of each previewable kind (`shell/conversation/previewKinds.ts`)
 * as what it says — a picture, a deck, a change, a page, a chart — and embeds
 * a local file written as a Markdown image (`FileEmbed.tsx`), redrawn when
 * the file changes. So the Agent is told which fences and files those are,
 * and when to use which: a small or one-off picture inline, one that is being
 * revised as a file it embeds (so it is not written out again each time);
 * SVG for a figure, Vega-Lite for a chart, Marp for slides and HTML for a
 * document, a diff for a proposed change, and never ASCII art. Everything is
 * drawn as an image or in a frame that loads nothing, so it is asked to be
 * self-contained in order to draw at all.
 */
export const RICH_OUTPUT_INSTRUCTIONS = [
	"リッチな出力: DevHub は閉じた ```svg、```mermaid、```markdown、```marp (Marp のスライド。front matter に `marp: true`)、```diff、```html、```vega-lite (JSON の spec) のブロックを描き、![alt](path) で書いたローカルのファイル (パスはファイルのリンクと同じ) を埋め込む — PNG/JPEG (matplotlib の出力など)、.svg、.md (Marp も)、.mmd、.diff、.html、.vl.json。ファイルが変わると描き直す。",
	`どれも自己完結させる: スクリプトや外部のリソースは使わない (グラフの${CHART_DATA_RULE})。`,
	"図: まずインラインの ```svg。直していくようになったら SVG をファイルに書いて埋め込む。地の色は人のテーマしだいで暗いことも明るいこともあるので、文字と線は `currentColor` (テーマの字の色) で描くか、自分の背景を敷く (何も書かない黒は暗い地で見えない)。",
	"グラフ: インラインの ```vega-lite か、スクリプトの出力 (PNG、spec のファイル) を埋め込む。",
	"スライド: Marp。.md ファイルを埋め込むのがよい。文書: HTML。ファイルを埋め込むのがよい。変更の提案: ```diff。",
	"アスキーアートは使わない: 絵になるものは SVG で。頼まれていなければ、文より絵のほうが伝わるところだけ、小さく描く。",
].join(" ");

/** How what an Agent made is shown in its report. */
export const SCREENSHOT_OF_WORK = `成果物のスクリーンショットを撮りたいとき: ${SCREENSHOT_WITH_REPORT}撮るのは /devhub-browser で (devhub --tell browser navigate <入口の URL>、wait-for --load、中の画面なら snapshot と click で開き、take-screenshot のあと、示されたファイルを読んで確かめ、そのファイルを報告に埋め込む)。`;

/** What DevHub's browser is for. */
export const PAGES_LOOKED_AT = "Web ページやローカルの開発サーバーを見る・試す";

/** The pages an Agent lands on that say it is not where it meant to be, and the way on. */
export const LOST_PAGES = "エラー、サインイン画面、空のページ";
export const FROM_THE_TOP_AGAIN =
	"サイトのトップページに戻り、そこからクリックでたどる";

/** The checks only the person passes. */
export const HUMAN_CHECK = "captcha などの人かどうかの確認";

/** Whose hands a password never goes through. */
export const PASSWORD_NOT_TYPED = "パスワードを自分で入力しない";
export const PASSWORD_NOT_PASSED = "パスワードを引数や sshpass で渡さない";

/** What keeps a page one DevHub fills a login into. */
export const UNTOUCHED_BEFORE_FILL =
	"入力する前のページで evaluate も CDP の直接の命令も使わない";

/**
 * What every GUI Agent is told about browsers: the Workspace's browser is
 * DevHub's own (`docs/browser.md`), driven through `/devhub-browser`, so a
 * page — a local dev server included — is looked at, tried and photographed
 * there, never through a Playwright, puppeteer or headless browser of the
 * Agent's own. How it moves is here too, not only in the skill, since every
 * Agent reads this and not every one opens the skill: the entrance opened,
 * the rest walked from page to page as a person does (`browserSkillText`
 * has the whole of it). And the use it is most often wanted for is named
 * outright: a finished deliverable that has something to see (a UI or a Web
 * change) is reported with screenshots, taken with `/devhub-browser`.
 */
export const BROWSER_INSTRUCTIONS = [
	`ブラウザ: ${PAGES_LOOKED_AT}・スクリーンショットを撮るときは、DevHub のブラウザを /devhub-browser のとおりに使う。`,
	`${NO_OWN_BROWSER}。`,
	`navigate は入口 (${NAVIGATE_FOR}) だけ: サイトの中は URL を推測して開かず、人と同じように snapshot で読んで click でたどる。`,
	`開いた先が${LOST_PAGES}なら、${FROM_THE_TOP_AGAIN} (そこでも求められたらログインする)。${HUMAN_CHECK}は自分で解かず devhub --tell browser ask --text "<頼むこと>" でマスターに頼む。`,
	SCREENSHOT_OF_WORK,
	`ブラウザの許可がないと断られたら、${ASK_AS_REFUSED}、別のブラウザにも逃げない。`,
	`ログイン画面では${PASSWORD_NOT_TYPED}: devhub --tell browser logins で ID とヒントを見て fill-login --user <ID> で DevHub に入れさせる (${valueUnseen("あなた")}。${EACH_FILL})。${UNTOUCHED_BEFORE_FILL}。`,
].join(" ");

/**
 * What every GUI Agent is told about secrets for the programs it runs
 * (`docs/secrets.md`, "Programs"): an API token is never looked for, typed
 * or put in an argv; DevHub hands a reference of `[secrets] for_agents` to
 * the program through `secrets exec`, each run approved by the person (`EACH_HANDED`); ssh's
 * passwords and signatures are DevHub's to answer, a key's passphrase never
 * handed out (`SSH_ASKPASS`, `SSH_AUTH_SOCK`, "SSH"); and a refusal (no grant, a reference not listed, the person said no) is passed
 * on as it says, never worked around.
 */
export const SECRETS_INSTRUCTIONS = [
	`シークレット: API トークンやパスワードが要るコマンドは、値を自分で探したり引数に書いたりせず、devhub --tell secrets exec --env <変数>=<参照> -- <コマンド> (標準入力なら --stdin <参照>。curl なら -H @-) で DevHub に渡させる (参照はマスターが [secrets] for_agents に書いたものだけ。値は引数に入れない。${EACH_HANDED}。出力の値は伏せられて返る。使い方は /devhub)。`,
	`ssh のパスワードと鍵での署名は DevHub が答える (このマシンの ssh には SSH_AUTH_SOCK と SSH_ASKPASS が設定済み。それを変えず、${PASSWORD_NOT_PASSED}。${EACH_SSH}。パスワードの承認は毎回で、鍵のパスフレーズは DevHub のエージェントが持ち、誰にも渡さない。「${grantLabel("ssh")}」の許可がないあいだは何も渡されず、鍵のコメントと断りの言葉がそう言う。初めてのホストの鍵はマスターが DevHub で指紋を見て受け入れ、変わったホスト鍵は誰も受け入れない。使い方は /devhub の「SSH」)。`,
	`「${grantLabel("secrets_for_programs")}」や「${grantLabel("ssh")}」の許可がない、for_agents にない、マスターが承認しなかったと断られたら、${ASK_AS_REFUSED}、値を別の方法で手に入れようともしない。`,
].join(" ");

/** What an Agent does not come back by: DevHub does not wake it for these. */
export const OWN_SCHEDULE = `CLI 自身の予定 (${SCHEDULE_TOOLS.join("、")}、/loop など)`;

/** How an Agent comes back to something later: its CLI's own schedule would not wake it (`claude/argv.ts`). */
export const LOOP_INSTRUCTIONS = `あとで、または繰り返し: 「45 分後に確かめて」のように時間をおいてする頼みは、sleep で待ったり ${OWN_SCHEDULE} を使ったりせず、devhub --tell agent loop --every 45m --times 1 --text "<自分への指示>" で DevHub に自分へ送らせて番を終える (繰り返しなら --every 10m だけ、やめるのは agent loop stop)。CLI が止まっていても DevHub が起こして届ける。`;

/** The command that does. */
export const CHILD_COMMAND = 'devhub --tell agent child --text "<頼むこと>"';

/**
 * How an Agent asks another for a part of its own work (`agent child`): said
 * here and not only in the skill, since it is meant to come to hand as
 * readily as its CLI's own subagents.
 */
export const CHILD_INSTRUCTIONS = `子エージェント: 自分の作業の一部 (調べもの、レビュー、独立した修正) は、${CHILD_COMMAND} で子エージェントに頼める。CLI のサブエージェントと同じ感覚で使い、答えはコマンドの出力になる (長くなりそうなら --background を付けて先へ進む。答えはメッセージで届く)。別のモデルや別の CLI の目で見てほしいときは --profile <id> を付ける (devhub --tell profile list)。CLI 自身のサブエージェントも使ってよい。`;

/**
 * Everything DevHub appends to a GUI Agent's instructions, in this order:
 * Claude's `--append-system-prompt` and Codex's `developerInstructions`.
 * One line: it is a command-line argument, and an Agent host is handed its
 * CLI's arguments one per line (`hostLink.ts`).
 *
 * `cli` is the launcher of the `/devhub` skill on the Agent's machine
 * (`DevhubSkill.cli`: this Mac's, or the shim's on an SSH host): the
 * instructions below say `devhub` for it, so it is named first, as the
 * skills name it (`devhubCommandIs`). Bare `devhub` is not on an Agent's
 * PATH. With no skill on the machine there is no launcher to name.
 */
export function guiAgentInstructions(cli: string | undefined): string {
	return [
		...(cli === undefined ? [] : [devhubCommandIs(cli)]),
		FILE_LINK_INSTRUCTIONS,
		RICH_OUTPUT_INSTRUCTIONS,
		BROWSER_INSTRUCTIONS,
		SECRETS_INSTRUCTIONS,
		LOOP_INSTRUCTIONS,
		CHILD_INSTRUCTIONS,
	].join(" ");
}
