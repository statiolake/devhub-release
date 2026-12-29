/**
 * The leader's words the master does not read
 * (`docs/orchestrator.md`, "The leader's words the master does not read").
 *
 * The master reads the board — escalations — and, when they talk to the
 * main leader, its replies to them; nothing else of a leader's
 * conversation. A remark or a question a leader turn ends with is read by
 * no one: a fork's last words go to the log and the forks' list
 * (`summaryLine`), and the main leader's turn on DevHub's own message
 * (an answer's copy, the memory, a delivery it carried) is in a pane the
 * master does not watch.
 *
 * So DevHub reads the last words of every leader turn the master does not
 * read — each fork's (`ForkPool`, before it is closed), and each of the
 * main leader's turns on a message DevHub wrote (`RouterWords`): one
 * `quick_text` step (`wordsPrompt`) says whether they hold anything for
 * the master. When they do, DevHub tells that same leader, once, that the
 * master did not see them and that what is for the master goes as an
 * escalation (`wordsNote`): the leader writes it, so it is on a task and
 * reads on its own, as any escalation must. Its reply to that note is not
 * read again. A check that fails (`WordsUnread`) is a trouble DevHub
 * raises (`unreadWordsReport`): words meant for the master may have gone
 * unread, so the master reads them there; the turn closes as it would have.
 */

import { noPurposeProfile } from "../../model/orchestratorPurposes.js";
import { openingOf } from "../../model/replyWord.js";
import { quotedStart } from "../../model/programSaid.js";
import { NO_WORDS } from "../questions/questions.js";
import { quoted } from "../../model/markdownQuote.js";
import { cutTo, linesJoined } from "../../model/cutText.js";
import { type AgentId } from "../../model/ids.js";
import type { TroubleRequest } from "./troubles.js";
import { dateTime } from "../../model/clockTime.js";
import { failureText } from "../../model/failure.js";
import { injected } from "../../model/injectedTexts.js";
import { isTopMessage, turnWordsAfter } from "../../model/turns.js";
import type {
	TranscriptEntry,
	UserOrigin,
	EntryId,
} from "../../model/conversation.js";
import type { WordsOutcome } from "../agent/conversation/heldRecord.js";
import { Refusal } from "../../model/refusal.js";
import { DEVHUB_SUBJECT } from "../../model/subject.js";
import { agentAtTurn, betweenTurns } from "../../model/agentStatus.js";
import type { Agent } from "../../model/agent.js";
import {
	QUICK_TEXT_TITLES,
	oneStandsPerCause,
} from "../../model/troubleSame.js";

/** The most of a leader's last words quoted to the step and back to it. */
export const WORDS_QUOTE_CHARS = 2000;
/** How often an idle main leader whose turn does not read as over yet is read again. */
export const WORDS_READ_EVERY_MS = 5_000;

/** What the step read in a leader's last words. */
export type WordsVerdict = "master" | "record";

/** `text`, clipped to `WORDS_QUOTE_CHARS`. */
function clipped(text: string): string {
	return cutTo(text.trim(), WORDS_QUOTE_CHARS);
}

/** The `quick_text` question: whether `text` holds anything for the master. */
export function wordsPrompt(text: string): string {
	return injected("unseen_words_question", { WORDS: clipped(text) });
}

/** The step's reply read: it opens with YES or NO; undefined: neither. */
export function wordsVerdict(reply: string): WordsVerdict | undefined {
	const word = openingOf(reply)?.word.toUpperCase();
	return word === "YES" ? "master" : word === "NO" ? "record" : undefined;
}

/**
 * Why a leader's last words could not be checked for the master: no
 * usable `quick_text` profile, a reply neither YES nor NO, the step
 * failing (its timeout included), or — read as for the master — the note
 * to the leader not taken. What keys its trouble: one stands per cause.
 */
export type WordsUnreadCause =
	| "no_profile"
	| "unclear"
	| "failed"
	| "not_taken";

/** A check of a leader's last words that failed: its cause, and why in Japanese. */
export class WordsUnread extends Refusal {
	constructor(
		readonly kind: WordsUnreadCause,
		message: string,
	) {
		super(message);
	}
}

/** `failure` as a check that failed: a `WordsUnread` as it is, anything else the step's failure. */
export function wordsUnreadOf(failure: unknown): WordsUnread {
	if (failure instanceof WordsUnread) return failure;
	return new WordsUnread(
		"failed",
		`短い問いが失敗した: ${failureText(failure)}`,
	);
}

/**
 * The step run on `text` through `reading` (`quick_text`): its verdict.
 * Rejected with a `WordsUnread` — no usable profile, a reply that is
 * neither, the step's own failure.
 */
