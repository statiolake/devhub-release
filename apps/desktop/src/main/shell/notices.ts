/**
 * What main says to the person, whatever said it: a loop, a request, a page's
 * own failure, the orchestrator (docs/window-and-pages.md, "Failures go one
 * way").
 *
 * `Notices` is the one entry: it owns the board (`noticeBoard.ts`: what is on
 * screen, what is in the history, the rules of both) and the journal of what
 * went up and came down. `noticeOf` is a failure in DevHub's own words as the
 * notice it is said with.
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
	drawnFailure,
	errorWire,
	NamedFailure,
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
	/** How many are unread has moved: the bell's count, in every snapshot. */
	readonly unreadChanged: () => void;
	/**
	 * The window that draws them comes to the front (`ShellWindow.comeForward`).
	 * `away`: what a person who is in another app is told instead.
	 */
	readonly comeForward: ShellWindow["comeForward"];
}

/** What `report` gives for what is not drawn: the board's ids begin at 1. */
const NOT_DRAWN = 0;

export class Notices {
	/**
	 * Every notice this process publishes, written down once.
	 *
	 * Here rather than inside each raising site because the question it answers
	 * — "did this go up and down a hundred times, and who kept raising it" —
	 * is about the *sequence* of notices and no single site can see one. See
	 * `diagnostics/notices.ts`.
	 */
	readonly journal: NoticeJournal;

	/**
	 * Every notice DevHub raises, and the notification history: main's, the
	 * one list (`noticeBoard.ts`). The `toasts` page draws what is on screen
	 * from it, and the bell counts what is unread in it.
	 */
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
	 * Say something to the person: a failure, or a fact that stands until
	 * `resolve(key)` (see `noticeBoard.ts` for the rules). Every notice main
	 * raises is raised here, whatever raised it: a loop, a request, a page's
	 * own failure (`raiseFailure`), the orchestrator.
	 *
	 * With the pages closed (`lifecycle.ts`) there is nobody to draw a
	 * notice for: what failed is said on the log, as what it is, work that was
	 * in flight on the runtimes the shutdown is letting go of. It is no
	 * notice, and has the id of none.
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
	 * reported, and in front of them, whichever of DevHub's windows they did
	 * it in. `report` never is: nobody asked for what it says just now.
	 *
	 * A failure is told to a person who is in another app by then: there is
	 * something for them to do about it. What came about waits in the window.
	 */
	answer(notice: BoardNotice): void {
		this.#ports.comeForward(this.#failureAway(this.report(notice)));
	}

