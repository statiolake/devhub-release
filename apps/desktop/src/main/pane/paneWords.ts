/**
 * A pane, its kind, its program's end and where it goes, in words: what the
 * answers and the questions of `pane` and `term` call them.
 */

import type { LayoutDirection } from "../../model/layoutPlaces.js";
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
	if (typeof to === "string") return `${directionWord(to)}端に`;
	if ("beside" in to) return ` ${to.beside} の${directionWord(to.side)}に`;
	return to.side === undefined
		? `タブ ${String(to.tab)} に`
		: `タブ ${String(to.tab)} の${directionWord(to.side)}端に`;
}

export function endText(program: PaneProgram): string {
	if (program.exitSignal !== undefined) return `${program.exitSignal} で終了`;
	if (program.exitStatus !== undefined)
		return `終了 ${String(program.exitStatus)}`;
	return "終了";
}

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
		return `${pane.of}: ${pane.label}${pane.rendering.kind === "dimmed" ? ` (${pane.rendering.at} に表示)` : ""}`;
	return program.dead
		? `(終了: ${endText(program)})`
		: (program.argv ?? program.command);
}

export function visible(text: string): string {
	const shown = JSON.stringify(text);
	return shown.length > 80 ? `${shown.slice(0, 77)}…"` : shown;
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

/** Where a new pane goes, said as the picker's title says it. */
export function directionWord(direction: LayoutDirection): string {
	switch (direction) {
		case "left":
			return "左";
		case "right":
			return "右";
		case "up":
			return "上";
		case "down":
			return "下";
	}
}
