/**
 * Screenshots handed to an escalation, from wherever they were taken.
 *
 * `--attach PATH[=CAPTION]` (`escalation new`) names files on the machine
 * the `devhub` command runs on — an SSH host as often as this Mac. The
 * command reads them there and sends their bytes with the request (`cli/attach.go`, the `files`
 * round trip of `docs/devhub-cli.md`), so nothing here reads another
 * machine's disk.
 *
 * Each is copied into the escalation's own folder,
 * `<userData>/devhub/escalations/<id>/`, beside the pictures its body names
 * (`escalationFiles.ts`), when the escalation is raised or asked again, and
 * the entry's Markdown points at the copies where the body names each by its
 * file name (`![alt](shot.png)`), so the board draws them in place with the
 * thread's own renderer (and its lightbox), and `escalation show` shows
 * them. One the body does not place is refused (`model/escalationVisuals.ts`):
 * nothing is listed under the body.
 *
 * Pictures only (`model/pictures.ts`), told by their bytes, at most
 * `MAX_FILE` each and `MAX_TOTAL` for one command.
 */

import { megabytes } from "../../model/amounts.js";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
	pointReferences,
	sharedNames,
	unreferencedAttachments,
} from "../../model/escalationVisuals.js";
import { unreferencedRefusal } from "./escalationRefusals.js";
import { Refusal } from "../../model/refusal.js";
import {
	notAPicture,
	pictureFileName,
	pictureKindOf,
} from "../../model/pictures.js";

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
	if ([...trimmed].length > CAPTION_LIMIT)
		throw new AttachmentError(
			`キャプションは ${String(CAPTION_LIMIT)} 文字までにしてください。`,
		);
	// eslint-disable-next-line no-control-regex -- control characters are the point
	if (/[\u0000-\u001f\u007f]/u.test(trimmed))
		throw new AttachmentError("キャプションは 1 行にしてください。");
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
 * Copy `files` into the escalation's folder and place them in `markdown`:
 * each picture the body names where it belongs — `![alt](shot.png)`, the
 * file's own name — is drawn there, the reference pointed at the copy
 * (an empty alt takes the file's caption). Code spans and fences are left alone. A file the body does not name is
 * refused (`unreferencedRefusal`), and so is a name two attachments share
 * (it cannot be named inline); both before anything is written.
 */
export function placeEscalationAttachments(
	markdown: string,
	folder: string,
	files: readonly AttachmentFile[],
): string {
	if (files.length === 0) return markdown;
	checkAttachments(files);
	for (const file of files) checkCaption(file.caption);
	const unplaced = unreferencedAttachments(markdown, [
		...new Set(files.map((file) => basename(file.name))),
	]);
	if (unplaced.length > 0)
		throw new AttachmentError(unreferencedRefusal(unplaced));
	const shared = sharedNames(files.map((file) => basename(file.name)));
	if (shared.length > 0)
		throw new AttachmentError(
			`${shared.join("、")} は複数の添付の名前です。本文に置くには別々の名前にしてください。`,
		);
	const taken = new Set(safeReaddir(folder));
	const copies = files.map((file, index) => {
		const safe = pictureFileName(
			basename(file.name),
			pictureKindOf(file.bytes)!,
		);
		let to = `a${String(index + 1)}-${safe}`;
		for (let n = 2; taken.has(to); n += 1)
			to = `a${String(index + 1)}-${String(n)}-${safe}`;
		taken.add(to);
		const caption = checkCaption(file.caption);
		return {
			file,
			name: basename(file.name),
			path: join(folder, to),
			...(caption === undefined ? {} : { alt: caption }),
		};
	});
	// An empty alt takes the caption `--attach FILE=CAPTION` gave.
	const body = pointReferences(markdown, copies);
	mkdirSync(folder, { recursive: true });
	for (const one of copies) writeFileSync(one.path, one.file.bytes);
	return body;
}

function safeReaddir(folder: string): string[] {
	try {
		return readdirSync(folder);
	} catch {
		return [];
	}
}
