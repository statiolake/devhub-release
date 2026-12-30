/**
 * An escalation's pictures, kept with it (`docs/orchestrator.md`, "Pictures"):
 * the worktree they are in may be gone by the time the person reads it.
 *
 * A reference that breaks a rule refuses the whole body, so the orchestrator
 * can fix it rather than the person finding a hole.
 */

import {
	imageAt,
	imageReferences,
	type ImageReference,
	pictureNamesBeside,
} from "../../model/escalationVisuals.js";
import { markdownLabel } from "../../model/markdownLabel.js";
import { megabytes } from "../../model/amounts.js";
import {
	notAPicture,
	pictureFileName,
	isPictureType,
	pictureKindOf,
	type PictureKind,
} from "../../model/pictures.js";
import {
	copyFileSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

import { namesFile } from "../../model/outsideLinks.js";

import { Refusal } from "../../model/refusal.js";
import { isWithin } from "../../model/pathWithin.js";
import { expandHome } from "../../model/homePath.js";
import { embedType } from "../agent/conversation/embedFiles.js";
import { MAX_FILE, MAX_TOTAL } from "./attachments.js";
import { isAbsolutePath } from "../../model/pathNames.js";

export class EscalationFileError extends Refusal {
	override readonly name = "EscalationFileError";
}

export interface ImportPlace {
	/** `<userData>/devhub/escalations`: each escalation's folder is under it. */
	readonly storeRoot: string;
	/** Where its files go. */
	readonly folder: string;
	/** What a relative path is relative to; absent, a relative path is refused. */
	readonly baseDir: string | undefined;
	/** A file may be taken from these. */
	readonly allowedRoots: readonly string[];
	readonly home?: string;
	readonly maxFile?: number;
	readonly maxTotal?: number;
}

export interface Imported {
	readonly markdown: string;
	readonly files: readonly { readonly from: string; readonly to: string }[];
}

function realOrUndefined(path: string): string | undefined {
	try {
		return realpathSync(path);
	} catch {
		return undefined;
	}
}

/**
 * Throws `EscalationFileError`, naming the reference, when one is outside the
 * allowed folders, not there, no picture by its bytes, or too large; nothing is
 * copied then.
 */
export function importEscalationFiles(
	markdown: string,
	place: ImportPlace,
): Imported {
	const home = place.home ?? homedir();
	const maxFile = place.maxFile ?? MAX_FILE;
	const maxTotal = place.maxTotal ?? MAX_TOTAL;
	const storeRoot =
		realOrUndefined(place.storeRoot) ?? resolve(place.storeRoot);
	const roots = place.allowedRoots
		.map(realOrUndefined)
		.filter((root): root is string => root !== undefined);
	const plan: (Omit<ImageReference, "target"> & {
		readonly shown: string;
		readonly real: string;
	})[] = [];
	for (const image of imageReferences(markdown)) {
		const path = image.target;
		if (!namesFile(path)) continue;
		// A deck, a diagram's source: embedded in place, and no picture.
		const embedded = embedType(path);
		if (embedded !== undefined && !isPictureType(embedded)) continue;
		const full = expandHome(path, home);
		const absolute = isAbsolutePath(full)
			? full
			: place.baseDir === undefined
				? undefined
				: resolve(place.baseDir, full);
		if (absolute === undefined)
			throw new EscalationFileError(
				`${path} は相対パスですが、どこからの相対かが分かりません (このエスカレーションにはワークスペースもエージェントもありません)。絶対パスで指定してください。`,
			);
		const real = realOrUndefined(absolute);
		if (real === undefined)
			throw new EscalationFileError(
				`${path} がこのマシンにありません (${absolute})。SSH ホストやコンテナの中のファイルは、代わりに --attach ${path} を付けてください (devhub コマンドが、動いている場所で読みます)。`,
			);
		// Already one of an escalation's own: nothing to take.
		if (isWithin(real, storeRoot)) continue;
		if (!roots.some((root) => isWithin(real, root)))
			throw new EscalationFileError(
				`${path} は、開いているワークスペースと Orchestrator のフォルダの外にあるので、エスカレーションに取り込めません。ワークスペースの中に置いてから指定してください。`,
			);
		plan.push({
			start: image.start,
			end: image.end,
			hash: image.hash,
			alt: image.alt,
			title: image.title,
			shown: path,
			real,
		});
	}
	if (plan.length === 0) return { markdown, files: [] };

	const sources = [...new Set(plan.map((one) => one.real))];
	let total = 0;
	for (const source of sources) {
		const info = statSync(source);
		if (!info.isFile())
			throw new EscalationFileError(
				`${source} はファイルではありません。画像のファイルを指定してください。`,
			);
		if (info.size > maxFile)
			throw new EscalationFileError(
				`${source} は ${megabytes(info.size)} です。エスカレーションの画像は 1 つ ${megabytes(maxFile)} までです。`,
			);
		total += info.size;
	}
	if (total > maxTotal)
		throw new EscalationFileError(
			`画像が合わせて ${megabytes(total)} あります。1 つのエスカレーションに置けるのは ${megabytes(maxTotal)} までです。`,
		);

	const kinds = new Map<string, PictureKind>();
	for (const source of sources) {
		const kind = pictureKindOf(readFileSync(source));
		if (kind === undefined) throw new EscalationFileError(notAPicture(source));
		kinds.set(source, kind);
	}

	const folder = place.folder;
	mkdirSync(folder, { recursive: true });
	const taken = new Map<string, string>();
	const nameFor = pictureNamesBeside(readdirSync(folder));
	for (const source of sources) {
		const to = join(
			folder,
			nameFor(`1-${pictureFileName(basename(source), kinds.get(source)!)}`),
		);
		copyFileSync(source, to);
		taken.set(source, to);
	}

	let out = "";
	let last = 0;
	for (const one of plan) {
		const to = taken.get(one.real)!;
		const alt = one.alt.trim() === "" ? one.shown : `${one.alt} (${one.shown})`;
		out +=
			markdown.slice(last, one.start) + imageAt(one, markdownLabel(alt), to);
		last = one.end;
	}
	out += markdown.slice(last);
	return {
		markdown: out,
		files: sources.map((from) => ({ from, to: taken.get(from)! })),
	};
}
