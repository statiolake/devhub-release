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
 * the entry's Markdown points at the copies — where the body names a picture
 * by its file name (`![alt](shot.png)`), there; the rest under a `## 添付`
 * section — so the board draws them with the thread's own renderer (and its
 * lightbox), and `escalation show` lists them.
 *
 * Pictures only (PNG, JPEG, GIF, WebP, SVG), checked by their bytes, at most
 * `MAX_FILE` each and `MAX_TOTAL` for one command.
 */

import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { codeRanges, IMAGE, MAX_FILE, MAX_TOTAL } from "./escalationFiles.js";
import { ATTACHMENTS_HEADING } from "../../model/escalationAttachments.js";

export { MAX_FILE, MAX_TOTAL };

/** How long a caption may be. */
export const CAPTION_LIMIT = 300;

export class AttachmentError extends Error {
	override readonly name = "AttachmentError";
}

/** One picture, its bytes in hand. */
export interface AttachmentFile {
	readonly name: string;
	readonly bytes: Uint8Array;
	readonly caption?: string;
}

/** A kind of picture, told by its bytes. */
interface PictureKind {
	readonly extensions: readonly string[];
	readonly mediaType: string;
	/** A model reads it as an image (SVG is text to one). */
	readonly model: boolean;
	readonly matches: (bytes: Uint8Array) => boolean;
}

const KINDS: readonly PictureKind[] = [
	{
		extensions: [".png"],
		mediaType: "image/png",
		model: true,
		matches: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]),
	},
	{
		extensions: [".jpg", ".jpeg"],
		mediaType: "image/jpeg",
		model: true,
		matches: (b) => startsWith(b, [0xff, 0xd8, 0xff]),
	},
	{
		extensions: [".gif"],
		mediaType: "image/gif",
		model: true,
		matches: (b) => startsWith(b, [0x47, 0x49, 0x46, 0x38]),
	},
	{
		extensions: [".webp"],
		mediaType: "image/webp",
		model: true,
		matches: (b) =>
			startsWith(b, [0x52, 0x49, 0x46, 0x46]) &&
			String.fromCharCode(...b.subarray(8, 12)) === "WEBP",
	},
	{
		extensions: [".svg"],
		mediaType: "image/svg+xml",
		model: false,
		matches: (b) =>
			/<svg[\s>]/u.test(new TextDecoder().decode(b.subarray(0, 4096))),
	},
];

/**
 * What `bytes` are, when they are a picture a model reads as an image (PNG,
 * JPEG, GIF or WebP), told by the bytes alone: its media type and the
 * extension a copy is named with. Undefined: anything else.
 */
export function modelPictureKind(
	bytes: Uint8Array,
): { readonly mediaType: string; readonly extension: string } | undefined {
	const kind = KINDS.find((one) => one.model && one.matches(bytes));
	return kind === undefined
		? undefined
		: { mediaType: kind.mediaType, extension: kind.extensions[0]! };
}

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
	return prefix.every((byte, index) => bytes[index] === byte);
}

function extensionOf(name: string): string {
	const dot = name.lastIndexOf(".");
	return dot <= 0 ? "" : name.slice(dot).toLowerCase();
}

/** A caption: one line, trimmed, within the limit. */
export function checkCaption(caption: string | undefined): string | undefined {
	const trimmed = caption?.trim();
	if (trimmed === undefined || trimmed === "") return undefined;
	if ([...trimmed].length > CAPTION_LIMIT)
		throw new AttachmentError(
			`a caption is at most ${String(CAPTION_LIMIT)} characters.`,
		);
	// eslint-disable-next-line no-control-regex -- control characters are the point
	if (/[\u0000-\u001f\u007f]/u.test(trimmed))
		throw new AttachmentError("a caption is one line of text.");
	return trimmed;
}

/**
 * Refuse what is not a picture the board can draw, or too large: each file,
 * then all of them together.
 */
