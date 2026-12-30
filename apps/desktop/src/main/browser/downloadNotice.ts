/**
 * What the person is told when a download ends: one of theirs, or an Agent's
 * saved without asking them (`docs/browser.md`, "Files: downloads and
 * uploads"). Pure, so the words are tested without a window.
 */

import type { DownloadEnd } from "../../model/browserStates.js";
import { basename } from "node:path";
import { grantLabel } from "../../model/grants.js";
import type { BoardNotice } from "../shell/noticeBoard.js";

/** What breaks a download off, as far as DevHub can tell. */
export const WHY_INTERRUPTED = "接続かディスクが止めた";

export interface DownloadNoticeActs {
	open(path: string): unknown;
	reveal(path: string): unknown;
}

export function downloadNotice(
	download: {
		readonly path: string;
		readonly state: DownloadEnd;
		/** The Agent whose page downloaded it without the person being asked. */
		readonly by?: string;
	},
	acts: DownloadNoticeActs,
): BoardNotice {
	const name = basename(download.path);
	const reveal = {
		label: "フォルダに表示",
		run: () => acts.reveal(download.path),
	};
	const by =
		download.by === undefined
			? ""
			: `${download.by} のページが、あなたに聞かずに（「${grantLabel("receive_files")}」）`;
	if (download.state === "completed")
		return {
			level: "info",
			summary: `${by}${name} をダウンロードしました。`,
			detail: `保存先: ${download.path}`,
			actions: [{ label: "開く", run: () => acts.open(download.path) }, reveal],
		};
	return {
		level: "error",
		summary: `${by}${name} のダウンロードが途中で止まりました。`,
		detail: `${WHY_INTERRUPTED}ため、${download.path} は不完全です。ページからもう一度ダウンロードしてください。`,
		technical: download.path,
		actions: [reveal],
	};
}
