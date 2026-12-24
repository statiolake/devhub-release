/**
 * A page's JavaScript dialogs — `alert`, `confirm`, `prompt` and a
 * `beforeunload` that asks to stay — as DevHub's questions, never native
 * message boxes (`docs/browser.md`, "A page's dialogs").
 *
 * Electron hands every dialog of a page to its `webContents` as the
 * internal event `-run-dialog` (`info`, `callback`), whose default listener
 * shows a native box (and answers `prompt` with nothing at once). A page's
 * `prompt` reaches it only through DevHub's tab preload: Electron replaces
 * `window.prompt` in a page's main frame with a function that throws
 * "prompt() is not supported.", and the preload gives the page Chromium's
 * own back (`preload/tabPage.ts`), so a prompt is the same `-run-dialog`
 * as an alert or a confirm; a frame's `prompt` is Chromium's already. A
 * tab's page has DevHub's listener instead (`HeldDialogs.watch`): the
 * dialog waits, held, and is asked in the pane's question float, and the
 * Agent whose page it is learns of it and answers it with `handle-dialog`
 * (or CDP's `Page.handleJavaScriptDialog`). Whoever answers first answers
 * it; nothing answers it unasked. `beforeunload` is decided by Electron at
 * once (`will-prevent-unload`): the page stays, and the question is whether
 * to leave after all.
 *
 * The words here are pure, so they are tested without a window.
 */

import { timeLength } from "../../model/amounts.js";
import { cutTo } from "../../model/cutText.js";
import type { PageDialogType } from "../../model/browserStates.js";
import { type AgentRoad } from "./audit.js";
import type { QuestionRow } from "../questions/questions.js";

/** A dialog a tab's page opened and that waits for its answer. */
export interface PageDialog {
	/** DevHub's id for it, unique in the run. */
	readonly id: number;
	readonly type: PageDialogType;
	/** The page's words (none for `beforeunload` and `resend`). */
	readonly message: string;
	/** What a `prompt`'s field holds at first. */
	readonly defaultText?: string;
	/** The site that asks: the origin of the frame that opened it, else its address. */
	readonly site: string;
	/** The Agent whose page it is, by id (`WorkspaceBrowserImpl.agentOf`); absent: the person's. */
	readonly agentId?: string;
}

/**
 * How long a 離れる answer lets a page's next ask to stay go unheeded: the
 * leave repeated, or made again by whoever answered.
 */
export const MAY_LEAVE_MS = 60_000;

/** What an Agent that answered 離れる is told of it. */
export const MAY_LEAVE_WORDS = `${timeLength(MAY_LEAVE_MS)}以内の次の移動 (同じ navigate をもう一度) は止められない。`;

/** Who answered a dialog, and by which road. */
export type DialogAnswerer =
	| { readonly kind: "person" }
	| {
			readonly kind: "agent";
			readonly agentId: string;
			readonly road: AgentRoad;
	  };

/** Electron's `dialogType` as one of DevHub's; an unknown one is an alert (one answer, OK). */
export function pageDialogType(electronType: unknown): PageDialogType {
	return electronType === "confirm" || electronType === "prompt"
		? electronType
		: "alert";
}

/** The site a dialog is from: an address's origin, the address itself when it has none. */
export function dialogSite(url: string): string {
	try {
		const origin = new URL(url).origin;
		return origin === "null" ? url : origin;
	} catch {
		return url;
	}
}

/** The site as the person reads it: its host, else the address as it is. */
export function dialogHost(site: string): string {
	try {
		const host = new URL(site).host;
		return host === "" ? site : host;
	} catch {
		return site;
	}
}

/**
 * Whether the page waits on it: every dialog but `beforeunload`, which
 * Electron answered already (the page stayed, and goes on), and `resend`,
 * which is DevHub's.
 */
export function dialogBlocks(dialog: Pick<PageDialog, "type">): boolean {
	return dialog.type !== "beforeunload" && dialog.type !== "resend";
}

/** A dialog's kind in Japanese: `確認ダイアログ（confirm）`. */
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

/** The answers the person is given: the one that goes on first; an alert has no other. */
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

/**
 * What an Agent's answer says while the dialog waits (`### Modal state`):
 * what the page asks and how to answer it.
 */
export function dialogModalLine(dialog: PageDialog): string {
	const from = `${dialogHost(dialog.site)} の${dialogKindWords(dialog.type)}`;
	// A page the person drives: theirs to answer, and the Agent waits.
	if (dialog.agentId === undefined)
		return `- [ダイアログ] ${from}${dialog.message === "" ? "" : `: ${JSON.stringify(dialog.message)}`} — マスターが操作しているページのもので、答えるのはマスターだけ。${dialogBlocks(dialog) ? "答えるまでページは止まっている。" : ""}ペーンでの答えを待つ`;
	switch (dialog.type) {
		case "alert":
			return `- [ダイアログ] ${from}: ${JSON.stringify(dialog.message)} — 答えるまでページは止まっている。'devhub --tell browser handle-dialog --accept' で閉じる`;
		case "confirm":
			return `- [ダイアログ] ${from}: ${JSON.stringify(dialog.message)} — 答えるまでページは止まっている。OK なら 'devhub --tell browser handle-dialog --accept'、キャンセルなら --dismiss`;
		case "prompt":
			return `- [ダイアログ] ${from}: ${JSON.stringify(dialog.message)} (既定の入力 ${JSON.stringify(dialog.defaultText ?? "")}) — 答えるまでページは止まっている。'devhub --tell browser handle-dialog --accept --prompt-text T' で T を入れて OK (--prompt-text なしなら既定の入力のまま)、キャンセルなら --dismiss`;
		case "beforeunload":
			return `- [ダイアログ] ${from}: ページが離れるのを止めた (入力した内容が失われるかもしれないため)。ページはそのまま。離れてよいなら 'devhub --tell browser handle-dialog --accept' のあと、${timeLength(MAY_LEAVE_MS)}以内に同じ移動をもう一度する (今度は止められない)。とどまるなら --dismiss`;
		case "resend":
			return `- [ダイアログ] ${from}: 答えるのはマスターだけ。ペーンでの答えを待つ`;
	}
}

/** Why a command on a page whose dialog waits is refused: the dialog, and how to answer it. */
export function dialogWaitingRefusal(dialog: PageDialog): string {
	return `このタブのページはダイアログの答えを待って止まっているため、ほかのコマンドは届かない。先に答える (マスターがペーンで答えてもよい):\n${dialogModalLine(dialog)}`;
}

/**
 * What answering did, in words: for the Agent's result and the browser
 * log. A prompt's text is never said, only how long it was (the log's rule:
 * typed text is not kept).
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
			return accept ? "「離れる」で答えた" : "「とどまる」で答えた";
		case "resend":
			return accept ? "「もう一度送る」で答えた" : "「やめる」で答えた";
	}
}

/** Who answered, as the log and the Agent read it: `マスターがペーンで`, `エージェントが CDP で`. */
export function dialogAnswererWords(by: DialogAnswerer): string {
	return by.kind === "person"
		? "マスターがペーンで"
		: `エージェントが${by.road === "cdp" ? " CDP " : by.road === "script" ? "スクリプト" : "コマンド"}で`;
}

/** What a dialog is, in one line for the browser log: its kind and its words. */
export function dialogAuditTarget(dialog: PageDialog): string {
	return `${dialog.type} ${dialogHost(dialog.site)} ${JSON.stringify(cutTo(dialog.message, 200))}`;
}
