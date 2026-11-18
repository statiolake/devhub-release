/**
 * Why a file a link named is not there to open, in words the person can act
 * on (`fileNotFound`'s detail): the absolute path looked for and on which
 * machine, the folder it was from, whether the file alone is gone or a
 * whole folder above it (a worktree or checkout removed since the link was
 * drawn), and where else the same file is — the same path under another
 * open Workspace (the repository's main checkout, another agent's worktree).
 */

import { posix } from "node:path";
import { canonicalise, type ResolvedPath } from "../cli/canonical.js";
import type { PathMachine as CanonicalMachine } from "../cli/canonical.js";
import { NeovimStartFailure } from "../editor/managedNeovim.js";
import type { FileKind } from "../runtime/runtime.js";
import {
	NamedFailure,
	fileUncheckable,
	fileUnopened,
} from "../../model/wire.js";

/** As much of a machine as the answer needs. */
export interface GoneMachine {
	readonly stat: (path: string) => Promise<FileKind>;
	readonly where: string;
}

/** How many other places are named at most. */
const ALTERNATIVES_MAX = 3;

export async function notThereDetail(
	machine: GoneMachine,
	path: string,
	options: {
		/** The folder the link was relative to, when it was. */
		readonly base?: string;
		/** The open Workspaces' folders on that machine. */
		readonly roots: readonly string[];
	},
): Promise<string> {
	const roots = [
		...new Set(options.roots.map((one) => one.replace(/\/+$/u, ""))),
	];
	// The deepest folder above it that is there, and the first one under it
	// that is not.
	let missing = path;
	let above = posix.dirname(path);
	while (above !== missing && (await machine.stat(above)) === "absent") {
		missing = above;
		above = posix.dirname(above);
	}
	const lines = [
		`Looked for ${path}${machine.where}${options.base === undefined ? "" : `, from ${options.base}`}.`,
	];
	let suffix: string | undefined;
	if (missing === path) {
		lines.push(
			`Its folder ${above} is there; the file is not (renamed or deleted since the link was drawn?).`,
		);
		const holder = roots
			.filter((root) => path.startsWith(`${root}/`))
			.sort((a, b) => b.length - a.length)[0];
		if (holder !== undefined) suffix = path.slice(holder.length + 1);
	} else {
		lines.push(
			`The folder ${missing} is not there any more — a worktree or checkout removed since the link was drawn?`,
		);
		if (path.length > missing.length + 1)
			suffix = path.slice(missing.length + 1);
	}
	if (suffix !== undefined) {
		const elsewhere: string[] = [];
		for (const root of roots) {
			if (elsewhere.length >= ALTERNATIVES_MAX) break;
			const candidate = posix.join(root, suffix);
			if (candidate === path) continue;
			if ((await machine.stat(candidate)) === "file") elsewhere.push(candidate);
		}
		if (elsewhere.length > 0)
			lines.push(
				`The same file is at ${elsewhere.join(", ")} (another open Workspace: its main checkout or another worktree) — open it from there.`,
			);
	}
	return lines.join(" ");
}

/** A failure's words, for a message: its own detail or message. */
export function errorWords(error: unknown): string {
	if (error instanceof NamedFailure)
		return error.wire.detail ?? error.wire.summary;
	return error instanceof Error ? error.message : String(error);
}

/**
 * A linked file, looked at on `machine`: there or not (`ResolvedPath`) —
 * or, when the machine, its connection or the probe failed, said as that
 * (`fileUncheckable`, naming `channel`), never as "not found".
 */
export async function checkLinkedFile(
	machine: CanonicalMachine,
	path: string,
	channel: string,
): Promise<ResolvedPath> {
	try {
		return await canonicalise(machine, path);
	} catch (error: unknown) {
		throw fileUncheckable(path, channel, errorWords(error));
	}
}

/**
 * An open in the editor, tried once more when it fails: a connection gone
 * stale is found closed on the second try and the editor reached again
 * (adopted from its socket, or started), as a restart of the terminal side
 * would. A start that failed says itself (its window does); two failures
 * are the editor's, said as such (`fileUnopened`) — the file is there.
 */
export async function openOnceMore<T>(
	open: () => Promise<T>,
	path: string,
	editor: string,
	log: (line: string) => void = (line) => {
		console.warn(line);
	},
): Promise<T> {
	try {
		return await open();
	} catch (first: unknown) {
		if (first instanceof NeovimStartFailure) throw first;
		log(
			`[devhub] opening ${path} in ${editor} failed (${errorWords(first)}); trying once more`,
		);
		try {
			return await open();
		} catch (second: unknown) {
			if (second instanceof NeovimStartFailure) throw second;
			throw fileUnopened(path, editor, errorWords(second));
		}
	}
}
