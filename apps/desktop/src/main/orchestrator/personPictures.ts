/**
 * The person's pictures with their words to the orchestrator's agents
 * (`docs/orchestrator.md`, "Pictures with the person's words"): written once,
 * the way an escalation's `--attach` files are (`attachments.ts`), into the
 * folder of what they are about, and read again only when the words are sent.
 */

import type { BoardRef } from "../../model/archive.js";
import { pictureNamesBeside } from "../../model/escalationVisuals.js";
import { megabytes } from "../../model/amounts.js";
import {
	MESSAGE_PICTURES_LIMIT,
	picturesNotFitting,
} from "../../model/messagePictures.js";
import { DAY_MS } from "../../model/clock.js";
import { failureText } from "../../model/failure.js";
import type {
	EscalationNumber,
	TaskNumber,
} from "../../model/orchestrationNumbers.js";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import type { PictureUpload } from "../../ipc/orchestrator.js";
import type { SentImage } from "../../model/conversation.js";
import {
	MESSAGE_PICTURES,
	pictureKindOf,
	pictureNames,
	type PictureKind,
} from "../../model/pictures.js";
import { MAX_FILE } from "./attachments.js";
import { Refusal } from "../../model/refusal.js";

/**
 * How long the pictures of words never sent (`drafts/leftUnsent.ts`) are kept:
 * the first start after that removes them (`releaseUnsent`).
 */
export const UNSENT_KEPT_DAYS = 30;

export class PictureError extends Refusal {
	override readonly name = "PictureError";
}

/**
 * `<userData>/devhub/…`: the folder of the folders of every `kind`, each named by
 * its number, for the person and the Agents who read the paths.
 */
export function picturesOf(devhubRoot: string, kind: BoardRef["kind"]): string {
	return join(devhubRoot, kind === "escalation" ? "escalations" : "tasks");
}

const SUBJECT_NUMBER = "[1-9][0-9]*";
export const SUBJECT_FOLDER = new RegExp(`^${SUBJECT_NUMBER}$`, "u");

/** The subject's own folder; an escalation's holds its attachments too (`shell/escalationFolders.ts`). */
export function pictureFolder(devhubRoot: string, subject: BoardRef): string {
	return join(picturesOf(devhubRoot, subject.kind), String(subject.number));
}

function unsentFolder(devhubRoot: string): string {
	return join(devhubRoot, "unsent");
}

const UNSENT = "task";
const UNSENT_NAME = new RegExp(
	`^${UNSENT}(-${SUBJECT_NUMBER})?-${SUBJECT_NUMBER}`,
	"u",
);

/**
 * The pictures of words to `task` that were never sent, kept for
 * `UNSENT_KEPT_DAYS`: their paths. They go in no message, so what one may
 * carry does not limit them.
 */
export function keepUnsent(
	devhubRoot: string,
	/** Undefined: no record of it was kept. */
	task: TaskNumber | undefined,
	pictures: readonly PictureUpload[],
): readonly string[] {
	return writePictures(
		unsentFolder(devhubRoot),
		task === undefined ? UNSENT : `${UNSENT}-${String(task)}`,
		pictures,
	);
}

/**
 * The pictures of words never sent that were kept longer than
 * `UNSENT_KEPT_DAYS`, removed; what else is in their folder is not DevHub's
 * and is left. The files removed.
 */
export function releaseUnsent(
	devhubRoot: string,
	now: number,
): readonly string[] {
	const folder = unsentFolder(devhubRoot);
	if (!existsSync(folder)) return [];
	const removed: string[] = [];
	for (const name of readdirSync(folder)) {
		if (!UNSENT_NAME.test(name)) continue;
		const path = join(folder, name);
		if (now - statSync(path).mtimeMs <= UNSENT_KEPT_DAYS * DAY_MS) continue;
		rmSync(path);
		removed.push(path);
	}
	return removed;
}

/**
 * The subjects' folders under `devhubRoot` that hold nothing any more,
 * removed: a task's once it is closed, an escalation's once it is
 * (docs/orchestrator.md, "Completion": a done task holds nothing). `held`
 * says which are not known to be over (`TaskStore.foldersHeld`). What else is in those
 * folders is not DevHub's and is left. The folders removed.
 */
