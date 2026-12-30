/**
 * What main says to the person, whatever said it: a loop, a request, a page's
 * own failure, the orchestrator (`docs/window-and-pages.md`, "Failures go one
 * way"). `Notices` is the one entry; what then becomes of a notice is its
 * board's (`noticeBoard.ts`).
 */

import {
	NAMED_BEFORE,
	SETTINGS_FILE_NAME,
} from "../../model/workspaceSettings.js";
import { basename } from "node:path";
import type { FileSaid } from "../storage/fileSaid.js";
import { NOTICE_CALLS } from "../../ipc/notices.js";
import type { AppError, AppErrorCode } from "../../model/appError.js";
import type { ConfigDiagnostic } from "../../model/configError.js";
import { leftOutNotice } from "../../model/diagnosticReason.js";
import { drawnText, noticeLevelOf, type Wording } from "../../model/notice.js";
import {
	alreadyReported,
	drawnFailure,
	errorWire,
	withSummary,
	errorWireAt,
	withDetail,
} from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import type { NoticeJournal } from "../diagnostics/notices.js";
import { electron } from "../electron.js";
import { isRefused } from "../../ipc/extensionHost.js";
import { handedOut } from "../secrets/handedOut.js";
import { pagesClosed } from "./lifecycle.js";
import {
	NoticeBoard,
	retryAction,
	type BoardNotice,
	type FactNotice,
	type BoardAction,
	type NoticeBoardOptions,
} from "./noticeBoard.js";
import { openSettingsWindow } from "./settingsWindow.js";
import { openOutside } from "./systemHandoff.js";
import type { AwayWords } from "./systemNotifications.js";
import { MICROPHONE_SETTINGS_URL } from "../voice/voiceIpc.js";
import { changed } from "../pageStates.js";
import { SETTINGS_SECTION_NAMES } from "../../model/settingsSections.js";
import type { ShellWindow } from "./shellWindow.js";

/** What failed, for `answerFailure`: a key the person pressed, a command they ran. */
export const KEY_PRESSED = "キー操作";
export const COMMAND_RUN = "コマンドの実行";

const MICROPHONE_LABEL = "マイクの設定を開く";

export interface NoticesPorts
	extends Pick<NoticeBoardOptions, "journal" | "said"> {
	/** The bell's count, which is in every snapshot, has moved. */
	readonly unreadChanged: () => void;
	readonly comeForward: ShellWindow["comeForward"];
}

/** What `report` gives for what is not drawn: the board's ids begin at 1. */
const NOT_DRAWN = 0;

export class Notices {
	/**
	 * Every notice this process publishes, written down once: which went up and
	 * down a hundred times is asked of the sequence, which no single raising site
	 * sees (`diagnostics/notices.ts`).
	 */
	readonly journal: NoticeJournal;

	readonly board: NoticeBoard;
	readonly #ports: NoticesPorts;
	/** The notice a failure was drawn as, by the failure (`drew`). */
	readonly #drawnAs = new WeakMap<object, number>();

	constructor(ports: NoticesPorts) {
		this.#ports = ports;
		this.journal = ports.journal;
		this.board = new NoticeBoard({
			changed: () => {
				this.#changed();
			},
			journal: this.journal,
			...(ports.said === undefined ? {} : { said: ports.said }),
			copy: (text) => {
				electron.clipboard.writeText(text);
			},
		});
	}

	/**
	 * Say something to the person: an event, or a fact that stands until
	 * `resolve(key)`.
	 *
	 * With the pages closed (`lifecycle.ts`) there is nobody to draw a notice for:
	 * it is said on the log, and has the id of none.
	 */
	report(notice: BoardNotice): number {
		if (pagesClosed()) {
			console.log(
				`[devhub] quit: after DevHub closed its pages, not drawn: ${notice.key ?? "event"}: ${notice.detail ?? notice.summary}`,
			);
			return NOT_DRAWN;
		}
		return this.board.report(notice);
	}

	/**
	 * What the person's own act came to, where a notice is all of the answer:
	 * reported, and in front of them, whichever of DevHub's windows they did it
	 * in.
	 *
	 * A failure is told to a person who is in another app by then: there is
	 * something for them to do about it. What came about waits in the window.
	 */
	answer(notice: BoardNotice): void {
		this.#ports.comeForward(this.#failureAway(this.report(notice)));
	}

