/**
 * Every question DevHub puts to the person: one register
 * (`docs/native-picker.md`, "A question is words").
 *
 * The window's quick pick draws them one at a time, unless a surface of the
 * question's own does (`PersonQuestion.card`, `pane`, `trust`), which reads the
 * ones it draws here (`standing`, `onChanged`). How long one waits is counted
 * from when it was asked, drawn or not.
 */

import { CANCELLED, lineTyped, rowPicked } from "../../ipc/quickPick.js";
import type { ModalRequest } from "../../ipc/modals.js";
import { ON_A_QUESTION } from "../../model/paneCommands.js";
import type { TrustRequest } from "../trust/folderTrust.js";
import {
	type AgentId,
	type PaneId,
	type WorkspaceId,
} from "../../model/ids.js";
import { DENY } from "../../model/requestChoices.js";
import { limitLength } from "../../model/amounts.js";
import type { QuestionInput } from "../../model/questionInput.js";
import { Listeners } from "../../model/listeners.js";
import { SYSTEM_CLOCK, type Clock } from "../../model/clock.js";
import type { BrowserPromptSubject } from "../../ipc/pageHost.js";
import type {
	PickAnswer,
	QuickPickRequestWire,
	QuickPickRowWire,
} from "../../ipc/quickPick.js";
import type { CheckedTrust } from "../../model/trust.js";
import type { PersonsAct } from "./personsAct.js";
import type { CredentialAnswer } from "../../ipc/secretQuestions.js";

export interface QuestionRow<W extends string = string>
	extends QuickPickRowWire {
	readonly word: W;
	/**
	 * What a terminal's line picks it by, where the word is a number (`secrets
	 * approve --user`).
	 */
	readonly name?: string;
}

export const DENY_ROW = {
	word: "deny",
	label: DENY.label,
	refuses: true,
} as const satisfies QuestionRow;

/** For a question that is no refusal of anybody (`DENY_ROW` is). */
export const CANCEL_ROW = {
	word: "cancel",
	label: "キャンセル",
	english: "Cancel",
	refuses: true,
} as const satisfies QuestionRow;

/** A question about a secret (`docs/secrets.md`, "The questions"). */
export interface SecretQuestionCard {
	/** Undefined: DevHub's own ssh, or a terminal that is no Agent's. */
	readonly agentId: AgentId | undefined;
	/** The page's origin, the program's directory, the host. */
	readonly place: string;
	readonly input?: QuestionInput;
	/** Touch ID confirms the answer, so `secrets approve` gives it too. */
	readonly touchId: boolean;
}

/**
 * A value of its own, not a name: whatever an Agent, an extension or a page is
 * called, it is not the person.
 */
export const THE_PERSON = { kind: "person" } as const;

/** As `pane asks` says them. */
export const ASKED_FOR = {
	browser: "ブラウザ",
	command: "コマンド",
	ssh: "SSH",
} as const;

const YOU = "you";

/** An Agent, an extension or a page is said by its name. */
export type Asker =
	| typeof THE_PERSON
	| { readonly kind: "named"; readonly name: string };

export type QuestionSubject =
	| { readonly kind: "panes"; readonly ids: readonly PaneId[] }
	| { readonly kind: "agent"; readonly agentId: AgentId }
	/** What a site left in the browser. */
	| { readonly kind: "site"; readonly site: string }
	/** A part of DevHub. */
	| { readonly kind: "part"; readonly part: string };

export interface PersonQuestion<W extends string = string>
	extends Pick<
		QuickPickRequestWire,
		"title" | "question" | "facts" | "sessionPreview" | "files" | "input"
	> {
	readonly who: Asker;
	/**
	 * The person's act it is asked of, taken as the act began (`Questions.act`);
	 * undefined: nobody's, and it comes up by itself. Said by every question the
	 * quick pick draws, so that none forgets it.
	 */
	readonly act: PersonsAct | undefined;
	readonly workspaceId?: WorkspaceId;
	/**
	 * Panes, or the part of DevHub it is asked for. The same asked again while it
	 * stands is one question (`put`); one about panes goes with the last of them
	 * (`panesLeft`).
	 */
	readonly about?: QuestionSubject;
	/** In a few words, for `pane asks`. */
	readonly what: string;
	/** Each word once. */
	readonly rows: readonly QuestionRow<W>[];
	/** Rows that arrive while it stands, after `rows`. */
	readonly later?: Promise<readonly QuestionRow<W>[]>;
	/** Drawn as a card or a notice. */
	readonly card?: SecretQuestionCard;
	/**
	 * Drawn in its Workspace's browser pane: what a page asks, over the page, or
	 * an Agent's `browser ask` ("ask"), as the pane's notice and the toolbar's 返す.
	 */
	readonly pane?: BrowserPromptSubject | { readonly kind: "ask" };
	/**
	 * Drawn on the trust sheet: what `asker` needs trusted before it goes on. It
	 * waits for as long as the question stands.
	 */
	readonly trust?: Omit<TrustRequest, "gone">;
	/**
	 * Why `pane answer` does not answer it: what that command says, and `pane
	 * asks` in place of the words. Undefined: its words answer it.
	 */
	readonly cliRefusal: string | undefined;
	/** Not said: it waits until it is answered. */
	readonly timeoutMs?: number;
	/** Its asker is gone: the question goes with it. */
	readonly gone?: AbortSignal;
}

