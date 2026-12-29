/**
 * Every question DevHub puts to the person: one register, whoever asks and
 * wherever the question is drawn.
 *
 * A question is words. Each row carries the word it answers with, and what
 * became of the question is one of three things (`GivenAnswer`): the person
 * picked a row, the person closed it without picking one, or nobody
 * answered it (it ran out of time, its asker is gone, it was taken down).
 * The last is never told as the
 * person's no: they said nothing.
 *
 * A question stands here from when it is asked, and `pane asks` lists every
 * one that stands. The window's quick pick draws them one at a time, in the
 * order asked (`Modals.shown`), unless a surface of the question's own does
 * (`PersonQuestion.card`, `PersonQuestion.pane`, `PersonQuestion.trust`), which reads the ones it
 * draws here (`standing`, `onChanged`). How long one waits is counted from when it was asked, drawn
 * or not.
 */

import { ON_A_QUESTION } from "../../model/paneCommands.js";
import type { TrustRequest } from "../trust/folderTrust.js";
import type { PageId } from "../../model/pageId.js";
import { DENY } from "../../model/requestChoices.js";
import { limitLength } from "../../model/amounts.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { QuestionInput } from "../../model/questionInput.js";
import { Listeners } from "../../model/listeners.js";
import { SYSTEM_CLOCK, type Clock } from "../../model/clock.js";
import type { BrowserPromptSubject } from "../../ipc/pageHost.js";
import type {
	QuickPickRequestWire,
	QuickPickRowWire,
} from "../../ipc/quickPick.js";
import type { CheckedTrust } from "../../model/trust.js";
import type { PersonsAct } from "./personsAct.js";
import type { CredentialAnswer } from "../../ipc/secretQuestions.js";

/** One row: the word that answers with it, and what the person reads. */
export interface QuestionRow<W extends string = string>
	extends QuickPickRowWire {
	readonly word: W;
	/** What a terminal's line picks it by, where the word is a number (`secrets approve --user`). */
	readonly name?: string;
}

/** The row that refuses who asked. */
export const DENY_ROW = {
	word: "deny",
	label: DENY.label,
	refuses: true,
} as const satisfies QuestionRow;

/** The row that leaves things as they are, of a question that is no refusal of anybody (`DENY` is). */
export const CANCEL_ROW = {
	word: "cancel",
	label: "キャンセル",
	english: "Cancel",
	refuses: true,
} as const satisfies QuestionRow;

/**
 * A question about a secret (`secrets/credentials.ts`): drawn as a card in
 * the asking Agent's conversation, or as a standing notice where there is
 * none, never in the quick pick. It waits until it is answered.
 */
export interface SecretQuestionCard {
	/** The asking Agent; undefined: DevHub's own ssh, or a terminal that is no Agent's. */
	readonly agentId: AgentId | undefined;
	/** Where it is for: the page's origin, the program's directory, the host. */
	readonly place: string;
	/** What the person types with one of the rows. */
	readonly input?: QuestionInput;
	/** Touch ID confirms the answer, so `secrets approve` gives it too. */
	readonly touchId: boolean;
}

/**
 * Who asks when it is the person themself. A value of its own, not a name:
 * whatever an Agent, an extension or a page is called, it is not the person.
 */
export const THE_PERSON: unique symbol = Symbol("the person");

/** The parts of DevHub a question is asked for, as `pane asks` says them. */
export const ASKED_FOR = {
	browser: "ブラウザ",
	command: "コマンド",
	ssh: "SSH",
} as const;

/** How `pane asks` names them. */
const YOU = "you";

