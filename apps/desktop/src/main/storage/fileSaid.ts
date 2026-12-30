/**
 * What became of a file of DevHub's own, in the words the person is told it in:
 * one that does not read, one that cannot be opened, one that could not be
 * written. The one place these sentences are made, whichever file it is.
 *
 * `lost`, in each: what goes on without the file, as `WhenUnread` has it.
 */

import { basename, join } from "node:path";
import { NEWER_WROTE } from "../../model/stateReading.js";
import type { UnreadRecord } from "../../model/tasksFile.js";
import {
	failureText,
	plainReason,
	writeAdvice,
	technicalOf,
} from "../../model/failure.js";
import type { Wording } from "../../model/notice.js";
import { Refusal } from "../../model/refusal.js";

/** What goes on without the file is always in `detail`. */
export interface FileSaid extends Wording {
	readonly detail: string;
}

function own(path: string, said: string): { readonly technical: string } {
	return { technical: `${path}: ${said}` };
}

export function recordUnread(path: string, why: string): string {
	return `DevHub の記録 ${basename(path)} を読めませんでした（${why}）。`;
}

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

/** The file at `path` is not there, though what it was kept with is. */
export function goneFile(path: string, lost: string): FileSaid {
	return {
		summary: `DevHub の記録 ${basename(path)} が見つかりませんでした。`,
		detail: `${lost}。DevHub はこのまま使えます。`,
	};
}

/**
 * `records` do not read (`whys`, in the program's words), or have another's
 * number. `copy`: where the file is kept as it was, them in it.
 */
export function recordsUnread(
	path: string,
	records: readonly string[],
	copy: string,
	whys: readonly string[] = [],
): FileSaid {
	return {
		...(whys.length === 0 ? {} : own(path, whys.join("\n"))),
		summary: `DevHub の記録 ${basename(path)} のうち ${String(records.length)} 件を読めませんでした。`,
		detail: `読めなかったもの: ${records.join("、")}。残りはすべて読めていて、DevHub はこのまま使えます。元のファイルの写しは ${copy} に残します。`,
	};
}

/** The button that lets go of what did not read (`TaskStore.letGoUnread`). */
export const LET_GO_UNREAD = "残すのをやめる";

/**
 * What the tasks file goes on with that did not read (`TasksFile.unread`), in
 * `folder`; undefined when there is none.
 */
export function unreadSaid(
	folder: string,
	unread: readonly UnreadRecord[],
): FileSaid | undefined {
	const wholes = unread
		.filter((one) => one.record === undefined)
		.map((one) =>
			unreadFile(
				join(folder, one.file),
				one.shown,
				one.copy,
				"Orchestrator のボードはその内容なしで始めました",
			),
		);
	const parts = unread.filter((one) => one.record !== undefined);
	const said = [
		...wholes,
		...[...new Set(parts.map((one) => one.copy))].map((copy) => {
			const of = parts.filter((one) => one.copy === copy);
			return recordsUnread(
				join(folder, of[0]!.file),
				of.map((one) => one.shown),
				copy,
			);
		}),
	].reduce<FileSaid | undefined>(bothSaid, undefined);
	return (
		said && {
			...said,
			detail: `${said.detail}読めなかったものが使っていたかもしれないので、タスクの添付ファイルのフォルダと、終わった作業のワークスペースやワークツリーは、片付けずに残しています。写しを確かめて、もう要らなければ「${LET_GO_UNREAD}」を押してください。押すまで、起動のたびにここでお知らせします。`,
		}
	);
}

const leftThere = (path: string): string =>
	`元のファイルは ${path} にそのまま残し、この DevHub での変更は保存しません。`;

export function recordNewer(path: string): string {
	return `DevHub の記録 ${basename(path)} は、${NEWER_WROTE}ものなので読めません。`;
}

export const START_THE_NEWER =
	"その DevHub に更新して起動すると、続きから使えます。";

export const NEWER_ADVICE = `${START_THE_NEWER}この DevHub で空から始めるときは、このファイルを別の場所へ移してから起動し直してください。`;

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
	return {
		summary: first.summary,
		detail: `${first.detail}${then.summary}${then.detail}`,
		...technicalOf([first.technical, then.technical]),
	};
}

/** Nothing where DevHub has no words of its own for it. */
const plainAside = (said: string): string => {
	const plain = plainReason(said);
	return plain === said ? "" : `（${plain}）`;
};

const unopened = (path: string, said: string): string => {
	return `DevHub の記録 ${basename(path)} を開けませんでした${plainAside(said)}。`;
};

/**
 * For a reader that has nothing to go on with (`docs/state-files.md`,
 * "Reading").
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

/** For a reader that goes on without the file. */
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

/**
 * `why`: as `whyUnwritten` has it. `next`: what becomes of what the file lacks.
 */
export function unwrittenFile(
	path: string,
	why: string,
	next: string,
): FileSaid {
	return {
		summary: `DevHub の記録 ${basename(path)} に書き込めませんでした${plainAside(why)}。`,
		detail: `${writeAdvice(why, `${path} とそのフォルダ`)}${next}`,
		...own(path, why),
	};
}
