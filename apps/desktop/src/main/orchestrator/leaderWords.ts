/**
 * The leader's words the master does not read (`docs/orchestrator.md`, "The
 * leader's words the master does not read").
 */

import { conditionOn } from "../../model/condition.js";
import { LetGo, standing, unlessLetGo } from "../standing.js";
import { noPurposeProfile } from "../../model/orchestratorPurposes.js";
import { openingOf, wordAmong } from "../../model/replyWord.js";
import { quotedStart } from "../../model/programSaid.js";
import { NO_WORDS } from "../questions/questions.js";
import { quoted } from "../../model/markdownQuote.js";
import { cutTo, linesJoined } from "../../model/cutText.js";
import type { AgentId } from "../../model/ids.js";
import type { TroubleRequest } from "./troubles.js";
import { dateTime } from "../../model/clockTime.js";
import { failureText } from "../../model/failure.js";
import { WORDS_REPLY, injected } from "../../model/injectedTexts.js";
import {
	isTopMessage,
	turnWordsAfter,
	type TurnWords,
} from "../../model/turns.js";
import {
	type TranscriptEntry,
	type UserOrigin,
	type EntryId,
	InjectedOrigin,
} from "../../model/conversation.js";
import type { WordsOutcome } from "../agent/conversation/heldRecord.js";
import { Refusal } from "../../model/refusal.js";
import { DEVHUB_SUBJECT } from "../../model/subject.js";
import { agentAtTurn, betweenTurns } from "../../model/agentStatus.js";
import type { Agent } from "../../model/agent.js";
import {
	QUICK_TEXT_TITLES,
	oneStandsPerCause,
	type WordsUnreadCause,
} from "../../model/troubleSame.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";

/** The most of a leader's last words quoted to the step and back to it. */
export const WORDS_QUOTE_CHARS = 2000;
/** How often an idle main leader whose turn does not read as over yet is read again. */
export const WORDS_READ_EVERY_MS = 5_000;

/** What the step read in a leader's last words. */
export type WordsVerdict = keyof typeof WORDS_REPLY;

function clipped(text: string): string {
	return cutTo(text.trim(), WORDS_QUOTE_CHARS);
}

export function wordsPrompt(text: string): string {
	return injected("unseen_words_question", { WORDS: clipped(text) });
}

/** The step's reply read: it opens with a word of `WORDS_REPLY`; undefined: neither. */
export function wordsVerdict(reply: string): WordsVerdict | undefined {
	switch (wordAmong(Object.values(WORDS_REPLY), openingOf(reply)?.word)) {
		case WORDS_REPLY.master:
			return "master";
		case WORDS_REPLY.record:
			return "record";
		case undefined:
			return undefined;
	}
}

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
		`${QUICK_TEXT_TITLES.failed}: ${failureText(failure)}`,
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
			`短い問いの答えが ${WORDS_REPLY.master} でも ${WORDS_REPLY.record} でもない: ${JSON.stringify(quotedStart(reply))}`,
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
	readonly text: string;
	/** What the turn was on, in a line (undefined: not said). */
	readonly on?: string;
}

/** The short title of a cause's trouble. */
const UNREAD_TITLES: Readonly<Record<WordsUnreadCause, string>> = {
	...QUICK_TEXT_TITLES,
	not_taken: "リーダーへのメッセージが届かない",
};

export function unreadWordsReport(
	unread: UnreadWords,
	now: number,
): Pick<TroubleRequest, "condition" | "title" | "markdown"> {
	const { failure } = unread;
	return {
		condition: conditionOn(DEVHUB_SUBJECT, "unseen_words", failure.kind),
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

const MAIN_LEADER = "the main leader";

export function wordsUncheckedLine(
	who: string,
	failure: WordsUnread,
	text: string,
): string {
	return `[devhub] the last words of ${who} could not be checked for the master (${failure.message}): raised as a trouble (${oneLine(text)})`;
}

export function wordsToldLine(who: string, text: string): string {
	return `[devhub] ${who} ended a turn with words for the master, which the master does not read: told to raise them as an escalation (${oneLine(text)})`;
}

export function wordsNote(text: string): string {
	return injected("unseen_words", { WORDS: quoted(clipped(text)) });
}

/** The origins of what DevHub gives the router (`RouterOrigin`). */
export const ROUTER_ORIGINS = [
	"event",
	"person-words",
] as const satisfies readonly InjectedOrigin[];

/**
 * The origins of a main leader's message whose turn the master does not read
 * (docs/orchestrator.md, "The leader's words the master does not read").
 */
const UNREAD_ORIGINS: ReadonlySet<UserOrigin> = new Set(ROUTER_ORIGINS);

/** A main leader's last turn, as its conversation says it (`leaderTurnOf`). */
export interface LeaderTurn extends Pick<TurnWords, "over" | "text"> {
	readonly asked: EntryId;
	readonly origin: UserOrigin;
	readonly askedText: string;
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
	readonly turn: OrchestratorServicePorts["leaderTurn"];
	readonly read: (text: string) => Promise<WordsVerdict>;
	/** Write `text` to it as DevHub's own message. */
	readonly tell: (
		agentId: AgentId,
		text: string,
	) => WordsOutcome | Promise<WordsOutcome>;
	readonly now: () => number;
	readonly log: (line: string) => void;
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
		void unlessLetGo(() => this.#readTurn(id))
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
		// Another leads by now: its words are nobody's to put right.
		const leads = standing(() => {
			if (this.#router !== id) throw new LetGo();
		});
		const turn = leads.after(await this.#ports.turn(id));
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
			this.#ports.log(wordsUncheckedLine(MAIN_LEADER, failure, text));
			this.#ports.unread({
				failure,
				who: "メインのリーダー",
				text,
				on: `DevHub からのメッセージ「${oneLine(turn.askedText)}」`,
			});
		};
		let verdict: WordsVerdict;
		try {
			verdict = leads.after(await this.#ports.read(text));
		} catch (failure: unknown) {
			leads.look();
			unread(wordsUnreadOf(failure));
			return;
		}
		if (verdict === "record") return;
		const note = wordsNote(text);
		this.#notes.add(note);
		this.#ports.log(wordsToldLine(MAIN_LEADER, text));
		void Promise.resolve(this.#ports.tell(id, note)).then(({ kind }) => {
			if (kind === "written") return;
			this.#notes.delete(note);
			if (kind === "failed") unread(NOTE_NOT_TAKEN);
		});
	}
}

export function oneLine(text: string | undefined): string {
	const flat = linesJoined(text ?? "");
	return flat === "" ? NO_WORDS : cutTo(flat, 300);
}