export interface PersonQuestion<W extends string = string>
	extends Pick<
		QuickPickRequestWire,
		"title" | "question" | "facts" | "sessionPreview" | "files" | "input"
	> {
	/** Who asks: `THE_PERSON`, or an Agent, an extension or a page by name. */
	readonly who: string | typeof THE_PERSON;
	/**
	 * The person's act it is asked of, whoever asks, taken as the act began
	 * (`Questions.act`); undefined: nobody's, and it comes up by itself. Said
	 * by every question the quick pick draws, so that none forgets it.
	 */
	readonly act: PersonsAct | undefined;
	readonly workspaceId?: WorkspaceId;
	/**
	 * What it is about: panes, or the part of DevHub it is asked for. The
	 * person's own asked again about the same, while the first stands, is
	 * that one (`put`); one about panes goes with the last of them
	 * (`panesLeft`).
	 */
	readonly about?: readonly PageId[] | string;
	/** What would be done, in a few words, for `pane asks`. */
	readonly what: string;
	/** Each word once. */
	readonly rows: readonly QuestionRow<W>[];
	/** Rows that arrive while it stands, after `rows`. */
	readonly later?: Promise<readonly QuestionRow<W>[]>;
	/** Set for one drawn as a card or a notice instead of in the quick pick. */
	readonly card?: SecretQuestionCard;
	/**
	 * Set for one drawn in its Workspace's browser pane instead: what a page
	 * asks, over the page, or an Agent's `browser ask` ("ask"), as the
	 * pane's notice and the toolbar's 返す (`browser/control.ts`).
	 */
	readonly pane?: BrowserPromptSubject | { readonly kind: "ask" };
	/**
	 * Set for one drawn on the trust sheet instead (`shell/trustSheet.ts`):
	 * what `asker` needs trusted before it goes on. It waits for as long as the
	 * question stands.
	 */
	readonly trust?: Omit<TrustRequest, "gone">;
	/**
	 * Why `pane answer` does not answer it: what that command says, and
	 * `pane asks` in place of the words. Undefined: its words answer it.
	 */
	readonly cliRefusal: string | undefined;
	/** How long it waits for the person; not said, until it is answered. */
	readonly timeoutMs?: number;
	/** Its asker is gone: the question goes with it. */
	readonly gone?: AbortSignal;
}

/** How long what an Agent's command asks waits: the command waits with it. */
export const ASK_TIMEOUT_MS = 90_000;

/** The word of a typed line (`PersonQuestion.input`). */
export const TYPED = "typed";

export type GivenAnswer<W extends string = string> =
	/** `text`: what was typed, where the row takes a line; `remember`: it is to be kept (`QuestionCard.input`). */
	| (Pick<CredentialAnswer, "text" | "remember"> & {
			readonly kind: "answered";
			readonly word: W;
			/**
			 * What the trust sheet was answered with (`PersonQuestion.trust`): the keys
			 * of the rows on it, and those checked.
			 */
			readonly trust?: {
				readonly shown: readonly string[];
				readonly checked: readonly CheckedTrust[];
			};
	  })
	/** The person closed it and picked nothing: their no. */
	| { readonly kind: "dismissed" }
	| Unanswered;

/** Nobody answered: the person neither picked nor refused anything. */
export type Unanswered =
	| {
			readonly kind: "unanswered";
			readonly why: "timed-out";
			readonly afterMs: number;
	  }
	| {
			readonly kind: "unanswered";
			/** `standing`: the same was asked already, and still is (`put`). */
			readonly why: "gone" | "withdrawn" | "standing";
	  };

/** A question that stands, as a list of them reads it. */
export interface StandingQuestion extends Omit<PersonQuestion, "who" | "act"> {
	readonly id: string;
	/** Who asks, as `pane asks` says it: `you`, or a name. */
	readonly who: string;
	/** When it was asked, in ms since the epoch. */
	readonly since: number;
}

/** What the window draws questions with (`Modals`). */
export interface QuestionWindow {
	/** The person's act now (`PersonsAct`). */
	act(): PersonsAct;
	/**
	 * `act`: what it is asked of. While that is the person's still, the window
	 * comes forward with it, and the keyboard is its at once.
	 */
	ask(
		request: QuickPickRequestWire,
		act: PersonsAct | undefined,
	): {
		readonly id: string;
		/** The row's index, the text typed, -1 for neither; undefined: taken down. */
		readonly answer: Promise<number | string | undefined>;
	};
	withdraw(id: string): void;
	/** The same is asked again while it stands: it is put before the person. */
	again(id: string, act: PersonsAct | undefined): void;
	updateModal(
		id: string,
		request: { readonly kind: "quick-pick" } & QuickPickRequestWire,
	): void;
}

