/**
 * macOS's privacy refusals of DevHub's own file accesses, said in the
 * notification center (`docs/mac-privacy.md`). Before the app can draw a
 * notice, what was seen is held and said the moment it can (`attach`).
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
import type { NoticeBoard } from "./noticeBoard.js";

async function refused(place: string): Promise<boolean> {
	try {
		await readdir(place);
		return false;
	} catch (error: unknown) {
		return isOperationNotPermitted(error);
	}
}

export interface PrivacyBoard extends Pick<NoticeBoard, "report" | "resolve"> {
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

	attach(board: PrivacyBoard): void {
		this.#board = board;
		for (const one of this.#early.splice(0)) this.#say(one);
	}

	/**
	 * `path`, when the failure names no path of its own. Only for accesses on this
	 * Mac: a Workspace's files on another machine are that machine's.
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
	 * Said only once the place itself is seen refused (`docs/mac-privacy.md`).
	 * The same look as `recheck`'s, so a notice it would close is never raised.
	 */
	async #confirm(seen: Seen): Promise<void> {
		if (!this.#standing.has(privacyNoticeKey(seen.refusal))) {
			if (!(await refused(seen.refusal.place))) return;
		}
		if (this.#board === undefined) this.#early.push(seen);
		else this.#say(seen);
	}

	/** A place that is gone (a volume unplugged) is no refusal any more. */
	async recheck(): Promise<void> {
		if (this.#checking || this.#standing.size === 0) return;
		this.#checking = true;
		try {
			for (const [key, refusal] of [...this.#standing]) {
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
					// Pressing it closes nothing: the notice stands until the place can be
					// read.
					run: () => {
						board.openPane(refusal.pane);
					},
				},
			],
		});
	}
}

export const privacyRefusals = new PrivacyRefusals();