export async function readWords(
	reading: (prompt: string) => Promise<string | undefined>,
	text: string,
): Promise<WordsVerdict> {
	let reply: string | undefined;
	try {
		reply = await reading(wordsPrompt(text));
	} catch (failure: unknown) {
		throw wordsUnreadOf(failure);
	}
	if (reply === undefined)
		throw new WordsUnread("no_profile", noPurposeProfile("quick_text"));
	const verdict = wordsVerdict(reply);
	if (verdict === undefined)
		throw new WordsUnread(
			"unclear",
			`短い問いの答えが YES でも NO でもない: ${JSON.stringify(quotedStart(reply))}`,
		);
	return verdict;
}

/** The note to the leader, read as for the master, not taken. */
export const NOTE_NOT_TAKEN = new WordsUnread(
	"not_taken",
	"マスターあての内容があると読んだが、エスカレーションにするよう伝えるメッセージをリーダーが受け取らなかった",
);

/** A leader turn whose last words could not be checked: what its trouble says. */
export interface UnreadWords {
	readonly failure: WordsUnread;
	/** The leader turn, in Japanese: 「リーダーのフォーク (%12 の依頼の対応)」. */
	readonly who: string;
	/** Its last words. */
	readonly text: string;
	/** What the turn was on, in a line (undefined: not said). */
	readonly on?: string;
}

/** The short title of a cause's trouble. */
const UNREAD_TITLES: Readonly<Record<WordsUnreadCause, string>> = {
	...QUICK_TEXT_TITLES,
	not_taken: "リーダーへのメッセージが届かない",
};

/**
 * The trouble DevHub raises for `unread` (`docs/orchestrator.md`, "The
 * leader's words the master does not read"): its condition (one open per
 * cause: a cause that fails every turn, such as no profile, raises one,
 * and the turns after it while it is open are logged only), title and
 * body, which quote the words so the master reads them there.
 */
export function unreadWordsReport(
	unread: UnreadWords,
	now: number,
): Pick<TroubleRequest, "condition" | "title" | "markdown"> {
	const { failure } = unread;
	return {
		condition: {
			subject: DEVHUB_SUBJECT,
			kind: "unseen_words",
			marks: failure.kind,
		},
		title: `リーダーの言葉を確かめられない (${UNREAD_TITLES[failure.kind]})`,
		markdown: [
			`DevHub は、${unread.who} の番の最後の言葉にマスターあての内容があるかを確かめられませんでした。理由: ${failure.message}`,
			"マスターに向けた言葉が、読まれないまま見過ごされたかもしれません。下の言葉を読み、マスターあての質問や依頼があれば対応してください。",
			quoted(clipped(unread.text)),
			[
				...(unread.on === undefined ? [] : [`- 番のきっかけ: ${unread.on}`]),
				`- 時刻: ${dateTime(now)}`,
			].join("\n"),
			oneStandsPerCause("番"),
		].join("\n\n"),
	};
}

/** The log's line for last words of `who` that nothing could read (`WordsUnread`). */
export function wordsUncheckedLine(
	who: string,
	failure: WordsUnread,
	text: string,
): string {
	return `[devhub] the last words of ${who} could not be checked for the master (${failure.message}): raised as a trouble (${oneLine(text)})`;
}

/** The log's line for `who` told to raise its last words. */
export function wordsToldLine(who: string, text: string): string {
	return `[devhub] ${who} ended a turn with words for the master, which the master does not read: told to raise them as an escalation (${oneLine(text)})`;
}

/** The note to the leader whose last words `text` hold something for the master. */
export function wordsNote(text: string): string {
	return injected("unseen_words", { WORDS: quoted(clipped(text)) });
}

/**
 * The origins of a main leader's message whose turn the master does not
 * read: DevHub's own (`event`), and the person's words DevHub's loop
 * carried from the board (`person-words`: they read the board, not the
 * pane). The person's own typed words (`person`) they read the reply to;
 * anything else is not the orchestrator's to read.
 */
const UNREAD_ORIGINS: ReadonlySet<UserOrigin> = new Set([
	"event",
	"person-words",
]);

/** A main leader's last turn, as its conversation says it (`leaderTurnOf`). */
export interface LeaderTurn {
	/** The message it is a turn on: its entry's id. */
	readonly asked: EntryId;
	readonly origin: UserOrigin;
	/** That message's text. */
	readonly askedText: string;
	readonly over: boolean;
	/** Its last words (undefined: none). */
	readonly text: string | undefined;
}

/**
 * The turn on the conversation's last top-level message, when that is a
 * user message; undefined when there is none, or it is a command line (a
 * `/compact`, or one the person typed: not DevHub's message).
 */
