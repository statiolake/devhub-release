/**
 * The refusals of an Agent's escalation body that breaks a rule of
 * `model/escalationVisuals.ts`: one with no visual, and one whose
 * attachments the body does not place. They are the Agent's to read (the
 * `devhub` CLI's answer to `escalation new`, `task done`, `escalation edit
 * --body`), so they name its CLI: how to take a screenshot, `--attach`,
 * `NO_VISUAL_FLAG`. Nothing here is drawn for the person.
 */

import { FIGURE_FENCE_WORDS } from "../../model/figures.js";
import { NO_VISUAL_FLAG } from "../../model/escalationVisuals.js";

/** The figure blocks a body may carry, as they are written. */
function figureFences(): string {
	return FIGURE_FENCE_WORDS.map((word) => `\`\`\`${word}`).join("、");
}

/**
 * The refusal of `command`'s body with no visual, complete on its own:
 * what is missing and why, how to take and place a screenshot or write a
 * figure, and when the opt-out is right.
 */
export function noVisualRefusal(command: string): string {
	return [
		`${command} の本文にスクリーンショットも図もありません。エスカレーションは言葉だけでなく見せるものにします: マスターが状況をひと目で分かるように、本文に視覚資料を 1 つ以上置き、それが何を示すかを言葉でも説明してください。`,
		`- 画面や出力なら: /devhub-browser でスクリーンショットを撮り (devhub --tell browser take-screenshot、示されたファイルを Read して確かめる)、手元の画像ファイルでもよいので、--attach shot.png=説明 で添付し、本文の見せたい箇所に ![説明](shot.png) と書きます (添付はファイル名だけで指します)。`,
		`- 構造・流れ・比較なら: 本文に図のブロックを書きます (${figureFences()}。DevHub が図として描きます)。`,
		`どんなスクリーンショットや図を作っても説明の助けにならない問いのときだけ ${NO_VISUAL_FLAG} を付けて ${command} をやり直してください。まだ作っていないだけなら付けません (付けたことはマスターに表示されます)。`,
	].join("\n");
}

/** The refusal of attachments the body does not place, naming each and how. */
export function unreferencedRefusal(names: readonly string[]): string {
	return [
		`添付 ${names.join("、")} が本文のどこにも置かれていません。添付は本文の見せたい箇所に埋め込むものです (本文の下に並べることはしません)。`,
		`本文のその箇所に ${names.map((name) => `![説明](${name})`).join("、")} と書き (添付のファイル名そのもので指す。コードブロックやインラインコードの中は数えません)、それが何を示すかを言葉でも説明して、やり直してください。要らない添付なら --attach から外してください。`,
	].join("\n");
}