export function checkAttachments(files: readonly AttachmentFile[]): void {
	let total = 0;
	for (const file of files) {
		const kind = KINDS.find((one) =>
			one.extensions.includes(extensionOf(file.name)),
		);
		if (kind === undefined)
			throw new AttachmentError(
				`${file.name} is not a picture: an attachment is a PNG, JPEG, GIF, WebP or SVG (put a log or a diff in the body, as a code block).`,
			);
		if (!kind.matches(file.bytes))
			throw new AttachmentError(
				`${file.name} is named ${extensionOf(file.name)}, and its bytes are not one.`,
			);
		if (file.bytes.length > MAX_FILE)
			throw new AttachmentError(
				`${file.name} is ${megabytes(file.bytes.length)}; an attachment is at most ${megabytes(MAX_FILE)}.`,
			);
		total += file.bytes.length;
	}
	if (total > MAX_TOTAL)
		throw new AttachmentError(
			`the attachments come to ${megabytes(total)}; one command carries at most ${megabytes(MAX_TOTAL)}.`,
		);
}

export function megabytes(bytes: number): string {
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A file name made safe for the folder it is written in. */
function safeName(name: string): string {
	const safe = basename(name)
		.replace(/[^\p{L}\p{N}._-]+/gu, "-")
		.replace(/^-+|-+$/gu, "");
	return safe === "" || safe.startsWith(".") ? `image${safe}` : safe;
}

/**
 * The heading of the section the attachments are drawn under: read back by
 * the task view (`model/escalationAttachments.ts`), so the shape written here
 * is the one it parses.
 */
export { ATTACHMENTS_HEADING };

/**
 * Copy `files` into the escalation's folder and place them in `markdown`.
 *
 * A picture the body names where it belongs — `![alt](shot.png)`, the
 * file's own name — is drawn there: the reference is pointed at the copy.
 * Those the body does not name go under a `## 添付` section the entry ends
 * with, each under its caption (or its name). Code spans and fences are left
 * alone. A name two attachments share cannot be named inline: it is refused.
 */
export function placeEscalationAttachments(
	markdown: string,
	folder: string,
	files: readonly AttachmentFile[],
): string {
	if (files.length === 0) return markdown;
	checkAttachments(files);
	mkdirSync(folder, { recursive: true });
	const taken = new Set(safeReaddir(folder));
	const copies = files.map((file, index) => {
		let to = `a${String(index + 1)}-${safeName(file.name)}`;
		for (let n = 2; taken.has(to); n += 1)
			to = `a${String(index + 1)}-${String(n)}-${safeName(file.name)}`;
		taken.add(to);
		return { file, name: basename(file.name), path: join(folder, to) };
	});
	const named = new Set<string>();
	const code = codeRanges(markdown);
	let body = "";
	let last = 0;
	for (const match of markdown.matchAll(IMAGE)) {
		const at = match.index;
		if (code.some(([from, to]) => at >= from && at < to)) continue;
		const raw = match[3]!;
		const target = raw.startsWith("<") ? raw.slice(1, -1) : raw;
		const same = copies.filter((one) => one.name === decoded(target));
		if (same.length === 0) continue;
		if (same.length > 1)
			throw new AttachmentError(
				`${target} names ${String(same.length)} attachments: give them different names to place one in the body.`,
			);
		const one = same[0]!;
		named.add(one.path);
		body +=
			markdown.slice(last, at) +
			`${match[1]!}![${match[2]!}](<${one.path}>${match[4] ?? ""})`;
		last = at + match[0].length;
	}
	body += markdown.slice(last);
	for (const one of copies) writeFileSync(one.path, one.file.bytes);
	const rest = copies.filter((one) => !named.has(one.path));
	if (rest.length === 0) return body;
	const parts = rest.map((one) => {
		const caption = checkCaption(one.file.caption);
		const label = (caption ?? one.name).replace(/[[\]]/gu, "");
		return `${caption === undefined ? `*${one.name}*` : `**${caption}** — *${one.name}*`}\n\n![${label}](<${one.path}>)`;
	});
	return `${body.replace(/\s+$/u, "")}\n\n## ${ATTACHMENTS_HEADING}\n\n${parts.join("\n\n")}`;
}

function decoded(target: string): string {
	try {
		return decodeURI(target);
	} catch {
		return target;
	}
}

function safeReaddir(folder: string): string[] {
	try {
		return readdirSync(folder);
	} catch {
		return [];
	}
}
