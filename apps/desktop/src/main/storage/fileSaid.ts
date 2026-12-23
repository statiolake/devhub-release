/**
 * What became of a file of DevHub's own, in the words the person is told it
 * in: one that does not read, one that cannot be opened, one that could not
 * be written. The one place these sentences are made, whichever file it is.
 *
 * Each says its own cause where it is read first, the summary; then where the
 * file is and what goes on without it, or what to do where there is something
 * to do. The program's own words are `technical`.
 */

import { basename } from "node:path";
import { failureText, plainReason, writeAdvice } from "../../model/failure.js";
import type { Wording } from "../../model/notice.js";
import { Refusal } from "../../model/refusal.js";

/** The words of what became of a file (`Notices.fileSaid`): what goes on without it is always among them. */
export interface FileSaid extends Wording {
	readonly detail: string;
}

/** Of an error's words: what is the program's own beside `plain`. */
function own(path: string, said: string): { readonly technical: string } {
	return { technical: `${path}: ${said}` };
}

/** That DevHub's record at `path` does not read, for `why`. */
export function recordUnread(path: string, why: string): string {
	return `DevHub の記録 ${basename(path)} を読めませんでした（${why}）。`;
}

/**
 * The file at `path` does not read, for `why` (`whyUnread`), and was moved to
 * `aside`. `lost`: what goes on without it ("the API periods start empty").
 */
export function unreadFile(
	path: string,
	why: string,
	aside: string,
	lost: string,
): FileSaid {
	return {
		summary: recordUnread(path, why),
		detail: `元のファイルは ${aside} に移し、${lost}。DevHub はこのまま使えます。`,
	};
}

/**
 * `records` of the file at `path` have a number that is none, or another's:
 * each is left out of what goes on, the rest read. `copy`: where the file is
 * kept as it was, them in it.
 */
export function recordsUnread(
	path: string,
	records: readonly string[],
	copy: string,
): FileSaid {
	return {
		summary: `DevHub の記録 ${basename(path)} のうち ${String(records.length)} 件を読めませんでした（番号が正しくありません）。`,
		detail: `読めなかったもの: ${records.join("、")}。残りはすべて読めていて、DevHub はこのまま使えます。元のファイルの写しは ${copy} に残します。`,
	};
}

/** What becomes of a file DevHub goes on without and leaves where it is (`leaveAsItIs`). */
const leftThere = (path: string): string =>
	`元のファイルは ${path} にそのまま残し、この DevHub での変更は保存しません。`;

/** That a newer DevHub wrote the record at `path`. */
export function recordNewer(path: string): string {
	return `DevHub の記録 ${basename(path)} は、この DevHub より新しい DevHub が書いたものなので読めません。`;
}

/** What to do about it, whichever file it is. */
export const NEWER_ADVICE = `その DevHub に更新して起動すると、続きから使えます。この DevHub で空から始めるときは、このファイルを別の場所へ移してから起動し直してください。`;

/** A newer DevHub wrote the file at `path` (`why`): it stays where it is, untouched. `lost`: what goes on without it. */
export function newerFile(path: string, why: string, lost: string): FileSaid {
	return {
		summary: recordNewer(path),
		detail: `${lost}。${leftThere(path)}${NEWER_ADVICE}`,
		...own(path, why),
	};
}

/** Two things to say of one file, in one notice; either may be nothing. */
export function bothSaid(
	first: FileSaid | undefined,
	then: FileSaid | undefined,
): FileSaid | undefined {
	if (first === undefined || then === undefined) return first ?? then;
	const technical = [first, then].flatMap((one) => one.technical ?? []);
	return {
		summary: first.summary,
		detail: `${first.detail}${then.summary}${then.detail}`,
		...(technical.length === 0 ? {} : { technical: technical.join("\n") }),
	};
}

const unopened = (path: string, said: string): string => {
	const plain = plainReason(said);
	return `DevHub の記録 ${basename(path)} を開けませんでした${plain === said ? "" : `（${plain}）`}。`;
};

/**
 * The file at `path` is there and could not be opened, and its reader has
 * nothing to go on with: what is in it is not known, and an empty one written
 * over it would lose it. `cause`: what opening it failed with.
 */
export class FileUnopened extends Refusal {
	constructor(
		path: string,
		override readonly cause: unknown,
	) {
		const said = failureText(cause);
		super(
			`${path} was not opened: ${said}`,
			`${unopened(path, said)}中身が分からないまま進めると元の内容を失うため、ここで止めました。${path} を DevHub が読めるファイルに直すか、ほかの場所へ移してから、もう一度試してください。移すと、この記録は空から始まります。`,
			{ cause },
		);
		this.name = "FileUnopened";
	}
}

/** The same file, for a reader that goes on without it; it stays where it is. */
export function unopenedFile(
	path: string,
	error: unknown,
	lost: string,
): FileSaid {
	const cause = error instanceof FileUnopened ? error.cause : error;
	const said = failureText(cause);
	return {
		summary: unopened(path, said),
		detail: `${lost}。${leftThere(path)}`,
		...own(path, said),
	};
}

/** The file at `path` could not be written, for `why` (`whyUnwritten`). `next`: what becomes of what it lacks. */
export function unwrittenFile(
	path: string,
	why: string,
	next: string,
): FileSaid {
	const plain = plainReason(why);
	return {
		summary: `DevHub の記録 ${basename(path)} に書き込めませんでした${plain === why ? "" : `（${plain}）`}。`,
		detail: `${writeAdvice(why, `${path} とそのフォルダ`)}${next}`,
		...own(path, why),
	};
}
