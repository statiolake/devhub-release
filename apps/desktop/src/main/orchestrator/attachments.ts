/**
 * Screenshots handed to an escalation (`--attach PATH[=CAPTION]`), from the
 * machine the `devhub` command runs on (docs/orchestrator.md, "Pictures").
 */

import { megabytes } from "../../model/amounts.js";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
	pointReferences,
	sharedNames,
	pictureNamesBeside,
	unreferencedAttachments,
} from "../../model/escalationVisuals.js";
import { unreferencedRefusal } from "./escalationRefusals.js";
import { Refusal } from "../../model/refusal.js";
import {
	notAPicture,
	pictureFileName,
	pictureKindOf,
} from "../../model/pictures.js";
import { lineProblem } from "../../model/textLimits.js";

/** A file and a command's files, at most. */
export const MAX_FILE = 10 * 1024 * 1024;
export const MAX_TOTAL = 25 * 1024 * 1024;

/** How long a caption may be. */
export const CAPTION_LIMIT = 300;

export class AttachmentError extends Refusal {
	override readonly name = "AttachmentError";
}

/** One picture, its bytes in hand. */
export interface AttachmentFile {
	readonly name: string;
	readonly bytes: Uint8Array;
	readonly caption?: string;
}

/** A caption: one line, trimmed, within the limit. */
export function checkCaption(caption: string | undefined): string | undefined {
	const trimmed = caption?.trim();
	if (trimmed === undefined || trimmed === "") return undefined;
	const problem = lineProblem("キャプション", trimmed, CAPTION_LIMIT);
	if (problem !== undefined) throw new AttachmentError(problem);
	return trimmed;
}

/**
 * Refuse what is not a picture the board can draw, or too large: each file,
 * then all of them together.
 */
export function checkAttachments(files: readonly AttachmentFile[]): void {
	let total = 0;
	for (const file of files) {
		if (pictureKindOf(file.bytes) === undefined)
			throw new AttachmentError(
				`${notAPicture(file.name)}ログや差分は本文にコードブロックで書いてください。`,
			);
		if (file.bytes.length > MAX_FILE)
			throw new AttachmentError(
				`${file.name} は ${megabytes(file.bytes.length)} です。添付は 1 つ ${megabytes(MAX_FILE)} までです。`,
			);
		total += file.bytes.length;
	}
	if (total > MAX_TOTAL)
		throw new AttachmentError(
			`添付が合わせて ${megabytes(total)} あります。1 回のコマンドで送れるのは ${megabytes(MAX_TOTAL)} までです。`,
		);
}

/**
 * Both refusals (a file the body does not name, a name two share) come before
 * anything is written.
 */
export function placeEscalationAttachments(
	markdown: string,
	folder: string,
	files: readonly AttachmentFile[],
): string {
	if (files.length === 0) return markdown;
	checkAttachments(files);
	for (const file of files) checkCaption(file.caption);
	/** What the body calls each by. */
	const names = files.map((file) => basename(file.name));
	const unplaced = unreferencedAttachments(markdown, [...new Set(names)]);
	if (unplaced.length > 0)
		throw new AttachmentError(unreferencedRefusal(unplaced));
	const shared = sharedNames(names);
	if (shared.length > 0)
		throw new AttachmentError(
			`${shared.join("、")} は複数の添付の名前です。本文に置くには別々の名前にしてください。`,
		);
	mkdirSync(folder, { recursive: true });
	const nameFor = pictureNamesBeside(readdirSync(folder));
	const copies = files.map((file, index) => {
		const name = names[index]!;
		const safe = pictureFileName(name, pictureKindOf(file.bytes)!);
		const to = nameFor(`a${String(index + 1)}-${safe}`);
		const caption = checkCaption(file.caption);
		return {
			file,
			name,
			path: join(folder, to),
			...(caption === undefined ? {} : { alt: caption }),
		};
	});
	const body = pointReferences(markdown, copies);
	for (const one of copies) writeFileSync(one.path, one.file.bytes);
	return body;
}