/** What `pane answer` says of a question of `about`, and `how` the person answers it in the window. */
export const answeredInWindow = (about: string, how: string): string =>
	`${about}には pane answer では答えられません。答えるのはマスターで、${ON_A_QUESTION}${how}答えます。`;

/** What `pane answer` says of a question only the window answers. */
export const WINDOW_ONLY =
	"この質問に答えられるのは DevHub のウインドウだけなので、何も答えていません。マスターに、ウインドウに出ている質問で選んでもらってください。";

/** The person's own act, asked in the window: what `ask` fills in. */
export type OwnQuestion<W extends string = string> = Omit<
	PersonQuestion<W>,
	"who" | "what" | "cliRefusal"
> &
	Partial<Pick<PersonQuestion<W>, "who" | "what">>;

/** A question put before the person: its id, and their answer once given. */
export interface PutQuestion<W extends string> {
	readonly id: string;
	readonly answer: Promise<GivenAnswer<W>>;
}

export class Questions {
	readonly #standing = new Map<
		string,
		{
			question: StandingQuestion;
			settle(answer: GivenAnswer): void;
			/** Put before the person again; none for one a surface of its own draws. */
			again?(act: PersonsAct | undefined): void;
		}
	>();
	readonly #listeners = new Listeners<() => void>();
	readonly #clock: Clock;
	#next = 1;

	constructor(
		private readonly ports: {
			/** The window that draws them. */
			window(): QuestionWindow;
			readonly clock?: Clock;
		},
	) {
		this.#clock = ports.clock ?? SYSTEM_CLOCK;
	}

	/**
	 * The person's act now, for what is asked of it later: taken before
	 * anything is waited for.
	 */
	act(): PersonsAct {
		return this.ports.window().act();
	}

