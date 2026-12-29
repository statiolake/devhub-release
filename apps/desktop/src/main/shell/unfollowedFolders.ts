/**
 * The folders on this computer that DevHub shows and cannot follow
 * (`runtime/followedFolder.ts`), said as one notice for as long as there is
 * one: a computer that runs out of watches refuses many folders at once.
 * A checkout's git directory is said with the rows it keeps behind
 * (`repositoryStatus.ts`), in the same words for what to do.
 */

import { failureText } from "../../model/failure.js";
import { unfollowedWords } from "../../model/unfollowedWords.js";
import type { FollowFailed } from "../runtime/followedFolder.js";
import type { BoardNotice } from "./noticeBoard.js";
import { FILES_NAME } from "../../model/editorSession.js";

/** What of DevHub's shows the folder. */
const SHOWN_IN = {
	tree: FILES_NAME,
	file: "エディタ",
	settings: "設定ファイル",
} as const;
export type ShownIn = keyof typeof SHOWN_IN;

export const UNFOLLOWED_FOLDERS = "unfollowed_folders";

export interface UnfollowedBoard {
	report(notice: BoardNotice): void;
	resolve(key: string): void;
}

export class UnfollowedFolders {
	#board: UnfollowedBoard | undefined;
	readonly #standing = new Map<
		object,
		{ readonly on: ShownIn; readonly folder: string; readonly said: string }
	>();

	attach(board: UnfollowedBoard): void {
		this.#board = board;
		this.#tell();
	}

	/** Where whoever follows `folder` says that it cannot be, and that it is again. */
	of(on: ShownIn, folder: string): FollowFailed {
		const key = {};
		return (failure) => {
			if (failure === undefined) {
				if (!this.#standing.delete(key)) return;
			} else
				this.#standing.set(key, { on, folder, said: failureText(failure) });
			this.#tell();
		};
	}

	#tell(): void {
		const all = [...this.#standing.values()];
		const [first] = all;
		if (first === undefined) {
			this.#board?.resolve(UNFOLLOWED_FOLDERS);
			return;
		}
		const technical = [
			...new Set(
				all.map(
					({ folder, said }) => `DevHub could not watch ${folder}: ${said}`,
				),
			),
		].join("\n");
		this.#board?.report({
			key: UNFOLLOWED_FOLDERS,
			level: "info",
			summary:
				"DevHub の外で変更したファイルは、すぐには表示に反映されません。",
			detail: unfollowedWords({
				first: first.folder,
				count: new Set(all.map(({ folder }) => folder)).size,
				shownIn: [...new Set(all.map(({ on }) => SHOWN_IN[on]))].join("、"),
				technical,
				platform: process.platform,
			}),
			technical,
		});
	}
}

/** The one: every folder on this computer that DevHub shows is said by it. */
export const unfollowedFolders = new UnfollowedFolders();
