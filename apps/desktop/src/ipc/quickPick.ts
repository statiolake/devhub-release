/**
 * A question DevHub puts to the person in its quick pick
 * (`docs/native-picker.md`): one a page asks for, and one of main's own.
 */

import type { PageLook } from "../model/pageKinds.js";
import type { FactWire, ReachWire } from "./facts.js";
import type { SessionRowWire } from "./sessions.js";
import { listOf, oneOf, optional, record, type Take, text } from "./takes.js";

/** One row of a quick pick a page asked for (the Editor's file tree). */
export interface QuickPickRowWire {
	/** What the row is about, when it is a page or a pane: its glyph leads the row. */
	readonly of?: PageLook;
	readonly label: string;
	/**
	 * Why the row cannot be chosen, when it cannot: it is listed, with the
	 * reason under its name, and choosing it does nothing.
	 */
	readonly unavailable?: string;
	/** The second line, dimmer: what the asker said about the row. */
	readonly detail?: string;
	/**
	 * The label in English, when the label is DevHub's own words: shown
	 * under it and matched as it is (`Candidate.english`). A row whose
	 * label is data (a file, an extension's choice) has none.
	 */
	readonly english?: string;
	/**
	 * It refuses, or leaves things as they are. A question of two rows of
	 * which one refuses is a confirmation, and is drawn as a dialog: this
	 * row is its Cancel (`QuickPick`). `pane answer` takes such a row from
	 * anyone but an Agent, where any other row is the person's to pick
	 * (`PANE_GIVES`).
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
	/**
	 * The row is an earlier session of an Agent's CLI: its last exchanges
	 * are previewed beside the list while the person is on it
	 * (`previewAgentSession`), in a question that declares
	 * `sessionPreview`.
	 */
	readonly session?: SessionRowWire;
}

/**
 * A question a page asked DevHub to put to the person in its own quick
 * pick (`docs/native-picker.md`): rows to choose from (the answer is the
 * index chosen) or, with `input`, a line to type (the answer is the text).
 * The Editor's file tree asks its create, rename and delete this way.
 */
export interface QuickPickRequestWire {
	/** Who is asking: drawn as the title. */
	readonly title: string;
	/** The asker's prompt, as the question under the title. */
	readonly question: string;
	/**
	 * Main's alone, of a confirmation: what answering it is about, drawn
	 * under the sentence, what it uses of the machine first.
	 */
	readonly facts?: {
		readonly reach?: ReachWire;
		readonly more: readonly FactWire[];
	};
	readonly rows: readonly QuickPickRowWire[];
	/**
	 * The question previews its rows' earlier sessions beside the list
	 * (`QuickPickRowWire.session`): declared by the asker when it puts the
	 * question up, so the column is there from the first frame, before the
	 * rows that carry a session have arrived.
	 * Absent, the list is alone, and a row's `session` is not previewed.
	 */
	readonly sessionPreview?: boolean;
	/**
	 * Main's alone: once something is typed, the list has this Workspace's
	 * files too, beneath the rows (the Editor's own file list,
	 * `main/editorHost/search.ts`). One taken answers with its path in the Workspace's folder,
	 * as a typed line does.
	 */
	readonly files?: { readonly workspaceId: string };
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
 * conversation, a question over a page): its word, its label, and whether it
 * refuses. Its role follows (`answerRole`, `shell/components/shell/Answers.tsx`).
 */
export type QuestionAnswerWire = {
	readonly word: string;
} & Pick<QuickPickRowWire, "label" | "refuses">;

/** The answers of such a question, as it is sent. */
export function answersOf(
	rows: readonly QuestionAnswerWire[],
): readonly QuestionAnswerWire[] {
	return rows.map(({ word, label, refuses }) => ({
		word,
		label,
		...(refuses === undefined ? {} : { refuses }),
	}));
}

/** What a question asks: its words, or, of one that asks nothing in words, only who it is. */
export function quickPickAsks({
	title,
	question,
}: Pick<QuickPickRequestWire, "title" | "question">): string {
	return question.trim() === "" ? title : question;
}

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
