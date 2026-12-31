import { type Result, ok, refused } from "../../model/result.js";
/**
 * The bytes of the pictures attached to drafts (`docs/drafts.md`, "Pictures").
 *
 * None kept already is let go for one past `PICTURES_KEPT`: nobody would be
 * told.
 */

import { sha256Hex, isSha256Hex } from "../../model/sha256.js";
import { type NamingFile, unnamedAside } from "../storage/namedFiles.js";
import { megabytes } from "../../model/amounts.js";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { SentImage } from "../../model/conversation.js";
import { writeFileAtomic } from "../../model/atomicFile.js";
import { isMissing } from "../../model/isMissing.js";
import { failureText } from "../../model/failure.js";

/** Of all drafts together, on disk, in bytes. */
export const PICTURES_KEPT = 200 * 1024 * 1024;

/** As its draft has it: everything of it but its bytes. */
export interface KeptPicture {
	readonly id: string;
	/** By what is in it (`contentOf`). */
	readonly file: string;
	readonly bytes: number;
	readonly mediaType: string;
	readonly label: string;
}

/** `value` as `unsent.json` has a picture; undefined: it is none. */
export function keptPicture(value: unknown): KeptPicture | undefined {
	const { id, file, bytes, mediaType, label } = (value ?? {}) as Partial<
		Record<keyof KeptPicture, unknown>
	>;
	if (
		typeof id !== "string" ||
		typeof file !== "string" ||
		!isSha256Hex(file) ||
		typeof bytes !== "number" ||
		typeof mediaType !== "string" ||
		typeof label !== "string"
	)
		return undefined;
	return { id, file, bytes, mediaType, label };
}

export const imageBytes = (image: SentImage): Buffer =>
	Buffer.from(image.source.base64, "base64");

export const contentOf = (image: SentImage): string =>
	sha256Hex(imageBytes(image));

export class DraftPictures {
	readonly #folder: string;
	/** The files there are, as of the last sweep and what was kept since. */
	#files: Set<string> | undefined;

	/** `drafts`: how the file that names the pictures read. */
	constructor(
		folder: string,
		private readonly drafts: NamingFile = "whole",
	) {
		this.#folder = folder;
	}

	/** The drafts of this run name all the others. */
	setAside(kept: readonly KeptPicture[]): void {
		if (this.drafts === "unread")
			unnamedAside(this.#folder, new Set(kept.map((one) => one.file)), (name) =>
				isSha256Hex(name),
			);
	}

	/**
	 * `others`: every picture kept now. Answers the picture as its draft is to
	 * name it, on disk by then.
	 */
	keep(
		id: string,
		image: SentImage,
		others: readonly KeptPicture[],
	): Result<KeptPicture> {
		const bytes = imageBytes(image);
		const file = sha256Hex(bytes);
		const sizes = new Map(others.map((one) => [one.file, one.bytes]));
		if (!sizes.has(file)) {
			const total = [...sizes.values()].reduce((sum, one) => sum + one, 0);
			if (total + bytes.length > PICTURES_KEPT)
				return refused(
					`送っていない画像を残せる上限（合わせて ${megabytes(PICTURES_KEPT)}）に達しています。ほかの下書きを送るか、その画像を外してから付け直すと残せます。`,
				);
			writeFileAtomic(join(this.#folder, file), bytes);
			this.#files?.add(file);
		}
		return ok({
			id,
			file,
			bytes: bytes.length,
			mediaType: image.mediaType,
			label: image.label,
		});
	}

	/** Throws when its file cannot be read. */
	read({ file, mediaType, label }: KeptPicture): SentImage {
		const base64 = readFileSync(join(this.#folder, file)).toString("base64");
		return { mediaType, label, source: { kind: "data", base64 } };
	}

	/** A file DevHub did not name (`contentOf`) is not its own to remove. */
	sweep(kept: readonly KeptPicture[]): void {
		if (this.drafts === "newer") return;
		const named = new Set(kept.map((one) => one.file));
		try {
			this.#files ??= new Set(readdirSync(this.#folder));
			for (const file of this.#files) {
				if (named.has(file) || !isSha256Hex(file)) continue;
				rmSync(join(this.#folder, file), { force: true });
				this.#files.delete(file);
			}
		} catch (error: unknown) {
			if (isMissing(error)) {
				this.#files = new Set();
				return;
			}
			console.error(
				`[devhub] the pictures of drafts that are over were not removed: ${failureText(error)}`,
			);
		}
	}
}