/** How long what an Agent's command asks waits: the command waits with it. */
export const ASK_TIMEOUT_MS = 90_000;

/** The word of a typed line (`PersonQuestion.input`). */
export const TYPED = "typed";

export type GivenAnswer<W extends string = string> =
	/** `text`: where the row takes a line. `remember`: it is to be kept. */
	| (Pick<CredentialAnswer, "text" | "remember"> & {
			readonly kind: "answered";
			readonly word: W;
			/** The keys of the rows on the trust sheet, and those checked. */
			readonly trust?: {
				readonly shown: readonly string[];
				readonly checked: readonly CheckedTrust[];
			};
	  })
	| { readonly kind: "dismissed" }
	| Unanswered;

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

export interface StandingQuestion extends Omit<PersonQuestion, "act"> {
	readonly id: string;
	/** In ms since the epoch. */
	readonly since: number;
}

/** `withdrawn`: main took the question down. */
export type WindowAnswer = PickAnswer | { readonly kind: "withdrawn" };

export interface QuestionWindow {
	act(): PersonsAct;
	/**
	 * While the act is the person's still, the window comes forward with the
	 * question, and the keyboard is its at once.
	 */
	ask(
		request: QuickPickRequestWire,
		act: PersonsAct | undefined,
	): {
		readonly id: string;
		readonly answer: Promise<WindowAnswer>;
	};
	withdraw(id: string): void;
	again(id: string, act: PersonsAct | undefined): void;
	updateModal(
		id: string,
		request: Extract<ModalRequest, { readonly kind: "quick-pick" }>,
	): void;
}

/** `how`: how the person answers it in the window. */
export const answeredInWindow = (about: string, how: string): string =>
	`${about}には pane answer では答えられません。答えるのはマスターで、${ON_A_QUESTION}${how}答えます。`;

export const WINDOW_ONLY = `この質問に答えられるのは DevHub のウインドウだけなので、何も答えていません。マスターに、${ON_A_QUESTION}で選んでもらってください。`;

export type OwnQuestion<W extends string = string> = Omit<
	PersonQuestion<W>,
	"who" | "what" | "cliRefusal"
