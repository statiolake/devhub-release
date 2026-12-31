/**
 * A question DevHub puts to the person in its quick pick
 * (`docs/native-picker.md`): one a page asks for, and one of main's own.
 */

import type { WorkspaceId } from "../model/ids.js";
import type { PickRow } from "../model/pickRow.js";
import type { PageGlyph } from "../model/page.js";
import type { QuestionFact, UsedOfMachine } from "../model/facts.js";
import type { SessionRowWire } from "./sessions.js";
import {
	kinds,
	listOf,
	oneOf,
	optional,
	record,
	type Take,
	type Taken,
	text,
	whole,
} from "./takes.js";

export interface QuickPickRowWire extends PickRow {
	/** When it is about a page or a pane: its glyph leads the row. */
	readonly glyph?: PageGlyph;
	/** `Candidate.english`. */
	readonly english?: string;
	/**
	 * It refuses, or leaves things as they are: the Cancel of a confirmation,
	 * which is drawn as a dialog (`QuickPick`; `docs/native-picker.md`). `pane
	 * answer` takes such a row from anyone but an Agent, where any other row is
	 * the person's to pick (`PANE_GIVES`).
	 */
	readonly refuses?: true;
	/**
	 * What the row does is not undone (it closes what would lose work): in
	 * a confirmation Return never takes it.
	 */
	readonly destroys?: true;
	/**
	 * A second way on, beside the row that refuses: in a confirmation Return
	 * does not take it, but refuses.
	 */
	readonly alternative?: true;
	/** Previewed beside the list while the person is on it (`previewAgentSession`). */
	readonly session?: SessionRowWire;
}

export interface QuickPickRequestWire {
	/** Who is asking: the heading of a question that asks nothing in words (`quickPickAsks`). */
	readonly title: string;
	/** Its first line is the heading, the rest the sentence under it. */
	readonly question: string;
	/**
	 * Main's alone, of a confirmation: what answering it is about, drawn
	 * under the sentence, what it uses of the machine first.
	 */
	readonly facts?: {
		readonly reach?: UsedOfMachine;
		readonly more: readonly QuestionFact[];
	};
	readonly rows: readonly QuickPickRowWire[];
	/**
	 * Declared by the asker when it puts the question up (`PickerPreview.tsx` says
	 * why). Absent, a row's `session` is not previewed.
	 */
	readonly sessionPreview?: boolean;
	/**
	 * Main's alone: once something is typed, the list has this Workspace's
	 * files too, beneath the rows (the Editor's own file list,
	 * `main/editorHost/search.ts`). One taken answers with its path in the Workspace's folder,
	 * as a typed line does.
	 */
	readonly files?: { readonly workspaceId: WorkspaceId };
	/**
	 * A line to type, starting with `default`. `problem`: what was wrong with
	 * what was typed the last time it was asked, said on the field.
	 */
	readonly input?: { readonly default: string; readonly problem?: string };
	/**
	 * The person's own act in the page asks it, now (a key of the file tree, a
	 * row's menu): it has the keyboard at once. Not said, it comes up by
	 * itself, and takes nothing the person is doing (`model/quiet.ts`).
	 */
	readonly own?: true;
}

/**
 * An answer of a question drawn outside the quick pick (a card in a
 * conversation, a question over a page). Its role follows (`answerRole`,
 * `shell/components/shell/Answers.tsx`).
 */
export type QuestionAnswerWire = {
	readonly word: string;
} & Pick<QuickPickRowWire, "label" | "refuses">;

export function answersOf(
	rows: readonly QuestionAnswerWire[],
): readonly QuestionAnswerWire[] {
	return rows.map(({ word, label, refuses }) => ({
		word,
		label,
		...(refuses === undefined ? {} : { refuses }),
	}));
}

export function quickPickAsks({
	title,
	question,
}: Pick<QuickPickRequestWire, "title" | "question">): string {
	return question.trim() === "" ? title : question;
}

/** What the person did with a question the quick pick draws. */
export const pickAnswer = kinds("kind", {
	row: { index: whole },
	typed: { text },
	/** Told of neither. */
	cancelled: {},
});
export type PickAnswer = Taken<typeof pickAnswer>;

export const rowPicked = (index: number): PickAnswer => ({
	kind: "row",
	index,
});
export const lineTyped = (line: string): PickAnswer => ({
	kind: "typed",
	text: line,
});
export const CANCELLED: PickAnswer = { kind: "cancelled" };

/** Undefined for no row. */
export const rowOf = (answer: PickAnswer): number | undefined =>
	answer.kind === "row" ? answer.index : undefined;

/**
 * A page's question, as the quick pick takes it: what is main's alone of one
 * (`facts`, a row's `session`, …) is no page's to say, and is left out.
 */
export const quickPickRequest: Take<QuickPickRequestWire> = record({
	title: text,
	question: text,
	rows: listOf(
		record({
			label: text,
			detail: optional(text),
			english: optional(text),
			refuses: optional(oneOf(true)),
			destroys: optional(oneOf(true)),
			unavailable: optional(text),
		}),
	),
	input: optional(record({ default: text, problem: optional(text) })),
	own: optional(oneOf(true)),
});
