/**
 * A pane, its kind, its program's end and where it goes, in words, for `pane`
 * and `term`.
 */

import type { PtyId, TabId } from "../../model/ids.js";
import type { ProgramEnded } from "../../model/endedWords.js";
import { tabPlace } from "../../model/tabNames.js";
import { cutTo } from "../../model/cutText.js";
import { DIRECTION_WORDS } from "../../model/layoutPlaces.js";
import type { MoveTo } from "../../model/layoutTree.js";
import { isPageOf, PAGE_KIND, type PageKind } from "../../model/page.js";
import { Refusal } from "../../model/refusal.js";
import type { Pane, PaneProgram } from "./ports.js";

/** `PAGE_KIND`'s `word`, in English. */
export const KIND_ENGLISH: Readonly<Record<PageKind, string>> = {
	terminal: "Terminal",
	agent: "Agent",
	editor: "Editor",
	browser: "Browser",
	extension: "Page",
	group: "Group",
	board: "Board",
	leader: "Orchestrator",
};

/** Before 動かす. `placeOf`: the tab's, from 0. */
export function moveText(
	to: MoveTo,
	placeOf: (tabId: TabId) => number,
): string {
	switch (to.kind) {
		case "new-tab":
			return "自分のタブに";
		case "edge":
			return `${DIRECTION_WORDS[to.side]}端に`;
		case "beside":
			return ` ${to.paneId} の${DIRECTION_WORDS[to.side]}に`;
		case "tab":
			return `${tabPlace(placeOf(to.tabId))} に`;
		case "tab-edge":
			return `${tabPlace(placeOf(to.tabId))} の${DIRECTION_WORDS[to.side]}端に`;
	}
}

/** As `pane list` shows it. */
export const ENDED = "終了";

export function endText({ code, signal }: ProgramEnded): string {
	if (signal !== null) return `${signal} で${ENDED}`;
	return code === null ? ENDED : `${ENDED} ${String(code)}`;
}

/** For a program that reads the answer; null: it has not ended. */
export const endData = (ended: ProgramEnded | undefined) => ({
	exitStatus: ended?.code ?? null,
	exitSignal: ended?.signal ?? null,
});

export const pageWord = ({ page }: Pick<Pane, "page">): string =>
	PAGE_KIND[page.content.kind].word;

/** The word for its kind on a command line; its own name for one no command asks for. */
export const kindTyped = ({ page }: Pick<Pane, "page">): string =>
	PAGE_KIND[page.content.kind].typed ?? page.content.kind;

/** What is typed for the page after its kind's word (`editor:3`). */
export function pageTyped({
	page: { id, content },
	number,
}: Pick<Pane, "page" | "number">): string {
	if (number !== undefined) return String(number);
	switch (content.kind) {
		case "agent":
			return content.agentId;
		case "extension":
			return content.extension;
		default:
			return id;
	}
}

const noTerminal = (pane: Pane) =>
	new Refusal(
		`${pane.id} は ${pageWord(pane)} で、ターミナルのプログラムではありません。term はターミナルのペーンに使ってください。`,
	);

/** Throws for a pane whose page is no program in a terminal. */
export function paneProgram(pane: Pane): PaneProgram {
	if (pane.program === undefined) throw noTerminal(pane);
	return pane.program;
}

/** Throws for a pane that shows no terminal. */
export function terminalIn(pane: Pane): PtyId {
	const { page } = pane;
	if (!isPageOf(page, "terminal")) throw noTerminal(pane);
	return page.content.ptyId;
}

/** As `pane list` says it. */
export function paneLine(pane: Pane): string {
	const program = pane.program;
	if (program === undefined)
		return `${kindTyped(pane)}: ${pane.label}${pane.drawnAt === undefined ? "" : ` (${pane.drawnAt} に表示)`}`;
	return program.ended !== undefined
		? `(${ENDED}: ${endText(program.ended)})`
		: (program.argv ?? program.command);
}

export function visible(text: string): string {
	return JSON.stringify(cutTo(text, 80));
}

/** As the person reads it in a question, never its id. */
export function paneName(pane: Pane): string {
	return `「${paneLabel(pane)}」`;
}

/** What its tab calls it, else its kind. */
export function paneLabel(pane: Pane): string {
	return pane.label === "" ? pageWord(pane) : pane.label;
}
