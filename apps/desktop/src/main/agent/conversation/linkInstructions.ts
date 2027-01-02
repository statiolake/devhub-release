import {
	SSH_IS_SET_UP,
	PASSWORD_NOT_KEPT,
	PASSPHRASE_KEPT,
	NOTHING_WITHOUT_GRANT,
} from "../../../model/sshWords.js";
import { CHILD_ON_ANOTHER } from "../../../model/verbCards.js";
import { SCHEDULE_TOOLS } from "./claude/tools.js";
import {
	grantLabel,
	EACH_FILL,
	NO_OWN_BROWSER,
	ASK_AS_REFUSED,
	EACH_HANDED,
	EACH_SSH,
	valueUnseen,
	LISTED_FOR_AGENTS,
	NO_OTHER_WAY,
} from "../../../model/grants.js";
import { NAVIGATE_FOR, SEEN_IN_IT } from "../../../model/browserVerbCards.js";
import { CHART_DATA_RULE } from "../../../model/figures.js";
import { devhubCommandIs } from "../devhubCommand.js";

export const WORK_WITH_LOOKS = "UI や Web ページの変更";

/**
 * What a GUI Agent is told about naming files, and why it is:
 * `docs/agent-gui.md`, "File paths are links". A terminal's Agent is not told:
 * its screen would only show the brackets.
 */
export const FILE_LINK_INSTRUCTIONS = [
	"ファイルのリンク: この会話は DevHub に表示され、ローカルのファイルへの Markdown リンクは、あなたの隣のレビュー タブでそのファイルを変更を描いた形でその行に開く (ワークスペースの外のものはエディタで開く)。",
	"ファイルに触れるときはいつも、作業フォルダからの相対パス (その外のファイルだけ絶対パス) を行き先にした Markdown リンクで書く。",
	"行は #L42、範囲は #L42-L50。例: [src/app.ts:42](src/app.ts#L42)、[README.md](README.md)。",
	"空白を含む行き先は山かっこで囲む: [my file.ts](<docs/my file.ts#L3>)。",
	"このマシンにあるファイルを GitHub などリモートの URL でリンクしない。",
].join(" ");

/**
 * Everything is drawn as an image or in a frame that loads nothing, so it is
 * asked to be self-contained in order to draw at all.
 */
export const RICH_OUTPUT_INSTRUCTIONS = [
	"リッチな出力: DevHub は閉じた ```svg、```mermaid、```markdown、```marp (Marp のスライド。front matter に `marp: true`)、```diff、```html、```vega-lite (JSON の spec) のブロックを描き、![alt](path) で書いたローカルのファイル (パスはファイルのリンクと同じ) を埋め込む — PNG/JPEG (matplotlib の出力など)、.svg、.md (Marp も)、.mmd、.diff、.html、.vl.json。ファイルが変わると描き直す。",
	`どれも自己完結させる: スクリプトや外部のリソースは使わない (グラフの${CHART_DATA_RULE})。`,
	"図: まずインラインの ```svg。直していくようになったら SVG をファイルに書いて埋め込む。地の色は人のテーマしだいで暗いことも明るいこともあるので、文字と線は `currentColor` (テーマの字の色) で描くか、自分の背景を敷く (何も書かない黒は暗い地で見えない)。",
	"グラフ: インラインの ```vega-lite か、スクリプトの出力 (PNG、spec のファイル) を埋め込む。",
	"スライド: Marp。.md ファイルを埋め込むのがよい。文書: HTML。ファイルを埋め込むのがよい。変更の提案: ```diff。",
	"アスキーアートは使わない: 絵になるものは SVG で。頼まれていなければ、文より絵のほうが伝わるところだけ、小さく描く。",
].join(" ");

export const PAGES_LOOKED_AT = `${SEEN_IN_IT}を見る・試す`;

/** The pages an Agent lands on that say it is not where it meant to be, and the way on. */
export const LOST_PAGES = "エラー、サインイン画面、空のページ";
export const FROM_THE_TOP_AGAIN =
	"サイトのトップページに戻り、そこからクリックでたどる";

/**
 * How an Agent moves in a browser is here too, not only in the skill
 * (`browserSkillText` has the whole of it), since every Agent reads this and
 * not every one opens the skill.
 */
