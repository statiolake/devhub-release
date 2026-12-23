/**
 * What `pane` and `term` ask the person, and `pane asks` and `pane answer`:
 * every question DevHub puts, whoever asked it (`questions/questions.ts`).
 */

import { PANE_GIVES, type PaneRequest } from "../../model/paneCommands.js";
import type { PageLook } from "../../model/pageKinds.js";
import { Refusal } from "../../model/refusal.js";
import {
	type GivenAnswer,
	ASK_TIMEOUT_MS,
	type PersonQuestion,
	type QuestionRow,
	type Questions,
	type StandingQuestion,
	whyUnanswered,
} from "../questions/questions.js";
import {
	type PaneAnswer,
	type PaneCaller,
	refuseUnproven,
} from "./paneCall.js";

/**
 * One row of a question: DevHub's own words in both languages, or, where the
 * label is what something is called (a pane), its page's kind.
 */
export type AskRow<W extends string = string> = QuestionRow<W> &
	({ readonly english: string } | { readonly of: PageLook });

/** One question to the person (`PaneQuestions.ask`). */
type AskOf<W extends string> = Pick<
	PersonQuestion<W>,
	| "who"
	| "workspaceId"
	| "about"
	| "what"
	| "title"
	| "question"
	| "later"
	| "sessionPreview"
	| "files"
> & { readonly rows: readonly AskRow<W>[] };

/**
 * The person's own "no" to a question of the service's, on its way out of
 * the request it was asked in: `PaneService.run` is the one place it ends,
 * as the answer's `declined`.
 */
export class Declined extends Refusal {
	override readonly name = "Declined";
}

export class PaneQuestions {
	readonly #questions: Pick<Questions, "act" | "put" | "standing" | "answer">;

	constructor(
		questions: Pick<Questions, "act" | "put" | "standing" | "answer">,
	) {
		this.#questions = questions;
	}

	/** `caller` with the act its questions are of: the person's, or none. */
	of(caller: PaneCaller): PaneCaller {
		if (caller.actor.kind !== "person") return caller;
		const act = this.#questions.act();
		return { ...caller, act };
	}

	/**
	 * Put one question to the person, answered in the window or by `pane
	 * answer` (`answer`: who may), and gone with the command that asked.
	 */
	ask<W extends string>(
		caller: PaneCaller,
		ask: AskOf<W>,
	): Promise<GivenAnswer<W>> {
		return this.#questions.put<W>({
			...ask,
			cliRefusal: undefined,
			act: caller.act,
			timeoutMs: ASK_TIMEOUT_MS,
			...(caller.gone === undefined ? {} : { gone: caller.gone }),
		}).answer;
	}

	/**
	 * The word the person picked, for a question with nothing to refuse.
	 * Closed without a pick, it is `Declined`, which is theirs; one that
	 * nobody answered throws, saying why. To the person's own hand in the
	 * window that is no failure where they see why: the same question stands
	 * in front of them, or what it asked about is gone.
	 */
	async pick<W extends string>(caller: PaneCaller, ask: AskOf<W>): Promise<W> {
		return (await this.picked(caller, ask)).word;
	}

	/** `pick`, with what a row that is not one of the question's says (`files`). */
	async picked<W extends string>(
		caller: PaneCaller,
		ask: AskOf<W>,
	): Promise<{ readonly word: W; readonly text?: string }> {
		const answer = await this.ask(caller, ask);
		switch (answer.kind) {
			case "answered":
				return answer;
			case "dismissed":
				throw new Declined(
					`何もしていません。マスターは何も選びませんでした (${ask.what})。`,
				);
			case "unanswered": {
				const said = `${whyUnanswered(answer)}ので、何もしていません (${ask.what})。`;
				throw caller.own === true && answer.why !== "timed-out"
					? new Declined(said)
					: new Refusal(said);
			}
		}
	}

	/** `pane asks`. */
	asks(): PaneAnswer {
		return asksAnswer(this.#questions.standing());
	}

	answer(
		request: Extract<PaneRequest, { kind: "answer" }>,
		caller: PaneCaller,
	): PaneAnswer {
		if (caller.actor.kind === "agent")
			throw new Refusal(
				"質問に答えるのはマスターだけです (自分のターミナルか、ウインドウで)。",
			);
		const asked = this.#questions
			.standing()
			.find((one) => one.id === request.ask);
		if (asked === undefined)
			throw new Refusal(
				`待っている質問 ${request.ask} はありません (pane asks で一覧できます)。`,
			);
		if (asked.cliRefusal !== undefined) throw new Refusal(asked.cliRefusal);
		const row = asked.rows.find((one) => one.word === request.answer);
		if (row === undefined)
			throw new Refusal(
				`${request.answer} は ${request.ask} の答えではありません。答えは ${asked.rows.map((one) => one.word).join(", ")} です。`,
			);
		if (row.refuses !== true) refuseUnproven(PANE_GIVES.answer, caller);
		this.#questions.answer(asked.id, { word: request.answer });
		return {
			message: `${request.ask} の答えを ${request.answer} にしました。`,
			data: { ask: request.ask, answer: request.answer },
			output: false,
		};
	}
}

/** `pane asks`: every question that stands, whoever asked and wherever it is drawn. */
function asksAnswer(asked: readonly StandingQuestion[]): PaneAnswer {
	const asks = asked.map((one) => ({
		id: one.id,
		who: one.who,
		...(one.workspaceId === undefined ? {} : { workspaceId: one.workspaceId }),
		pane: one.about ?? "",
		what: one.what,
		words: one.rows.map((row) => row.word),
		since: one.since,
		...(one.cliRefusal === undefined ? {} : { cliRefusal: one.cliRefusal }),
	}));
	return {
		message:
			asks.length === 0
				? "待っている質問はありません。"
				: asks
						.map(
							(ask) =>
								`${ask.id}  ${ask.who}${ask.pane === "" ? "" : ` → ${ask.pane}`}: ${ask.what}  (${ask.cliRefusal ?? `pane answer ${ask.id} ${ask.words.join("|")}`})`,
						)
						.join("\n"),
		data: { asks },
		output: true,
	};
}