export function leaderTurnOf(
	entries: readonly TranscriptEntry[],
): LeaderTurn | undefined {
	const asked = entries.findLastIndex(isTopMessage);
	const message = entries[asked];
	if (message?.kind !== "user") return undefined;
	const { over, text } = turnWordsAfter(entries, asked);
	return {
		asked: message.id,
		origin: message.origin,
		askedText: message.text,
		over,
		text,
	};
}

export interface RouterWordsPorts {
	/** Its last turn (`leaderTurnOf`); undefined: none to read. */
	readonly turn: (agentId: AgentId) => Promise<LeaderTurn | undefined>;
	/** The step (`readWords`). */
	readonly read: (text: string) => Promise<WordsVerdict>;
	/** Write `text` to it as DevHub's own message. */
	readonly tell: (
		agentId: AgentId,
		text: string,
	) => WordsOutcome | Promise<WordsOutcome>;
	readonly now: () => number;
	readonly log: (line: string) => void;
	/** Its last words could not be checked: raised as a trouble (`unreadWordsReport`). */
	readonly unread: (unread: UnreadWords) => void;
}

/**
 * The main leader's side: each turn it was seen at, once over, read on
 * the message it answered (`UNREAD_ORIGINS`); a turn on DevHub's own note
 * (`wordsNote`) is not read again. A turn seen before this DevHub started
 * is not read (nothing says whether it was).
 */
export class RouterWords {
	readonly #ports: RouterWordsPorts;
	/** The main leader read: another one starts afresh. */
	#router: AgentId | undefined;
	/** Seen at a turn since its last turn was read. */
	#worked = false;
	#reading = false;
	#readAt = 0;
	/** The message whose turn was read last. */
	#read: EntryId | undefined;
	/** The notes sent it, not yet seen answered. */
	readonly #notes = new Set<string>();

	constructor(ports: RouterWordsPorts) {
		this.#ports = ports;
	}

	observe(router: Agent | undefined): void {
		if (router === undefined || router.notRead) return;
		if (router.id !== this.#router) {
			this.#router = router.id;
			this.#worked = false;
			this.#read = undefined;
			this.#notes.clear();
		}
		if (agentAtTurn(router.workStatus)) {
			if (router.turnFor !== "upkeep") this.#worked = true;
			return;
		}
		const now = this.#ports.now();
		if (
			!betweenTurns(router) ||
			!this.#worked ||
			this.#reading ||
			now - this.#readAt < WORDS_READ_EVERY_MS
		)
			return;
		this.#reading = true;
		this.#readAt = now;
		const id = router.id;
		void this.#readTurn(id)
			.catch((failure: unknown) => {
				this.#ports.log(
					`[devhub] the main leader's last turn could not be read: ${failureText(failure)}`,
				);
			})
			.finally(() => {
				this.#reading = false;
			});
	}

	async #readTurn(id: AgentId): Promise<void> {
		const turn = await this.#ports.turn(id);
		if (this.#router !== id) return;
		// Not over yet: read again at a later pass.
		if (turn !== undefined && !turn.over) return;
		this.#worked = false;
		if (turn === undefined || turn.asked === this.#read) return;
		this.#read = turn.asked;
		for (const note of this.#notes)
			if (turn.askedText.includes(note)) {
				this.#notes.delete(note);
				this.#ports.log(
					`[devhub] the main leader answered the note on its words: ${oneLine(turn.text)}`,
				);
				return;
			}
		const text = turn.text?.trim() ?? "";
		if (!UNREAD_ORIGINS.has(turn.origin) || text === "") return;
		const unread = (failure: WordsUnread): void => {
			this.#ports.log(wordsUncheckedLine("the main leader", failure, text));
			this.#ports.unread({
				failure,
				who: "メインのリーダー",
				text,
				on: `DevHub からのメッセージ「${oneLine(turn.askedText)}」`,
			});
		};
		let verdict: WordsVerdict;
		try {
			verdict = await this.#ports.read(text);
		} catch (failure: unknown) {
			if (this.#router === id) unread(wordsUnreadOf(failure));
			return;
		}
		if (this.#router !== id) return;
		if (verdict === "record") return;
		const note = wordsNote(text);
		this.#notes.add(note);
		this.#ports.log(wordsToldLine("the main leader", text));
		void Promise.resolve(this.#ports.tell(id, note)).then(({ kind }) => {
			if (kind === "written") return;
			this.#notes.delete(note);
			if (kind === "failed") unread(NOTE_NOT_TAKEN);
		});
	}
}

/** `text` on one line, clipped, for the log. */
export function oneLine(text: string | undefined): string {
	const flat = linesJoined(text ?? "");
	return flat === "" ? NO_WORDS : cutTo(flat, 300);
}