	/**
	 * A command or a key of the person's that did not run, answered. A failure
	 * main has drawn already, as a notice or at its subject (`AppError.reported`),
	 * is only brought in front of them. `more` offers 「再試行」, but not under a
	 * refusal: asked again, it is the same.
	 */
	answerFailure(
		failure: unknown,
		what: string,
		more: Pick<NoticeMore, "retry"> = {},
	): void {
		const notice = commandFailure(failure, what, more);
		if (!alreadyReported(failure)) this.answer(notice);
		else {
			const id = this.drawnAs(failure);
			this.#ports.comeForward(
				id === undefined
					? awayWords(handedOut.masked(notice))
					: this.#failureAway(id),
			);
		}
	}

	/** `failure`, which goes on to whoever asked, is drawn: as the notice `id`. */
	drew(failure: object, id: number): void {
		this.#drawnAs.set(failure, id);
	}

	drawnAs(failure: unknown): number | undefined {
		return typeof failure === "object" && failure !== null
			? this.#drawnAs.get(failure)
			: undefined;
	}

	/**
	 * The failure reported as `id`, for the system to tell: as the board has it,
	 * masked. It leaves the screen when its time is up, so the press puts it back.
	 */
	#failureAway(id: number): AwayWords | undefined {
		const said = this.board.history().find((one) => one.id === id);
		return (
			said &&
			awayWords(said, () => {
				this.board.again(id);
			})
		);
	}

	resolve(key: string): void {
		this.board.resolve(key);
	}

	withdraw(key: string): void {
		this.board.withdraw(key);
	}

	standing(source: string, notices: readonly FactNotice[]): void {
		this.board.standing(source, notices);
	}

	/**
	 * A condition another module says in its own words (`said`; none once it no
	 * longer holds): standing under `key` as the sentence given here, in the
	 * person's terms. The module's words are its technical detail.
	 */
	stands(key: string, said: string | undefined, notice: BoardNotice): void {
		if (said === undefined) this.resolve(key);
		else this.report({ key, ...notice, technical: said });
	}

	/**
	 * What a `.catch` on work nobody awaits says: the failure of `what`, unless
	 * main has drawn it already (`AppError.reported`).
	 */
	sayFailure(what: string, more?: NoticeMore): (error: unknown) => void {
		return (error) => {
			const failure = errorWire(error, what);
			if (failure.reported !== true) this.report(noticeOf(failure, more));
		};
	}

	/** A failure nothing caught (`mainFailureRoot.ts`). */
	raiseUnhandled(reason: unknown): void {
		this.sayFailure("DevHub のバックグラウンド処理")(reason);
	}

	/**
	 * What came from outside DevHub and could not be opened: Finder hands over a
	 * path and stops listening, so it has no answer but this.
	 */
	noteFailure(error: unknown): void {
		this.sayFailure("DevHub に渡されたものを開く処理")(error);
	}

	fileSaid(said: FileSaid | undefined): void {
		if (said !== undefined) this.report(said);
	}

	/** One send a turn, and the bell's count with it. */
	#pending = false;
	#unreadSaid = 0;

	#changed(): void {
		if (this.#pending) return;
		this.#pending = true;
		queueMicrotask(() => {
			this.#pending = false;
			changed(NOTICE_CALLS.onNotices);
			const unread = this.board.unread();
			if (unread === this.#unreadSaid) return;
			this.#unreadSaid = unread;
			if (!pagesClosed()) this.#ports.unreadChanged();
		});
	}
}

/** Nothing for what is no failure. */
function awayWords(said: Wording, open?: () => void): AwayWords | undefined {
	if (noticeLevelOf(said) !== "error") return undefined;
	return {
		body: drawnText(said),
		...(open === undefined ? {} : { open }),
	};
}

/** For a condition a setting is the cause of. */
export const openSettingsAction: BoardAction = {
	label: "設定を開く",
	run: () => {
		openSettingsWindow();
	},
};

/** For a microphone the system keeps from DevHub. */
const openMicrophoneAction: BoardAction = {
	label: MICROPHONE_LABEL,
	run: () => openOutside(MICROPHONE_SETTINGS_URL, MICROPHONE_LABEL),
};

/** To where Settings lists what DevHub does not use. */
const openAdvancedAction: BoardAction = {
	label: `設定の「${SETTINGS_SECTION_NAMES.Advanced}」を開く`,
	run: () => {
		openSettingsWindow("Advanced");
	},
};

/**
 * The entries of the settings file DevHub runs without, as its one notice
 * (`key`).
 */
export function settingsLeftOut(
	key: string,
	leftOut: readonly ConfigDiagnostic[],
): BoardNotice {
	return {
		key,
		...leftOutNotice(SETTINGS_FILE_NAME, leftOut),
		once: JSON.stringify(leftOut),
		actions: [openAdvancedAction],
	};
}

/**
 * A settings file left at a name DevHub no longer reads (`retiredConfigFiles`):
 * what is in it does nothing, which only the person can put right.
 */
export function settingsFileUnread(path: string): FactNotice {
	return {
		key: `settings-file-unread:${path}`,
		kind: "settings-file-unread",
		level: "info",
		summary: `${basename(path)} を読んでいません。`,
		detail: `${path} は、${NAMED_BEFORE.message}`,
		once: path,
		actions: [openAdvancedAction],
	};
}

export interface NoticeMore {
	/** What it stands under, until `resolve(key)`. */
	readonly key?: string;
	readonly kind?: string;
	readonly actions?: readonly BoardAction[];
	/** `retryAction`. */
	readonly retry?: () => unknown;
}

export const noticeAbout = (
	code: AppErrorCode,
	detail: string,
	more?: NoticeMore,
): BoardNotice => noticeOf(withDetail(errorWireAt(code), detail), more);

/**
 * A failure in DevHub's own words, as a notice. Its own answer (trying again)
 * is the last button.
 */
export function noticeOf(error: AppError, more: NoticeMore = {}): BoardNotice {
	const offered: BoardAction[] = error.actions.map((action) =>
		action === "open_settings" ? openSettingsAction : openMicrophoneAction,
	);
	return {
		...(more.key === undefined ? {} : { key: more.key }),
		...(more.kind === undefined ? {} : { kind: more.kind }),
		...drawnFailure(error),
		actions: [
			...offered,
			...(more.actions ?? []),
			...(more.retry === undefined ? [] : [retryAction(more.retry)]),
		],
	};
}

/**
 * A command that did not run, as its notice. `what` (a noun) names it: of a
 * refusal (the broker's too: no such command, with the ones there are) what
 * cannot be done, over its own sentence; of anything else what did not come
 * about.
 */
export function commandFailure(
	failure: unknown,
	what: string,
	more?: Pick<NoticeMore, "retry">,
): BoardNotice {
	const refused = isRefused(failure) ? new Refusal(failure.message) : failure;
	return refused instanceof Refusal
		? noticeOf(withSummary(errorWire(refused), `${what}はできません。`))
		: noticeOf(errorWire(refused, what), more);
}