export const BROWSER_INSTRUCTIONS = [
	`ブラウザ: ${PAGES_LOOKED_AT}・スクリーンショットを撮るときは、DevHub のブラウザを /devhub-browser のとおりに使う。`,
	`${NO_OWN_BROWSER}。`,
	`navigate は入口 (${NAVIGATE_FOR}) だけ: サイトの中は URL を推測して開かず、人と同じように snapshot で読んで click でたどる。`,
	`開いた先が${LOST_PAGES}なら、${FROM_THE_TOP_AGAIN} (そこでも求められたらログインする)。captcha などの人かどうかの確認は自分で解かず devhub --tell browser ask --text "<頼むこと>" でマスターに頼む。`,
	`成果物のスクリーンショットを撮りたいとき: 見た目のある成果物 (${WORK_WITH_LOOKS}) が完成したら、報告にスクリーンショットを添える。撮るのは /devhub-browser で (devhub --tell browser navigate <入口の URL>、wait-for --load、中の画面なら snapshot と click で開き、take-screenshot のあと、示されたファイルを読んで確かめ、そのファイルを報告に埋め込む)。`,
	`ブラウザの許可がないと断られたら、${ASK_AS_REFUSED}、別のブラウザにも逃げない。`,
	`ログイン画面ではパスワードを自分で入力しない: devhub --tell browser logins で ID とヒントを見て fill-login --user <ID> で DevHub に入れさせる (${valueUnseen("あなた")}。${EACH_FILL})。入力する前のページで evaluate も CDP の直接の命令も使わない。`,
].join(" ");

/** The rules it tells of are in `docs/secrets.md`, "Programs" and "SSH". */
export const SECRETS_INSTRUCTIONS = [
	`シークレット: API トークンやパスワードを自分で探したり、引数に書いたり、ファイルに書き出したりしない。要るコマンドには、devhub --tell secrets exec --env <変数>=<参照> -- <コマンド> (標準入力なら --stdin <参照>。curl なら -H @-) で DevHub に渡させる (参照は${LISTED_FOR_AGENTS}ものだけ。${EACH_HANDED}。出力の値は伏せられて返る。使い方は /devhub)。`,
	`ssh のパスワードと鍵での署名は DevHub が答える (DevHub のあるマシンで動く${SSH_IS_SET_UP}: SSH_AUTH_SOCK と SSH_ASKPASS を変えず、パスワードを引数や sshpass で渡さない。${EACH_SSH}。${PASSWORD_NOT_KEPT}。${PASSPHRASE_KEPT}。「${grantLabel("ssh")}」の${NOTHING_WITHOUT_GRANT} (鍵のコメントと断りの言葉がそう言う)。初めてのホストの鍵はマスターが DevHub で指紋を見て受け入れ、変わったホスト鍵は誰も受け入れない。使い方は /devhub の「SSH」)。`,
	`「${grantLabel("secrets_for_programs")}」や「${grantLabel("ssh")}」の許可がない、for_agents にない、マスターが承認しなかったと断られたら、${ASK_AS_REFUSED}、${NO_OTHER_WAY}ともしない。`,
].join(" ");

export const LOOP_INSTRUCTIONS = `あとで、または繰り返し: 「45 分後に確かめて」のように時間をおいてする頼みは、sleep で待ったり CLI 自身の予定 (${SCHEDULE_TOOLS.join("、")}、/loop など) を使ったりせず、devhub --tell agent loop --every 45m --times 1 --text "<自分への指示>" で DevHub に自分へ送らせて番を終える (繰り返しなら --every 10m だけ、やめるのは agent loop stop)。CLI が止まっていても DevHub が起こして届ける。`;

export const CHILD_COMMAND = 'devhub --tell agent child --text "<頼むこと>"';

/**
 * How an Agent asks another for a part of its own work (`agent child`): said
 * here and not only in the skill, since it is to come to hand
 * before its CLI's own subagents, whose tools it is always shown.
 */
export const CHILD_INSTRUCTIONS = `子エージェント: 自分の作業の一部 (調べもの、レビュー、独立した修正) をほかに任せるときは、${CHILD_COMMAND} で DevHub の子エージェントに頼む。「子エージェントに任せて」「サブエージェントで」「Codex にやらせて」「並列で」と言われたときもこれで、CLI 組み込みのサブエージェント (Agent / Task ツールなど) や codex exec、claude -p は使わない (マスターが名指ししたとき、憲章やスキルが fork などを指定しているとき、自分が子で子を始められないときは別)。答えはコマンドの出力になる (長くなりそうなら --background を付けて先へ進む。答えはメッセージで届く)。${CHILD_ON_ANOTHER} (Codex なら codex のプロファイル。名前とモデルは devhub --tell profile list)。断られても黙って組み込みに替えない。`;

/**
 * Everything DevHub appends to a GUI Agent's instructions. `cli`: the `/devhub`
 * skill's launcher on the Agent's machine (`DevhubSkill.cli`); undefined: none
 * is there.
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
