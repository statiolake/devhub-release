/**
 * macOS's privacy refusals of DevHub's own file accesses, said in the
 * notification center (`docs/mac-privacy.md`).
 *
 * Every file access of DevHub's on the person's behalf that can reach a
 * guarded place (the Editor, the file tree, a drop's copy, the workspace
 * picker's walk, the built-in browser's local file) hands its failure here
 * with what it was doing (`saw`), whatever else it does with it: the
 * operation still says its own failure where it says it, and this adds the
 * cause. Which failure is a refusal is decided in one place
 * (`model/macPrivacy.ts`); this keeps one notice per place for as long as
 * it is refused (its key: a refusal said again updates it in place), with
 * the button that opens the pane in System Settings, and closes it once
 * DevHub can read the place again: looked at when DevHub comes back to the
 * front (`recheck`), which is where the person comes from after turning
 * the switch on.
 *
 * Before the app can draw a notice, what was seen is held and said the
 * moment it can (`attach`).
 */

import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import {
	isOperationNotPermitted,
	OPEN_PRIVACY_SETTINGS_LABEL,
	privacyNoticeKey,
	privacyNoticeWords,
	privacyRefusal,
	type PrivacyFeature,
	type PrivacyRefusal,
} from "../../model/macPrivacy.js";
import { type PrivacyPane } from "../../model/privacyPanes.js";
import { failureText } from "../../model/failure.js";
import type { BoardNotice } from "./noticeBoard.js";

/** Whether listing `place` is refused with EPERM now: the look both ways. */
async function refused(place: string): Promise<boolean> {
	try {
		await readdir(place);
		return false;
	} catch (error: unknown) {
		return isOperationNotPermitted(error);
	}
}

/** What the notices need of the app: the board, and the pane's command. */
export interface PrivacyBoard {
	report(notice: BoardNotice): void;
	resolve(key: string): void;
	/** Run the command that opens `pane` in System Settings. */
	openPane(pane: PrivacyPane): void;
}

interface Seen {
	readonly refusal: PrivacyRefusal;
	readonly feature: PrivacyFeature;
	readonly technical: string;
}

export class PrivacyRefusals {
	#board: PrivacyBoard | undefined;
	readonly #early: Seen[] = [];
	/** The places refused and not yet seen readable, by key. */
	readonly #standing = new Map<string, PrivacyRefusal>();
	#checking = false;

	constructor(
		private readonly where: {
			readonly platform: string;
			readonly home: () => string;
		} = { platform: process.platform, home: homedir },
	) {}

	/** Say every refusal from now on on `board` (and those before, at once). */
	attach(board: PrivacyBoard): void {
		this.#board = board;
		for (const one of this.#early.splice(0)) this.#say(one);
	}

	/**
	 * A failure of `feature`'s file access (at `path`, when the failure
	 * names no path of its own): said when it is a privacy refusal, and
	 * nothing otherwise. Only for accesses on this Mac: a Workspace's files
	 * on another machine are that machine's.
	 */
	saw(feature: PrivacyFeature, failure: unknown, path?: string): void {
		const refusal = privacyRefusal(failure, {
			platform: this.where.platform,
			home: this.where.home(),
			...(path === undefined ? {} : { path }),
		});
		if (refusal === undefined) return;
		const seen: Seen = {
			refusal,
			feature,
			technical: `${path ?? refusal.place}: ${typeof failure === "string" ? failure : failureText(failure)}`,
		};
		void this.#confirm(seen);
	}

	/**
	 * Said only once the place itself is seen refused: a place DevHub can
	 * list is allowed, and the EPERM had another cause (a locked file),
	 * which the operation's own failure says. The same look as `recheck`'s,
	 * so a notice it would close is never raised.
	 */
	async #confirm(seen: Seen): Promise<void> {
		if (!this.#standing.has(privacyNoticeKey(seen.refusal))) {
			if (!(await refused(seen.refusal.place))) return;
		}
		if (this.#board === undefined) this.#early.push(seen);
		else this.#say(seen);
	}

	/**
	 * Look again at each place refused: one DevHub can list now is allowed,
	 * and its notice closes (and one gone, a volume unplugged, is no
	 * refusal any more). One still refused stays as it is.
	 */
	async recheck(): Promise<void> {
		if (this.#checking || this.#standing.size === 0) return;
		this.#checking = true;
		try {
			for (const [key, refusal] of [...this.#standing]) {
				// Still refused: the notice already says so.
				if (await refused(refusal.place)) continue;
				this.#standing.delete(key);
				this.#board?.resolve(key);
			}
		} finally {
			this.#checking = false;
		}
	}

	#say({ refusal, feature, technical }: Seen): void {
		const board = this.#board;
		if (board === undefined) return;
		const key = privacyNoticeKey(refusal);
		this.#standing.set(key, refusal);
		board.report({
			key,
			...privacyNoticeWords(refusal, feature),
			technical,
			actions: [
				{
					label: OPEN_PRIVACY_SETTINGS_LABEL,
					// A fact: pressing it closes nothing, the notice stands
					// until the place can be read (`recheck`).
					run: () => {
						board.openPane(refusal.pane);
					},
				},
			],
		});
	}
}

/** The one: every file access of DevHub's hands its failures to it. */
export const privacyRefusals = new PrivacyRefusals();
