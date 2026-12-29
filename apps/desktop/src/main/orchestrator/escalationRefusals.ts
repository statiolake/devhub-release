/**
 * The refusals of an Agent's escalation body that breaks a rule of
 * `model/escalationVisuals.ts`: one with no visual, and one whose
 * attachments the body does not place. They are the Agent's to read (the
 * `devhub` CLI's answer to `escalation new`, `task done`, `escalation edit
 * --body`), so they name its CLI: how to take a screenshot, `--attach`,
 * `NO_VISUAL_FLAG`. What a figure is for is said in `model/figureGuide.ts`.
 * Nothing here is drawn for the person.
 */

import {
	FIGURE_EXAMPLE,
	FIGURE_PURPOSE,
	figureForms,
	NO_FIGURE_CHOICE,
	PICTURE_PLACED,
	VISUALS_COUNTED,
} from "../../model/figureGuide.js";
import { pictureReference } from "../../model/escalationVisuals.js";

/**
 * The refusal of `command`'s body with no visual, complete on its own: what
 * is missing, what counts (a body whose only figure is one that does not
 * count reads why), what a figure is for, which form this question asks for,
 * how a picture is placed, and when the choice of none is right.
 */
export function noVisualRefusal(command: string): string {
	return [
		`${command} の本文に視覚資料がありません (まだ上がっていません)。${VISUALS_COUNTED}。`,
		`${FIGURE_PURPOSE}。`,
		`この問いに合うものを 1 つ選んで作り、本文に置いて ${command} をやり直してください:`,
		figureForms(),
		`${FIGURE_EXAMPLE}。`,
		`${PICTURE_PLACED}。画面は devhub --tell browser take-screenshot で撮れます (使い方は /devhub-browser)。`,
		`${NO_FIGURE_CHOICE}。`,
	].join("\n");
}

/** The refusal of attachments the body does not place, naming each and how. */
export function unreferencedRefusal(names: readonly string[]): string {
	return [
		`添付 ${names.join("、")} が本文のどこにも置かれていません。添付は本文の見せたい箇所に埋め込むものです (本文の下に並べることはしません)。`,
		`本文のその箇所に ${names.map((name) => pictureReference(name, "説明")).join("、")} と書き (添付のファイル名そのもので指す。コードブロックやインラインコードの中は数えません)、それが何を示すかを言葉でも説明して、やり直してください。要らない添付なら --attach から外してください。`,
	].join("\n");
}
