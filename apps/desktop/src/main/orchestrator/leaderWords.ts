/**
 * The leader's words the master does not read (statiolake/project-items#183,
 * `docs/orchestrator.md`, "The leader's words the master does not read").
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

import { injected } from "../../model/injectedTexts.js";
import { turnWordsAfter } from "../../model/turns.js";
import type { TranscriptEntry, UserOrigin } from "../../model/conversation.js";
import type { RouterSend } from "./events.js";

/** The most of a leader's last words quoted to the step and back to it. */
export const WORDS_QUOTE_CHARS = 2000;
/** How often an idle main leader whose turn does not read as over yet is read again. */
export const WORDS_READ_EVERY_MS = 5_000;

/** What the step read in a leader's last words. */
export type WordsVerdict = "master" | "record";

/** `text`, clipped to `WORDS_QUOTE_CHARS`. */
function clipped(text: string): string {
	const trimmed = text.trim();
	return trimmed.length > WORDS_QUOTE_CHARS
		? `${trimmed.slice(0, WORDS_QUOTE_CHARS - 1)}…`
		: trimmed;
}

/** The `quick_text` question: whether `text` holds anything for the master. */
export function wordsPrompt(text: string): string {
	return injected("unseen_words_question", { WORDS: clipped(text) });
}

/** The step's reply read: its first line, YES or NO; undefined: neither. */
export function wordsVerdict(reply: string): WordsVerdict | undefined {
	const first = reply
		.split("\n")
		.map((line) => line.trim())
		.find((line) => line !== "");
	if (first === undefined) return undefined;
	const word = /^[*`「"']*([A-Za-z]+)/u.exec(first)?.[1]?.toUpperCase();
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
export class WordsUnread extends Error {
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
		`quick_text が失敗した: ${failure instanceof Error ? failure.message : String(failure)}`,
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
		throw new WordsUnread(
			"no_profile",
			"quick_text に使えるプロファイルがない",
		);
	const verdict = wordsVerdict(reply);
	if (verdict === undefined)
		throw new WordsUnread(
			"unclear",
			`quick_text の答えが YES でも NO でもない: ${JSON.stringify(reply.slice(0, 200))}`,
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
	no_profile: "quick_text のプロファイルがない",
	unclear: "quick_text の答えが読めない",
	failed: "quick_text が失敗した",
	not_taken: "リーダーへのメッセージが届かない",
};

/**
 * The trouble DevHub raises for `unread` (`docs/orchestrator.md`, "The
 * leader's words the master does not read"): its key (one open per
 * cause: a cause that fails every turn, such as no profile, raises one,
 * and the turns after it while it is open are logged only), title and
 * body, which quote the words so the master reads them there.
 */
export function unreadWordsReport(
	unread: UnreadWords,
	now: number,
): { readonly key: string; readonly title: string; readonly markdown: string } {
	const { failure } = unread;
	return {
		key: `unseen_words ${failure.kind}`,
		title: `リーダーの言葉を確かめられない (${UNREAD_TITLES[failure.kind]})`,
		markdown: [
			`DevHub は、${unread.who} の番の最後の言葉にマスターあての内容があるかを確かめられませんでした。理由: ${failure.message}`,
			"マスターに向けた言葉が、読まれないまま見過ごされたかもしれません。下の言葉を読み、マスターあての質問や依頼があれば対応してください。",
			quoted(unread.text),
			[
				...(unread.on === undefined ? [] : [`- 番のきっかけ: ${unread.on}`]),
				`- 時刻: ${new Date(now).toISOString()}`,
			].join("\n"),
			"この困りごとが開いている間は、同じ理由で確かめられなかった番は DevHub のログに残すだけで、困りごとを新しく立てません。理由を取り除いたら閉じてください。",
		].join("\n\n"),
	};
}

/** `text`, clipped and quoted line by line. */
function quoted(text: string): string {
	return clipped(text)
		.split("\n")
		.map((line) => `> ${line}`)
		.join("\n");
}

/** The note to the leader whose last words `text` hold something for the master. */
export function wordsNote(text: string): string {
	return injected("unseen_words", { WORDS: quoted(text) });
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
	readonly asked: string;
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
	const asked = entries.findLastIndex(
		(entry) =>
			(entry.kind === "user" || entry.kind === "command") &&
			entry.parent === null,
	);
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

/** The main leader as a pass sees it. */
export interface RouterNow {
	readonly id: string;
	readonly status: string;
	readonly sending?: boolean;
	/** Its turn is upkeep (a `/compact`): not a turn to read. */
	readonly maintenance?: boolean;
}

export interface RouterWordsPorts {
	/** Its last turn (`leaderTurnOf`); undefined: none to read. */
	readonly turn: (agentId: string) => Promise<LeaderTurn | undefined>;
	/** The step (`readWords`). */
	readonly read: (text: string) => Promise<WordsVerdict>;
	/** Write `text` to it as DevHub's own message. */
	readonly tell: (agentId: string, text: string) => RouterSend;
	readonly now: () => number;
	readonly log?: (line: string) => void;
	/** Its last words could not be checked: raised as a trouble (`unreadWordsReport`). */
	readonly unread?: (unread: UnreadWords) => void;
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
	#router: string | undefined;
	/** Seen at a turn since its last turn was read. */
	#worked = false;
	#reading = false;
	#readAt = 0;
	/** The message whose turn was read last. */
	#read: string | undefined;
	/** The notes sent it, not yet seen answered. */
	readonly #notes = new Set<string>();

	constructor(ports: RouterWordsPorts) {
		this.#ports = ports;
	}

	observe(router: RouterNow | undefined): void {
		if (router === undefined) return;
		if (router.id !== this.#router) {
			this.#router = router.id;
			this.#worked = false;
			this.#read = undefined;
			this.#notes.clear();
		}
		if (
			router.status === "working" ||
			router.status === "background" ||
			router.status === "waiting"
		) {
			if (router.maintenance !== true) this.#worked = true;
			return;
		}
		const now = this.#ports.now();
		if (
			router.status !== "idle" ||
			router.sending === true ||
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
				this.#ports.log?.(
					`[devhub] the main leader's last turn could not be read: ${failure instanceof Error ? failure.message : String(failure)}`,
				);
			})
			.finally(() => {
				this.#reading = false;
			});
	}

	async #readTurn(id: string): Promise<void> {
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
				this.#ports.log?.(
					`[devhub] the main leader answered the note on its words: ${oneLine(turn.text)}`,
				);
				return;
			}
		const text = turn.text?.trim() ?? "";
		if (!UNREAD_ORIGINS.has(turn.origin) || text === "") return;
		const unread = (failure: WordsUnread): void => {
			this.#ports.log?.(
				`[devhub] the main leader's last words could not be checked for the master (${failure.message}): raised as a trouble (${oneLine(text)})`,
			);
			this.#ports.unread?.({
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
		this.#ports.log?.(
			`[devhub] the main leader ended a turn with words for the master, which the master does not read: told to raise them as an escalation (${oneLine(text)})`,
		);
		void Promise.resolve(this.#ports.tell(id, note)).then((taken) => {
			if (taken !== false) return;
			this.#notes.delete(note);
			unread(NOTE_NOT_TAKEN);
		});
	}
}

/** `text` on one line, clipped, for the log. */
export function oneLine(text: string | undefined): string {
	const flat = (text ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "")
		.join(" / ");
	return flat === ""
		? "(言葉なし)"
		: flat.length > 300
			? `${flat.slice(0, 299)}…`
			: flat;
}
