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
 * - an instruction's into its task's folder, `tasks/<id>/` (`instruction-…`);
 * - those of one still unsent when its task ended into `unsent/`
 *   (`task-<id>-…`): the person is told where, and for how long
 *   (`UNSENT_KEPT_DAYS`, `releaseUnsent`).
 *
 * The record that carries the words (`Task.instruction`, the answer's
 * `person.answered` event) holds the copies' paths, and nothing else holds
 * them: no bytes in `orchestrator-tasks.json`, no second copy. The bytes are
 * read again only when the words are sent (`readPersonPicture`), as the
 * image blocks of the message — so the pictures wait wherever the words wait
 * (off, the members' cap, a restart).
 *
 * Only what a CLI reads as an image (`MESSAGE_PICTURES`; the page has made
 * anything else a PNG), told by the bytes, at most `MAX_FILE` each and
 * `MESSAGE_PICTURES_BYTES` for one message.
 */

import type { Subject } from "../../model/subject.js";
import { uniquePictureName } from "../../model/escalationVisuals.js";
import { megabytes } from "../../model/amounts.js";
import {
	MESSAGE_PICTURES_LIMIT,
	picturesNotFitting,
} from "../../model/messagePictures.js";
import { DAY_MS } from "../../model/clock.js";
import { failureText } from "../../model/failure.js";
import {
	isNumbered,
	escalationId,
	taskId,
	type TaskId,
	type EscalationId,
} from "../../model/orchestrationIds.js";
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

/** What the person's pictures are about: the folder they are kept in. */
export type PictureSubject =
	| { readonly kind: "escalation"; readonly id: EscalationId }
	| Extract<Subject, { kind: "task" }>;

/** `<userData>/devhub/…`: the folder of the folders of every `kind`. */
export function picturesOf(
	devhubRoot: string,
	kind: PictureSubject["kind"],
): string {
	return join(devhubRoot, kind === "escalation" ? "escalations" : "tasks");
}

/** What a subject's folder is named: its number. */
const SUBJECT_NUMBER = "[1-9][0-9]*";
export const SUBJECT_FOLDER = new RegExp(`^${SUBJECT_NUMBER}$`, "u");

/** The subject's own folder; an escalation's holds its attachments too (`shell/escalationFolders.ts`). */
export function pictureFolder(
	devhubRoot: string,
	subject: PictureSubject,
): string {
	return join(picturesOf(devhubRoot, subject.kind), String(subject.id));
}

/** Where the pictures of words that were never sent are. */
function unsentFolder(devhubRoot: string): string {
	return join(devhubRoot, "unsent");
}

/** How the name of each begins, its task's number after it: what `releaseUnsent` knows them by. */
const UNSENT = "task-";
const UNSENT_NAME = new RegExp(`^${UNSENT}${SUBJECT_NUMBER}-`, "u");

/**
 * The pictures of words to `task` that were never sent, kept for
 * `UNSENT_KEPT_DAYS`: their paths. They go in no message, so what one may
 * carry does not limit them.
 */
export function keepUnsent(
	devhubRoot: string,
	task: TaskId,
	pictures: readonly PictureUpload[],
): readonly string[] {
	return writePictures(
		unsentFolder(devhubRoot),
		`${UNSENT}${String(task)}`,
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
	held: (subject: PictureSubject) => boolean,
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
			if (!isNumbered(number)) continue;
			const subject: PictureSubject =
				kind === "task"
					? { kind, id: taskId(number) }
					: { kind, id: escalationId(number) };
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

/**
 * Write `pictures` into `folder`, each once, named `<prefix>-<n>.<ext>` (the
 * extension its bytes say), never over a file already there: the copies'
 * paths, in order. Nothing is written when one is not what a model reads as
 * an image.
 */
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
	const taken = new Set(readdirSync(folder));
	return pictures.map((picture, index) => {
		const extension = messagePicture(picture.bytes)!.endings[0];
		const name = uniquePictureName(
			`${prefix}-${String(index + 1)}${extension}`,
			taken,
		);
		taken.add(name);
		const path = join(folder, name);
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