	/**
	 * Put a question to the person; `answer` settles once, however it ends.
	 * One whose words name it is made from its id.
	 *
	 * One question per thing: what the person asks while the same stands
	 * (`about`) is the one that stands, put before them again, and this
	 * asker's answer is that nobody answered it.
	 */
	put<W extends string>(
		of: PersonQuestion<W> | ((id: string) => PersonQuestion<W>),
	): PutQuestion<W> {
		const id = `q${String(this.#next++)}`;
		const asked = typeof of === "function" ? of(id) : of;
		const words = asked.rows.map((row) => row.word);
		if (new Set(words).size !== words.length)
			throw new Error(
				`the question ${asked.title} has one word on two rows: ${words.join(", ")}`,
			);
		const stands = this.#same(asked);
		if (stands !== undefined) {
			stands.again?.(asked.act);
			return {
				id: stands.question.id,
				answer: Promise.resolve({ kind: "unanswered", why: "standing" }),
			};
		}
		const { gone, later, timeoutMs } = asked;
		let takeDown = (): void => undefined;
		let resolve!: (answer: GivenAnswer<W>) => void;
		const answer = new Promise<GivenAnswer<W>>((settled) => {
			resolve = settled;
		});
		const settle = (one: GivenAnswer): void => {
			if (!this.#standing.delete(id)) return;
			gone?.removeEventListener("abort", leave);
			takeDown();
			// Only this question's rows are answered with (`answer`, `picked`).
			resolve(one as GivenAnswer<W>);
			this.#changed();
		};
		const leave = (): void => {
			settle({ kind: "unanswered", why: "gone" });
		};
		this.#standing.set(id, {
			question: {
				...asked,
				id,
				who: asked.who === THE_PERSON ? YOU : asked.who,
				since: this.#clock.now(),
			},
			settle,
		});
		if (gone?.aborted === true) {
			leave();
			return { id, answer };
		}
		gone?.addEventListener("abort", leave);
		if (timeoutMs !== undefined)
			this.#clock.after(timeoutMs, () => {
				settle({ kind: "unanswered", why: "timed-out", afterMs: timeoutMs });
			});
		this.#changed();
		if (
			asked.card !== undefined ||
			asked.pane !== undefined ||
			asked.trust !== undefined
		)
			return { id, answer };
		const window = this.ports.window();
		const drawn = window.ask(asRequest(asked), asked.act);
		takeDown = () => {
			window.withdraw(drawn.id);
		};
		const put = this.#standing.get(id);
		if (put !== undefined)
			put.again = (act) => {
				window.again(drawn.id, act);
			};
		void drawn.answer.then((response) => {
			settle(picked(this.#standing.get(id)?.question, response));
		});
		void later?.then((rows) => {
			const standing = this.#standing.get(id);
			if (standing === undefined || rows.length === 0) return;
			const { question } = standing;
			standing.question = { ...question, rows: [...question.rows, ...rows] };
			window.updateModal(drawn.id, {
				kind: "quick-pick",
				...asRequest(standing.question),
			});
		});
		return { id, answer };
	}

	/** The person's question that stands about what `asked`, of theirs, is about. */
	#same(asked: PersonQuestion) {
		if (asked.who !== THE_PERSON || asked.about === undefined) return undefined;
		return [...this.#standing.values()].find(
			({ question, again }) =>
				again !== undefined &&
				question.who === YOU &&
				question.workspaceId === asked.workspaceId &&
				aboutText(question.about) === aboutText(asked.about) &&
				question.what === asked.what,
		);
	}

	/**
	 * Ask about something the person is doing in the window; only it answers.
	 * Put the row that changes nothing first, so Return as it opens is no
	 * harm.
	 */
	ask<W extends string>(asked: OwnQuestion<W>): Promise<GivenAnswer<W>> {
		return this.put<W>({
			who: THE_PERSON,
			what: asked.title,
			cliRefusal: WINDOW_ONLY,
			...asked,
		}).answer;
	}

	/** `ask`, for the word alone: undefined when no row was picked. */
	async pick<W extends string>(asked: OwnQuestion<W>): Promise<W | undefined> {
		return wordOf(await this.ask(asked));
	}

	/** Every question that stands, in the order asked. */
	standing(): readonly StandingQuestion[] {
		return [...this.#standing.values()].map((one) => one.question);
	}

	/** Hear every change of `standing`. Returns how to stop. */
	onChanged(listener: () => void): () => void {
		return this.#listeners.add(listener);
	}

	#changed(): void {
		this.#listeners.tell();
	}

	/**
	 * The person's answer from outside the quick pick (a card, a notice, a
	 * terminal): one of the question's words, with what they typed with it.
	 * False when the question does not stand any more or the word is none of
	 * its rows': nothing is settled then.
	 */
	answer(
		id: string,
		{
			word,
			text,
			remember,
			trust,
		}: Omit<Extract<GivenAnswer, { kind: "answered" }>, "kind">,
	): boolean {
		const standing = this.#standing.get(id);
		if (standing?.question.rows.some((row) => row.word === word) !== true)
			return false;
		standing.settle({
			kind: "answered",
			word,
			...(text === undefined ? {} : { text }),
			...(remember === undefined ? {} : { remember }),
			...(trust === undefined ? {} : { trust }),
		});
		return true;
	}

	/**
	 * Take a question down unanswered: what it asked is settled by another
	 * road or is no more ("withdrawn"), or its asker went ("gone"). One that
	 * does not stand is none's to take.
	 */
	withdraw(id: string, why: "gone" | "withdrawn"): void {
		this.#standing.get(id)?.settle({ kind: "unanswered", why });
	}

	/**
	 * `workspaceId`'s panes are `now`; they were `before`. A question about
	 * panes of which none is left has no subject any more.
	 */
	panesLeft(
		workspaceId: WorkspaceId,
		before: readonly PageId[],
		now: readonly PageId[],
	): void {
		for (const { id, about, workspaceId: where } of this.standing()) {
			if (where !== workspaceId || about === undefined) continue;
			if (
				typeof about !== "string" &&
				about.some((pane) => before.includes(pane)) &&
				!about.some((pane) => now.includes(pane))
			)
				this.withdraw(id, "withdrawn");
		}
	}

	/** Questions asked in a Workspace that is not there any more go with it. */
	workspacesAre(there: (workspaceId: WorkspaceId) => boolean): void {
		for (const { id, workspaceId } of this.standing())
			if (workspaceId !== undefined && !there(workspaceId))
				this.withdraw(id, "withdrawn");
	}
}

