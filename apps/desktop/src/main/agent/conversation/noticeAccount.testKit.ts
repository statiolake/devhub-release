/**
 * What a transcript notice is about, for a test to tell one case from
 * another: the program's own account of it (the first paragraph of the
 * notice's `detail`, which the adapter also logs), or, for a notice with no
 * detail, its sentence. The sentences themselves are pinned in
 * `model/noticeWords.test.ts`.
 */
export function noticeAccount(notice: {
	readonly text: string;
	readonly detail: string | undefined;
}): string {
	return notice.detail?.split("\n\n")[0] ?? notice.text;
}
