/**
 * A pane, its kind, its program's end and where it goes, in words: what the
 * answers and the questions of `pane` and `term` call them.
 */

import type { ProgramEnded } from "../../model/endedWords.js";
import { tabPlace } from "../../model/tabNames.js";
import { cutTo } from "../../model/cutText.js";
import { DIRECTION_WORDS } from "../../model/layoutPlaces.js";
import type { MoveTo } from "../../model/layoutTree.js";
import { type PageKind, pageKindWords } from "../../model/pageKinds.js";
import { Refusal } from "../../model/refusal.js";
import type { Pane, PaneProgram } from "./ports.js";

/** Each kind, as a row's English name says it (`pageKindWords` in Japanese). */
export const KIND_ENGLISH: Readonly<Record<PageKind, string>> = {
	terminal: "Terminal",
	agent: "Agent",
	editor: "Editor",
	browser: "Browser",
	page: "Page",
	group: "Group",
	board: "Board",
};

/** Where a pane is moved to, before 動かす. */
export function moveText(to: MoveTo): string {
	if (to === "new-tab") return "自分のタブに";
	if (typeof to === "string") return `${DIRECTION_WORDS[to]}端に`;
	if ("beside" in to) return ` ${to.beside} の${DIRECTION_WORDS[to.side]}に`;
	return to.side === undefined
		? `${tabPlace(to.tab)} に`
		: `${tabPlace(to.tab)} の${DIRECTION_WORDS[to.side]}端に`;
}

/** What `pane list` shows of a pane whose program ended. */
export const ENDED = "終了";

export function endText({ code, signal }: ProgramEnded): string {
	if (signal !== null) return `${signal} で${ENDED}`;
	return code === null ? ENDED : `${ENDED} ${String(code)}`;
}

/** The same for a program that reads the answer: null, one that has not ended. */
export const endData = (ended: ProgramEnded | undefined) => ({
	exitStatus: ended?.code ?? null,
	exitSignal: ended?.signal ?? null,
});

/** What runs in a pane whose page is a program in a terminal; throws for another. */
export function paneProgram(pane: Pane): PaneProgram {
	if (pane.program === undefined)
		throw new Refusal(
			`${pane.id} は ${pageKindWords(pane.of)} (${pane.of}) で、ターミナルのプログラムではありません。term はターミナルのペーンに使ってください。`,
		);
	return pane.program;
}

/** What `pane list` says a pane shows: its program, or its kind and label. */
export function paneLine(pane: Pane): string {
	const program = pane.program;
	if (program === undefined)
		return `${pane.of}: ${pane.label}${pane.drawnAt === undefined ? "" : ` (${pane.drawnAt} に表示)`}`;
	return program.ended !== undefined
		? `(${ENDED}: ${endText(program.ended)})`
		: (program.argv ?? program.command);
}

export function visible(text: string): string {
	return JSON.stringify(cutTo(text, 80));
}

/**
 * A pane as the person reads it in a question: what its tab calls it
 * (`model/pageLabel.ts`, the facts main publishes), never its id.
 */
export function paneName(pane: Pane): string {
	return `「${paneLabel(pane)}」`;
}

/** What a pane's tab calls it, bare: its label, else its kind. */
export function paneLabel(pane: Pane): string {
	return pane.label === "" ? pageKindWords(pane.of) : pane.label;
}