/** What a question is about, as `pane asks` writes it. */
export const aboutText = (about: PersonQuestion["about"]): string =>
	typeof about === "string" ? about : (about ?? []).join(" ");

/** The question as the quick pick draws it: no words, which are not the person's. */
function asRequest(
	question: Omit<PersonQuestion, "who" | "act">,
): QuickPickRequestWire {
	return {
		title: question.title,
		question: question.question,
		...(question.facts === undefined ? {} : { facts: question.facts }),
		rows: question.rows.map(({ word: _word, name: _name, ...row }) => row),
		...(question.sessionPreview === true ? { sessionPreview: true } : {}),
		...(question.files === undefined ? {} : { files: question.files }),
		...(question.input === undefined ? {} : { input: question.input }),
	};
}

/** What the quick pick answered, as the question's own words. */
function picked(
	question: Pick<PersonQuestion, "rows"> | undefined,
	response: number | string | undefined,
): GivenAnswer {
	if (response === undefined) return { kind: "unanswered", why: "withdrawn" };
	if (typeof response === "string")
		return { kind: "answered", word: TYPED, text: response };
	const row = question?.rows[response];
	return row === undefined
		? { kind: "dismissed" }
		: { kind: "answered", word: row.word };
}

/** The word picked; undefined when none was, whatever the reason. */
export function wordOf<W extends string>(
	answer: GivenAnswer<W>,
): W | undefined {
	return answer.kind === "answered" ? answer.word : undefined;
}

/** The word of a row known by its place alone (its item has no name of its own). */
export const rowWord = (index: number): string => String(index);

/** The one of `items` whose row (`rowWord`) was picked; undefined when none was. */
export const pickedOf = <T>(
	items: readonly T[],
	word: string | undefined,
): T | undefined => items.find((_, index) => rowWord(index) === word);

/** What a line says where the person's words would be, with none given. */
export const NO_WORDS = "(言葉なし)";

/** The line typed; undefined when none was, whatever the reason. */
export function typedAnswer(answer: GivenAnswer): string | undefined {
	return answer.kind === "answered" ? answer.text : undefined;
}

/** Why nobody answered, to go before 「ので、」. */
export function whyUnanswered(answer: Unanswered): string {
	switch (answer.why) {
		case "timed-out":
			return `${limitLength(answer.afterMs)}のあいだ誰も質問に答えなかった`;
		case "gone":
			return "聞いた側がもう待っていない";
		case "withdrawn":
			return "質問が取り下げられた";
		case "standing":
			return "同じ質問がもう出ていて、まだ答えがない";
	}
}

/** That nobody answered, so `act` was not done. */
export function notDoneUnanswered(answer: Unanswered, act: string): string {
	return `${whyUnanswered(answer)}ので、何もしていません (${act})。`;
}

/**
 * The refusal of an Agent's `act` the person was asked about and did not
 * let: what became of the question, and how the Agent goes on. `asked` and
 * `limits` say more of a question that nobody answered, and of a no.
 */
export function notLet(
	answer: GivenAnswer,
	act: string,
	more: { readonly asked?: string; readonly limits?: string } = {},
): string {
	return answer.kind === "unanswered"
		? `${notDoneUnanswered(answer, act)}${more.asked ?? ""}マスターが断ったのではありません。会話の中でマスターに、これをしてよいか聞き、答えてもらえるときにもう一度実行してください。`
		: `マスターは許しませんでした (${act})。${more.limits ?? ""}繰り返し聞かず、会話の中でマスターに聞いてください。`;
}

/**
 * A page's question, which speaks in rows' numbers across the wire
 * (`askEditor`, `askPage`): the row's index, the text typed, or -1 when the
 * page is told of neither.
 */
export async function askForPage(
	questions: Pick<Questions, "ask">,
	request: QuickPickRequestWire,
): Promise<number | string> {
	const answer = await questions.ask({
		who: request.title,
		what: request.question,
		act: undefined,
		...request,
		rows: request.rows.map((row, index) => ({ ...row, word: rowWord(index) })),
	});
	return (
		typedAnswer(answer) ??
		request.rows.findIndex((_, index) => rowWord(index) === wordOf(answer))
	);
}
