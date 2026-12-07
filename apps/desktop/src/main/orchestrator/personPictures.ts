/**
 * The person's pictures with their words to the orchestrator's agents: an
 * instruction about a task (the task popover's composer) and an answer to an
 * escalation (`docs/orchestrator.md`, "Pictures with the person's words").
 *
 * The page sends each picture's bytes (`PictureUpload`; on the phone's wire
 * as `{ "$bytes": … }`, `ipc/webWire.ts`). They are written **once**, the
 * way an escalation's `--attach` files are (`attachments.ts`), into the
 * folder of what they are about under `<userData>/devhub/`:
 *
 * - an answer's into its escalation's folder, `escalations/<id>/`, beside
 *   the question's own attachments (`answer-…`, never a member's `a1-…`);
 * - an instruction's into its task's folder, `tasks/<id>/` (`instruction-…`).
 *
 * The record that carries the words (`Task.instruction`, the answer's
 * `person.answered` event) holds the copies' paths, and nothing else holds
 * them: no bytes in `orchestrator-tasks.json`, no second copy. The bytes are
 * read again only when the words are sent (`readPersonPicture`), as the
 * image blocks of the message — so the pictures wait wherever the words wait
 * (off, the members' cap, a restart).
 *
 * Only what a model reads as an image (PNG, JPEG, GIF, WebP), told by the
 * bytes, at most `MAX_FILE` each and `MAX_TOTAL` for one message.
 */

import {
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import type { PictureUpload } from "../../ipc/contract.js";
import type { ImageRef } from "../../model/conversation.js";
import {
	MAX_FILE,
	MAX_TOTAL,
	megabytes,
	modelPictureKind,
} from "./attachments.js";

export class PictureError extends Error {
	override readonly name = "PictureError";
}

/** What the person's pictures are about: the folder they are kept in. */
export type PictureSubject =
	| { readonly kind: "escalation"; readonly id: number }
	| { readonly kind: "task"; readonly id: number };

/** `<userData>/devhub/…`: the subject's own folder. */
export function pictureFolder(
	devhubRoot: string,
	subject: PictureSubject,
): string {
	return join(
		devhubRoot,
		subject.kind === "escalation" ? "escalations" : "tasks",
		String(subject.id),
	);
}

/**
 * The subjects' folders under `devhubRoot` that hold nothing any more,
 * removed: a task's once it is closed, an escalation's once the store lets
 * it go (docs/orchestrator.md, "Completion": a done task holds nothing,
 * and what stays on disk is bounded). `held` says which are still there
 * (one given its number but not made yet included). What else is in those
 * folders is not DevHub's and is left. The folders removed.
 */
export function releaseFolders(
	devhubRoot: string,
	held: (subject: PictureSubject) => boolean,
): readonly string[] {
	const removed: string[] = [];
	for (const kind of ["task", "escalation"] as const) {
		const parent = join(
			devhubRoot,
			kind === "escalation" ? "escalations" : "tasks",
		);
		let names: string[];
		try {
			names = readdirSync(parent);
		} catch {
			continue;
		}
		for (const name of names) {
			if (!/^[1-9][0-9]*$/u.test(name)) continue;
			const subject = { kind, id: Number(name) };
			if (held(subject)) continue;
			const folder = pictureFolder(devhubRoot, subject);
			rmSync(folder, { recursive: true, force: true });
			removed.push(folder);
		}
	}
	return removed;
}

/**
 * Pictures a page sent, checked: each a name and its own bytes. Anything
 * else is refused, saying what was wrong.
 */
export function pictureUploads(value: unknown): readonly PictureUpload[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) throw new PictureError("pictures are not a list");
	return value.map((one: unknown, index) => {
		const picture = one as Partial<PictureUpload> | null;
		if (
			typeof picture?.name !== "string" ||
			!(picture.bytes instanceof Uint8Array)
		)
			throw new PictureError(
				`picture ${String(index + 1)} is not a name and its bytes`,
			);
		return { name: picture.name, bytes: picture.bytes };
	});
}

/** Refuse what a model does not read as an image, or what is too large. */
export function checkPictures(pictures: readonly PictureUpload[]): void {
	let total = 0;
	for (const picture of pictures) {
		const name = picture.name || "The picture";
		if (modelPictureKind(picture.bytes) === undefined)
			throw new PictureError(
				`${name} is not a PNG, JPEG, GIF or WebP picture: an agent reads only those as images.`,
			);
		if (picture.bytes.length > MAX_FILE)
			throw new PictureError(
				`${name} is ${megabytes(picture.bytes.length)}; a picture is at most ${megabytes(MAX_FILE)}.`,
			);
		total += picture.bytes.length;
	}
	if (total > MAX_TOTAL)
		throw new PictureError(
			`the pictures come to ${megabytes(total)}; one message carries at most ${megabytes(MAX_TOTAL)}.`,
		);
}

/**
 * Write `pictures` into `folder`, each once, named `<prefix>-<n>.<ext>` (the
 * extension its bytes say), never over a file already there: the copies'
 * paths, in order. Checked first (`checkPictures`); nothing is written when
 * one is refused.
 */
export function keepPictures(
	folder: string,
	prefix: string,
	pictures: readonly PictureUpload[],
): readonly string[] {
	if (pictures.length === 0) return [];
	checkPictures(pictures);
	mkdirSync(folder, { recursive: true });
	const taken = new Set(readdirSync(folder));
	return pictures.map((picture, index) => {
		const { extension } = modelPictureKind(picture.bytes)!;
		let name = `${prefix}-${String(index + 1)}${extension}`;
		for (let n = 2; taken.has(name); n += 1)
			name = `${prefix}-${String(index + 1)}-${String(n)}${extension}`;
		taken.add(name);
		const path = join(folder, name);
		writeFileSync(path, picture.bytes, { flag: "wx" });
		return path;
	});
}

/**
 * A kept picture, read for the message it goes with: its bytes as an image
 * block. A copy that is gone, or is no longer a picture, throws, naming it:
 * the words are not sent without it.
 */
export function readPersonPicture(path: string): ImageRef {
	let bytes: Uint8Array;
	try {
		bytes = readFileSync(path);
	} catch (error: unknown) {
		throw new PictureError(
			`the person's picture ${path} could not be read (${(error as NodeJS.ErrnoException).code ?? String(error)}): the words wait with it`,
		);
	}
	const kind = modelPictureKind(bytes);
	if (kind === undefined)
		throw new PictureError(
			`${path} is no longer a PNG, JPEG, GIF or WebP picture: the words wait with it`,
		);
	return {
		mediaType: kind.mediaType,
		source: { kind: "data", base64: Buffer.from(bytes).toString("base64") },
		label: basename(path),
	};
}

/**
 * The pictures as a terminal agent is told them: their paths on this Mac,
 * for it to open with its own tools (a terminal has no image blocks).
 */
export function picturesByPath(
	text: string,
	pictures: readonly string[],
): string {
	if (pictures.length === 0) return text;
	return `${text}\n\nマスターの添付画像 (このマシンのファイル。開いて見ること):\n${pictures.map((one) => `- ${one}`).join("\n")}`;
}
