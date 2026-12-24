/**
 * An escalation's pictures, kept with it.
 *
 * The orchestrator points at a screenshot or an SVG an agent made — often in
 * some other worktree, which may be gone by the time the person reads it. So
 * when an escalation is raised or asked again (`escalation new` / `ask`),
 * every local image the body names — `![…](path)`, `#![…](path)`, in prose
 * or in a table cell — is copied into the escalation's own folder,
 * `<userData>/devhub/escalations/<id>/`, and the reference is rewritten to
 * the copy, with the original path kept in the alt text.
 *
 * Only files under an allowed folder are taken (the open Workspaces, the
 * orchestrator's root — symlinks followed), each at most `MAX_FILE` and all
 * of one body at most `MAX_TOTAL`. A reference that breaks a rule refuses the
 * whole body, with the reason, so the orchestrator can fix it rather than
 * the person finding a hole. Code (fenced or inline) is left alone, and so
 * are URLs and files already in an escalation's folder.
 */

import { megabytes } from "../../model/amounts.js";
import type { EscalationId } from "../../model/orchestrationIds.js";
import {
	notAPicture,
	pictureFileName,
	pictureKindOf,
	type PictureKind,
} from "../../model/pictures.js";
import {
	copyFileSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { IMAGE, isLocal } from "../../model/escalationVisuals.js";
import { codeRanges } from "../../model/markdownCode.js";
import { Refusal } from "../../model/refusal.js";
import { isWithin } from "../../model/pathWithin.js";
import { expandHome } from "../../model/homePath.js";
import { embedType } from "../agent/conversation/embedFiles.js";
import { MAX_FILE, MAX_TOTAL } from "./attachments.js";

export class EscalationFileError extends Refusal {
	override readonly name = "EscalationFileError";
}

export interface ImportPlace {
	/** `<userData>/devhub/escalations`: each escalation's folder is under it. */
	readonly storeRoot: string;
	readonly id: EscalationId;
	/** What a relative path is relative to; absent, a relative path is refused. */
	readonly baseDir: string | undefined;
	/** The folders a file may be taken from. */
	readonly allowedRoots: readonly string[];
	readonly home?: string;
	readonly maxFile?: number;
	readonly maxTotal?: number;
}

export interface Imported {
	readonly markdown: string;
	/** Each file taken: where from, where to. */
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
 * Copy the local images `markdown` names into the escalation's folder and
 * point the references at the copies. Throws `EscalationFileError`, naming
 * the reference, when one is outside the allowed folders, not there, no
 * picture by its bytes (`model/pictures.ts`), or too large; nothing is copied then.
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
	const code = codeRanges(markdown);
	const plan: {
		readonly start: number;
		readonly end: number;
		readonly hash: string;
		readonly alt: string;
		readonly title: string;
		readonly shown: string;
		readonly real: string;
	}[] = [];
	for (const match of markdown.matchAll(IMAGE)) {
		const at = match.index;
		if (code.some(([from, to]) => at >= from && at < to)) continue;
		const raw = match[3]!;
		const target = raw.startsWith("<") ? raw.slice(1, -1) : raw;
		if (!isLocal(target)) continue;
		let path: string;
		try {
			path = decodeURI(target);
		} catch {
			path = target;
		}
		// A deck, a diagram's source: embedded in place, and no picture.
		if (embedType(path)?.startsWith("image/") === false) continue;
		const full = expandHome(path, home);
		const absolute = isAbsolute(full)
			? full
			: place.baseDir === undefined
				? undefined
				: resolve(place.baseDir, full);
		if (absolute === undefined)
			throw new EscalationFileError(
				`${path} is relative, and the escalation names no workspace or agent it is relative to: give an absolute path.`,
			);
		const real = realOrUndefined(absolute);
		if (real === undefined)
			throw new EscalationFileError(
				`${path} is not there (${absolute}) on this machine. A file on an SSH host or in a container goes with --attach ${path} instead: the devhub command reads it where it runs.`,
			);
		// Already one of an escalation's own: nothing to take.
		if (isWithin(real, storeRoot)) continue;
		if (!roots.some((root) => isWithin(real, root)))
			throw new EscalationFileError(
				`${path} is outside the open workspaces and the orchestrator's folder: it is not taken into the escalation.`,
			);
		plan.push({
			start: at,
			end: at + match[0].length,
			hash: match[1]!,
			alt: match[2]!,
			title: match[4] ?? "",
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
			throw new EscalationFileError(`${source} is not a file.`);
		if (info.size > maxFile)
			throw new EscalationFileError(
				`${source} is ${megabytes(info.size)}; an escalation takes files of at most ${megabytes(maxFile)}.`,
			);
		total += info.size;
	}
	if (total > maxTotal)
		throw new EscalationFileError(
			`the images come to ${megabytes(total)}; an escalation takes at most ${megabytes(maxTotal)} of them.`,
		);

	const kinds = new Map<string, PictureKind>();
	for (const source of sources) {
		const kind = pictureKindOf(readFileSync(source));
		if (kind === undefined) throw new EscalationFileError(notAPicture(source));
		kinds.set(source, kind);
	}

	const folder = join(place.storeRoot, String(place.id));
	mkdirSync(folder, { recursive: true });
	const taken = new Map<string, string>();
	const existing = new Set<string>();
	for (const source of sources) {
		const name = pictureFileName(basename(source), kinds.get(source)!);
		let index = 1;
		let to = join(folder, `${String(index)}-${name}`);
		while (existing.has(to) || exists(to)) {
			index += 1;
			to = join(folder, `${String(index)}-${name}`);
		}
		existing.add(to);
		copyFileSync(source, to);
		taken.set(source, to);
	}

	let out = "";
	let last = 0;
	for (const one of plan) {
		const to = taken.get(one.real)!;
		const alt = one.alt.trim() === "" ? one.shown : `${one.alt} (${one.shown})`;
		out +=
			markdown.slice(last, one.start) +
			`${one.hash}![${alt.replace(/[[\]]/gu, "")}](<${to}>${one.title})`;
		last = one.end;
	}
	out += markdown.slice(last);
	return {
		markdown: out,
		files: sources.map((from) => ({ from, to: taken.get(from)! })),
	};
}

function exists(path: string): boolean {
	try {
		statSync(path);
		return true;
	} catch {
		return false;
	}
}
