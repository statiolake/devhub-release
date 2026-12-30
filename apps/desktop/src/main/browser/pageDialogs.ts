/**
 * What a page's dialogs say, to the person and to an Agent (`docs/browser.md`,
 * "A page's dialogs"); `HeldDialogs` holds them. Pure, so the words are tested
 * without a window.
 */

import { DIALOG_MARK } from "../../model/browserAnswerWords.js";
import type { AgentId } from "../../model/ids.js";
import { timeLength } from "../../model/amounts.js";
import { cutTo } from "../../model/cutText.js";
import type {
	PageDialogAsk,
	PageDialogType,
} from "../../model/browserStates.js";
import { type AgentOnRoad } from "./audit.js";
import type { QuestionRow } from "../questions/questions.js";
import { siteHost } from "../../model/browserAddress.js";

export interface PageDialog extends PageDialogAsk {
	/** Unique in the run. */
	readonly id: number;
	/** Whose page it is (`WorkspaceBrowserImpl.agentOf`); absent: the person's. */
	readonly agentId?: AgentId;
}

/**
 * How long a 離れる lets the page's next ask to stay go unheeded: for the leave
 * repeated, or made again by whoever answered.
 */
export const MAY_LEAVE_MS = 60_000;

/** For an Agent that answered 離れる. */
export const MAY_LEAVE_WORDS = `${timeLength(MAY_LEAVE_MS)}以内の次の移動 (同じ navigate をもう一度) は止められない。`;

export type DialogAnswerer =
	| { readonly kind: "person" }
	| ({ readonly kind: "agent" } & AgentOnRoad);

/** From Electron's `dialogType`; an unknown one is an alert (one answer, OK). */
export function pageDialogType(electronType: unknown): PageDialogType {
	return electronType === "confirm" || electronType === "prompt"
		? electronType
		: "alert";
}

/**
 * As a question names it to the person: the origin, or the address itself when
 * it has none.
 */
export function shownSite(url: string): string {
	try {
		const origin = new URL(url).origin;
		return origin === "null" ? url : origin;
	} catch {
		return url;
	}
}

/**
 * Not `beforeunload`, which Electron answered already (the page stayed, and
 * goes on), nor `resend`, which is DevHub's.
 */
export function dialogBlocks(dialog: Pick<PageDialog, "type">): boolean {
	return dialog.type !== "beforeunload" && dialog.type !== "resend";
}

export function dialogKindWords(type: PageDialogType): string {
	switch (type) {
		case "alert":
			return "メッセージ（alert）";
		case "confirm":
			return "確認ダイアログ（confirm）";
		case "prompt":
			return "入力ダイアログ（prompt）";
		case "beforeunload":
			return "離れる前の確認（beforeunload）";
		case "resend":
			return "フォームをもう一度送る前の確認";
	}
}

/** The one that goes on first; an alert has no other. */
export function dialogRows(
	type: PageDialogType,
): readonly QuestionRow<"accept" | "deny">[] {
	switch (type) {
		case "alert":
			return [{ word: "accept", label: "OK" }];
		case "confirm":
		case "prompt":
			return [
				{ word: "accept", label: "OK" },
				{ word: "deny", label: "キャンセル", refuses: true },
			];
		case "beforeunload":
			return [
				{ word: "accept", label: "離れる" },
				{ word: "deny", label: "とどまる", refuses: true },
			];
		case "resend":
			return [
				{ word: "accept", label: "もう一度送る" },
				{ word: "deny", label: "やめる", refuses: true },
			];
	}
}

/** For an Agent, of a dialog that is not its to answer. */
export const PERSON_ANSWERS = "答えるのはマスターだけ: ペーンでの答えを待つ";
export const PAGE_HELD_BY_DIALOG =
	"ページはダイアログの答えを待って止まっている";
const PAGE_WAITS = `${PAGE_HELD_BY_DIALOG}。`;

/** For `### Modal state`: what the page asks, and how to answer it. */
export function dialogModalLine(dialog: PageDialog): string {
	const from = `- ${DIALOG_MARK} ${siteHost(dialog.site)} の${dialogKindWords(dialog.type)}`;
	const said = `${from}: ${JSON.stringify(dialog.message)}`;
	// A page the person drives: theirs to answer, and the Agent waits.
	if (dialog.agentId === undefined)
		return `${dialog.message === "" ? from : said} — マスターが操作しているページのもの。${dialogBlocks(dialog) ? PAGE_WAITS : ""}${PERSON_ANSWERS}`;
	switch (dialog.type) {
		case "alert":
			return `${said} — ${PAGE_WAITS}'devhub --tell browser handle-dialog --accept' で閉じる`;
		case "confirm":
			return `${said} — ${PAGE_WAITS}OK なら 'devhub --tell browser handle-dialog --accept'、キャンセルなら --dismiss`;
		case "prompt":
			return `${said} (既定の入力 ${JSON.stringify(dialog.defaultText ?? "")}) — ${PAGE_WAITS}'devhub --tell browser handle-dialog --accept --prompt-text T' で T を入れて OK (--prompt-text なしなら既定の入力のまま)、キャンセルなら --dismiss`;
		case "beforeunload":
			return `${from}: ページが離れるのを止めた (入力した内容が失われるかもしれないため)。ページはそのまま。離れてよいなら 'devhub --tell browser handle-dialog --accept' のあと、${timeLength(MAY_LEAVE_MS)}以内に同じ移動をもう一度する (今度は止められない)。とどまるなら --dismiss`;
		case "resend":
			return `${from}: ${PERSON_ANSWERS}`;
	}
}

export function dialogWaitingRefusal(dialog: PageDialog): string {
	return `このタブの${PAGE_HELD_BY_DIALOG}ため、ほかのコマンドは届かない。先に答える (マスターがペーンで答えてもよい):\n${dialogModalLine(dialog)}`;
}

/**
 * For the Agent's result and the browser log: a prompt's text is never said,
 * only how long it was.
 */
export function dialogAnswerWords(
	dialog: Pick<PageDialog, "type">,
	accept: boolean,
	text: string | undefined,
): string {
	switch (dialog.type) {
		case "alert":
			return "OK で閉じた";
		case "confirm":
			return accept ? "OK で答えた" : "キャンセルで答えた";
		case "prompt":
			return accept
				? text === undefined
					? "既定の入力のまま OK で答えた"
					: `${String([...text].length)} 文字を入れて OK で答えた`
				: "キャンセルで答えた";
		case "beforeunload":
		case "resend": {
			const [yes, no] = dialogRows(dialog.type);
			return `「${(accept ? yes : no)!.label}」で答えた`;
		}
	}
}

/**
 * As the log and the Agent read it: `マスターがペーンで`, `エージェントが CDP
 * で`.
 */
export function dialogAnswererWords(by: DialogAnswerer): string {
	return by.kind === "person"
		? "マスターがペーンで"
		: `エージェントが${by.road === "cdp" ? " CDP " : by.road === "script" ? "スクリプト" : "コマンド"}で`;
}

/** One line for the browser log. */
export function dialogAuditTarget(
	dialog: Pick<PageDialog, "type" | "site" | "message">,
): string {
	return `${dialog.type} ${siteHost(dialog.site)} ${JSON.stringify(cutTo(dialog.message, 200))}`;
}