> &
	Partial<Pick<PersonQuestion<W>, "who" | "what">>;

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
			/** None for one a surface of its own draws. */
			again?(act: PersonsAct | undefined): void;
		}
	>();
	readonly #listeners = new Listeners<() => void>();
	readonly #clock: Clock;
	#next = 1;

	constructor(
		private readonly ports: {
			window(): QuestionWindow;
			readonly clock?: Clock;
		},
	) {
		this.#clock = ports.clock ?? SYSTEM_CLOCK;
	}

	/** Taken before anything is waited for. */
	act(): PersonsAct {
		return this.ports.window().act();
	}

	/**
	 * `answer` settles once, however it ends. One whose words name it is made from
	 * its id.
	 *
	 * One question per thing: what the person asks while the same stands (`about`)
	 * is the one that stands, put before them again, and this asker's answer is
	 * that nobody answered it.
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
				who: asked.who,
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

	#same(asked: PersonQuestion) {
		if (asked.who.kind !== "person" || asked.about === undefined)
			return undefined;
		return [...this.#standing.values()].find(
			({ question, again }) =>
				again !== undefined &&
				question.who.kind === "person" &&
				question.workspaceId === asked.workspaceId &&
				aboutText(question.about) === aboutText(asked.about) &&
				question.what === asked.what,
		);
	}

	/**
	 * Ask about something the person is doing in the window; only it answers. Put
	 * the row that changes nothing first, so Return as it opens is no harm.
	 */
	ask<W extends string>(asked: OwnQuestion<W>): Promise<GivenAnswer<W>> {
		return this.put<W>({
			who: THE_PERSON,
			what: asked.title,
			cliRefusal: WINDOW_ONLY,
			...asked,
		}).answer;
	}

	/** Undefined when no row was picked. */
	async pick<W extends string>(asked: OwnQuestion<W>): Promise<W | undefined> {
		return wordOf(await this.ask(asked));
	}

	/** In the order asked. */
	standing(): readonly StandingQuestion[] {
		return [...this.#standing.values()].map((one) => one.question);
	}

	onChanged(listener: () => void): () => void {
		return this.#listeners.add(listener);
	}

	#changed(): void {
		this.#listeners.tell();
	}

	/**
	 * An answer from outside the quick pick (a card, a notice, a terminal). False
	 * when the question does not stand any more or the word is none of its rows':
	 * nothing is settled then.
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
	 * "withdrawn": what it asked is settled by another road or is no more; "gone":
	 * its asker went.
	 */
	withdraw(id: string, why: "gone" | "withdrawn"): void {
		this.#standing.get(id)?.settle({ kind: "unanswered", why });
	}

	/** `workspaceId`'s panes are `now`; they were `before`. */
	panesLeft(
		workspaceId: WorkspaceId,
		before: readonly PaneId[],
		now: readonly PaneId[],
	): void {
		for (const { id, about, workspaceId: where } of this.standing()) {
			if (where !== workspaceId || about === undefined) continue;
			if (
				about.kind === "panes" &&
				about.ids.some((paneId) => before.includes(paneId)) &&
				!about.ids.some((paneId) => now.includes(paneId))
			)
				this.withdraw(id, "withdrawn");
		}
	}

	workspacesAre(there: (workspaceId: WorkspaceId) => boolean): void {
		for (const { id, workspaceId } of this.standing())
			if (workspaceId !== undefined && !there(workspaceId))
				this.withdraw(id, "withdrawn");
	}
}

export const askerText = (who: Asker): string =>
	who.kind === "person" ? YOU : who.name;

export function aboutText(about: PersonQuestion["about"]): string {
	switch (about?.kind) {
		case undefined:
			return "";
		case "panes":
			return about.ids.join(" ");
		case "agent":
			return about.agentId;
		case "site":
			return about.site;
		case "part":
			return about.part;
	}
}

/** Without the words, which are not the person's. */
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

function picked(
	question: Pick<PersonQuestion, "rows"> | undefined,
	answer: WindowAnswer,
): GivenAnswer {
	switch (answer.kind) {
		case "withdrawn":
			return { kind: "unanswered", why: "withdrawn" };
		case "cancelled":
			return { kind: "dismissed" };
		case "typed":
			return { kind: "answered", word: TYPED, text: answer.text };
		case "row": {
			const row = question?.rows[answer.index];
			return row === undefined
				? { kind: "dismissed" }
				: { kind: "answered", word: row.word };
		}
	}
}

/** Undefined when none was picked, whatever the reason. */
export function wordOf<W extends string>(
	answer: GivenAnswer<W>,
): W | undefined {
	return answer.kind === "answered" ? answer.word : undefined;
}

/** For a row known by its place alone (its item has no name of its own). */
export const rowWord = (index: number): string => String(index);

/** The one of `items` whose row (`rowWord`) was picked. */
export const pickedOf = <T>(
	items: readonly T[],
	word: string | undefined,
): T | undefined => items.find((_, index) => rowWord(index) === word);

export const NO_WORDS = "(言葉なし)";

/** Undefined when none was typed, whatever the reason. */
export function typedAnswer(answer: GivenAnswer): string | undefined {
	return answer.kind === "answered" ? answer.text : undefined;
}

/** Goes before 「ので、」. */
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

export function notDoneUnanswered(answer: Unanswered, act: string): string {
	return `${whyUnanswered(answer)}ので、何もしていません (${act})。`;
}

/**
 * The refusal of an Agent's `act` the person was asked about and did not let:
 * what became of the question, and how the Agent goes on. `asked` and `limits`
 * say more of a question nobody answered, and of a no.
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

/** A page speaks in rows' numbers across the wire. */
export async function askForPage(
	questions: Pick<Questions, "ask">,
	request: QuickPickRequestWire,
): Promise<PickAnswer> {
	const answer = await questions.ask({
		who: { kind: "named", name: request.title },
		what: request.question,
		act: undefined,
		...request,
		rows: request.rows.map((row, index) => ({ ...row, word: rowWord(index) })),
	});
	const typed = typedAnswer(answer);
	if (typed !== undefined) return lineTyped(typed);
	const word = wordOf(answer);
	const index = request.rows.findIndex((_, at) => rowWord(at) === word);
	return index < 0 ? CANCELLED : rowPicked(index);
}