export function releaseFolders(
	devhubRoot: string,
	held: (subject: BoardRef) => boolean,
): readonly string[] {
	const removed: string[] = [];
	for (const kind of ["task", "escalation"] as const) {
		const parent = picturesOf(devhubRoot, kind);
		let names: string[];
		try {
			names = readdirSync(parent);
		} catch {
			continue;
		}
		for (const name of names) {
			if (!SUBJECT_FOLDER.test(name)) continue;
			const number = Number(name);
			const subject =
				kind === "task"
					? { kind, number: number as TaskNumber }
					: { kind, number: number as EscalationNumber };
			if (held(subject)) continue;
			const folder = pictureFolder(devhubRoot, subject);
			rmSync(folder, { recursive: true, force: true });
			removed.push(folder);
		}
	}
	return removed;
}

/** What `bytes` are, when a message to an Agent may hold them. */
function messagePicture(bytes: Uint8Array): PictureKind | undefined {
	const kind = pictureKindOf(bytes);
	return kind !== undefined && MESSAGE_PICTURES.includes(kind)
		? kind
		: undefined;
}

const calledPicture = ({ name }: PictureUpload): string => name || "画像";

/** What a refusal of a size ends in. */
const TOO_LARGE_NEXT =
	"まだ何も送っていません。入らない画像を外すか、小さくしてから、もう一度送ってください。";

/** Refuse what is too large for a message to an Agent, naming what does not go in it. */
function checkSizes(pictures: readonly PictureUpload[]): void {
	for (const picture of pictures)
		if (picture.bytes.length > MAX_FILE)
			throw new PictureError(
				`${calledPicture(picture)} は ${megabytes(picture.bytes.length)} です。画像は 1 枚 ${megabytes(MAX_FILE)} までです。${TOO_LARGE_NEXT}`,
			);
	const sizes = pictures.map(({ bytes }) => bytes.length);
	const over = picturesNotFitting(sizes);
	if (over.size > 0)
		throw new PictureError(
			`画像が合わせて ${megabytes(sizes.reduce((sum, size) => sum + size, 0))} あり、${pictures
				.filter((_, at) => over.has(at))
				.map(calledPicture)
				.join(
					"、",
				)} が入りません（${MESSAGE_PICTURES_LIMIT}）。${TOO_LARGE_NEXT}`,
		);
}

/**
 * The pictures of a message to an Agent, written into `folder`
 * (`writePictures`): nothing is when they are too large for one.
 */
export function keepPictures(
	folder: string,
	prefix: string,
	pictures: readonly PictureUpload[],
): readonly string[] {
	checkSizes(pictures);
	return writePictures(folder, prefix, pictures);
}

/** The copies' paths, in order; no picture is written when one is not what a model reads as an image. */
function writePictures(
	folder: string,
	prefix: string,
	pictures: readonly PictureUpload[],
): readonly string[] {
	if (pictures.length === 0) return [];
	for (const picture of pictures)
		if (messagePicture(picture.bytes) === undefined)
			throw new PictureError(
				`${calledPicture(picture)} は ${pictureNames(MESSAGE_PICTURES)} の画像ではありません。エージェントが画像として読めるのはそれだけです。`,
			);
	mkdirSync(folder, { recursive: true });
	const nameFor = pictureNamesBeside(readdirSync(folder));
	return pictures.map((picture, index) => {
		const extension = messagePicture(picture.bytes)!.endings[0];
		const path = join(
			folder,
			nameFor(`${prefix}-${String(index + 1)}${extension}`),
		);
		writeFileSync(path, picture.bytes, { flag: "wx" });
		return path;
	});
}

const WORDS_WAIT = "言葉も一緒に待ちます";

/**
 * A kept picture, read for the message it goes with: its bytes as an image
 * block. A copy that is gone, or is no longer a picture, throws, naming it:
 * the words are not sent without it.
 */
export function readPersonPicture(path: string): SentImage {
	let bytes: Uint8Array;
	try {
		bytes = readFileSync(path);
	} catch (error: unknown) {
		throw new PictureError(
			`マスターの画像 ${path} を読めませんでした（${(error as NodeJS.ErrnoException).code ?? failureText(error)}）。${WORDS_WAIT}`,
		);
	}
	const kind = messagePicture(bytes);
	if (kind === undefined)
		throw new PictureError(
			`${path} はもう ${pictureNames(MESSAGE_PICTURES)} の画像ではありません。${WORDS_WAIT}`,
		);
	return {
		mediaType: kind.mediaType,
		source: { kind: "data", base64: Buffer.from(bytes).toString("base64") },
		label: basename(path),
	};
}