	/**
	 * A command or a key of the person's that did not run (`commandFailure`),
	 * answered (`answer`). A failure main has drawn already, as a notice or at
	 * its subject (`AppError.reported`), is not drawn a second time: only
	 * brought in front of them. `more` offers 「再試行」, but not under a
	 * refusal: asked again, it is the same.
	 */
	answerFailure(
		failure: unknown,
		what: string,
		more: Pick<NoticeMore, "retry"> = {},
	): void {
		const notice = commandFailure(failure, what, more);
		if (!(failure instanceof NamedFailure) || failure.wire.reported !== true)
			this.answer(notice);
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

	/** The notice `failure` was drawn as, if it was one. */
	drawnAs(failure: unknown): number | undefined {
		return typeof failure === "object" && failure !== null
			? this.#drawnAs.get(failure)
			: undefined;
	}

	/**
	 * The failure reported as `id`, for the system to tell: as the board has
	 * it, masked (`secrets/handedOut.ts`). It leaves the screen when its time is
	 * up, so the press puts it back.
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

	/** What was reported under `key` no longer holds. */
	resolve(key: string): void {
		this.board.resolve(key);
	}

	/** A standing note taken down while its cause stands (`noticeBoard.ts`, rule 10). */
	withdraw(key: string): void {
		this.board.withdraw(key);
	}

	/** The facts `source` says hold now, its whole set (`noticeBoard.ts`, rule 11). */
	standing(source: string, notices: readonly FactNotice[]): void {
		this.board.standing(source, notices);
	}

	/**
	 * A condition another module says in its own words (`said`; none once it
	 * no longer holds): standing under `key` as the sentence given here, in
	 * the person's terms. The module's words are the program's: the technical
	 * detail (`noticeBoard.ts`, rule 7).
	 */
	stands(key: string, said: string | undefined, notice: BoardNotice): void {
		if (said === undefined) this.resolve(key);
		else this.report({ key, ...notice, technical: said });
	}

	/**
	 * What a `.catch` on work nobody awaits says: the failure of `what`, on
	 * the toast. Never dropped, never only on the log. One main has drawn
	 * already (`AppError.reported`) is not drawn a second time.
	 */
	sayFailure(what: string, more?: NoticeMore): (error: unknown) => void {
		return (error) => {
			const failure = errorWire(error, what);
			if (failure.reported !== true) this.report(noticeOf(failure, more));
		};
	}

	/**
	 * The main process's root boundary: a failure nothing caught.
	 *
	 * Reported like any other failure, because to the person there is no
	 * difference — something DevHub was doing did not happen. What makes it
	 * worth a door of its own is that until there was one, main's unhandled
	 * rejections went to a stderr warning and nowhere else. See
	 * `mainFailureRoot.ts`.
	 */
	raiseUnhandled(reason: unknown): void {
		this.sayFailure("DevHub のバックグラウンド処理")(reason);
	}

	/**
	 * A request that came from outside DevHub and failed, said out loud.
	 *
	 * The `devhub` command has a terminal to be refused in, and the App Shell
	 * page has the request it made. Finder has neither: it hands DevHub a path
	 * and stops listening. So the failure has nowhere to go but the one place
	 * DevHub shows failures that belong to the application rather than to a
	 * workspace or an Agent — the same `report` every other rootless
	 * failure ends at. Without it, "Open With ▸ DevHub" on a file DevHub cannot
	 * open does nothing at all, and nothing is the one report nobody can act on.
	 */
	noteFailure(error: unknown): void {
		this.sayFailure("DevHub に渡されたものを開く処理")(error);
	}

	/**
	 * What became of a file of DevHub's own that did not read, or could not be
	 * written, in the words made for it (`storage/fileSaid.ts`); none, and
	 * nothing is said.
	 */
	fileSaid(said: FileSaid | undefined): void {
		if (said !== undefined) this.report(said);
	}

	/** Coalesced into one send a turn, and the bell's count with it. */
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

/** A failure's words for the system to tell; nothing for what is no failure. */
function awayWords(said: Wording, open?: () => void): AwayWords | undefined {
	if (noticeLevelOf(said) !== "error") return undefined;
	return {
		body: drawnText(said),
		...(open === undefined ? {} : { open }),
	};
}

/** 「設定を開く」, for a condition a setting is the cause of. */
export const openSettingsAction: BoardAction = {
	label: "設定を開く",
	run: () => {
		openSettingsWindow();
	},
};

/** 「マイクの設定を開く」, for a microphone the system keeps from DevHub. */
const openMicrophoneAction: BoardAction = {
	label: MICROPHONE_LABEL,
	run: () => openOutside(MICROPHONE_SETTINGS_URL, MICROPHONE_LABEL),
};

/** To Settings' page of what no other has, where what DevHub does not use is listed. */
const openAdvancedAction: BoardAction = {
	label: `設定の「${SETTINGS_SECTION_NAMES.Advanced}」を開く`,
	run: () => {
		openSettingsWindow("Advanced");
	},
};

/**
 * The entries of the settings file DevHub runs without (`leftOut`), as the
 * Settings window says it (`leftOutNotice`), with the way to where they are
 * listed. `key` is the settings file's one notice.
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
 * what is in it does nothing, which only the person can put right. Settings
 * lists it (`SETTINGS_SECTION_NAMES.Advanced`).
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

/** What a notice of a failure has besides the failure's words. */
export interface NoticeMore {
	/** What it stands under, until `resolve(key)`. */
	readonly key?: string;
	/** `BoardNotice.kind`. */
	readonly kind?: string;
	readonly actions?: readonly BoardAction[];
	/** The failed operation, run again by 「再試行」 (`retryAction`). */
	readonly retry?: () => unknown;
}

/** The notice of `code`, with `detail` as what there is to know of it. */
export const noticeAbout = (
	code: AppErrorCode,
	detail: string,
	more?: NoticeMore,
): BoardNotice => noticeOf(withDetail(errorWireAt(code), detail), more);

/**
 * A failure in DevHub's own words (`AppError`), as a notice: what the
 * person is given of it (`drawnFailure`), and the buttons. The notice's own answer (trying
 * again) is the last button.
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
 * A command that did not run, as its notice: what answers the line or the key
 * the person just gave. `what` (a noun) names it: of a refusal (the broker's
 * too: no such command, with the ones there are) what cannot be done, over
 * its own sentence; of anything else what did not come about.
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
