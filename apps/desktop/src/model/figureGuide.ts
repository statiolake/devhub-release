/**
 * What a figure is for, in the words every Agent is told it in: the one
 * place they are written.
 *
 * A rule that asks for *a* figure is met most cheaply by a list with boxes
 * round it, which tells the master nothing the words did not. So what is
 * asked for is what the figure does, with a test its writer can apply; its
 * form follows from what is asked and not from the tool; and leaving it out
 * is a choice as good as making one.
 *
 * It is said in full where it is needed: in the refusal of a body that shows
 * nothing (`main/orchestrator/escalationRefusals.ts`), read by an Agent that
 * is about to add a figure because it was told to. The texts read long before
 * that hold only the rule (`VISUAL_RULE`: the leader's charter, the help of
 * `escalation new` and `task done`, the member's skill, which has the purpose
 * and the form of a race: `TIME_AXIS`).
 */

import { NO_VISUAL_FLAG, NO_VISUAL_SHOWN } from "./escalationVisuals.js";
import { figureFenceWords } from "./figures.js";

/** What a figure is for, and the test its writer applies to it. */
export const FIGURE_PURPOSE =
  "図は、文では伝わりにくいこと (画面のどこか、何が何に変わったか、どれだけか、何と何がどの順で重なるか、何が何に触れるか) を見せるもので、図だけを見た人に要点が伝わるように描く。図を消しても何も失われないなら図ではない: 箱の中身を箇条書きにできるなら、箇条書きで書く";

/** The form of what overlaps in time, easily written as a list of its steps. */
export const TIME_AXIS =
  "```svg の時間軸。動くものごとに 1 段、出来事を起きた時刻の位置に置き、まずい重なりに印";

/** A figure's form, by what the question is about. */
export const FIGURE_FORMS: readonly {
  readonly about: string;
  readonly form: string;
}[] = [
  {
    about: "画面が変わる",
    form: "前と後のスクリーンショットを表の 2 つのセルに並べ、変わった所を大きく撮る (take-screenshot --ref) か、どこかを言う",
  },
  {
    about: "数、測った結果",
    form: "```vega-lite のグラフ。軸に単位、判断の境目 (目標、上限、前の値) に線",
  },
  {
    about: "案から選ぶ",
    form: "同じ 1 つの例を、案ごとに「どう見えるか・どう動くか」で並べて描く",
  },
  {
    about: "順序、競合、時間",
    form: TIME_AXIS,
  },
  {
    about: "構造、影響の範囲",
    form: "```svg。問いに関わる実物 (ファイル、プロセス、データ) だけを名前で置き、問題の 1 つに印",
  },
  {
    about: "レイアウト、デザイン",
    form: "その見た目の絵 (試作の画面のスクリーンショットか ```svg)",
  },
];

/** `FIGURE_FORMS`, one line each. */
export function figureForms(): string {
  return FIGURE_FORMS.map(({ about, form }) => `- ${about} → ${form}`).join(
    "\n",
  );
}

/** A figure that was none, and what it should have been. */
export const FIGURE_EXAMPLE =
  "例: 「保存を 2 回押すと 2 件できる」に「押す → 送る → 登録 → 完了」の箱 4 つは、文と同じことを言うだけで、どこで重なるかが見えない。「画面」と「サーバー」の 2 段の時間軸に、1 件目の登録を 0〜800 ms の帯、2 回目の押下を 300 ms の印で置き、残りの 500 ms を塗って「まだ 1 件目が見えないので 2 件目を作る」と書けば、図だけで分かる";

const fences = (shows: boolean) =>
  figureFenceWords(shows)
    .map((word) => `\`\`\`${word}`)
    .join("、");

/** What counts as a visual (`FigureKind.shows`), and what is drawn all the same. */
const COUNTED = `数えるのは、本文に置いた画像ファイル、${fences(true)}。${fences(false)} は描かれるが数えない`;

/** When a body needs no figure. */
const WORDS_DO = "文や表、出力の引用で足りる";
const FILLER = "埋めるための図は、ないより悪い";

/** `COUNTED`, and why Mermaid does not count. */
export const VISUALS_COUNTED = `${COUNTED} (箱と矢印の置き場所を道具が決めるので、何を見せるかを考えないまま書けてしまう)`;

/** How a picture file is placed in a body: by its name alone, whatever path it was attached by. */
export const PICTURE_PLACED =
  "画像は --attach shot.png=説明 で添付し、本文の見せたい箇所に ![説明](shot.png) と、パスを付けずファイル名だけで置く (置かない添付は断られる)";

/** When a body is right without a figure, and how that is said. */
export const NO_FIGURE_CHOICE = `${FILLER} (読み解く手間だけが増える)。${WORDS_DO}問いなら、図は作らず ${NO_VISUAL_FLAG} を付ける: それも正しい選択で、マスターには「${NO_VISUAL_SHOWN}」と出る`;

/** The rule, short, for the texts read before a body is written. */
export const VISUAL_RULE = `本文には視覚資料を 1 つ以上置くか (${COUNTED})、${WORDS_DO}なら ${NO_VISUAL_FLAG} を付ける (それも正しい選択。どちらもない本文は断られる)。${FILLER}`;
