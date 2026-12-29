/**
 * Why a file a link named is not there to open, in words the person can act
 * on (`fileNotFound`'s detail): the absolute path looked for and on which
 * machine, the folder it was from, whether the file alone is gone or a
 * whole folder above it (a worktree or checkout removed since the link was
 * drawn), and where else the same file is — the same path under another
 * open Workspace (the repository's main checkout, another agent's worktree).
 */

import { fileUncheckable } from "../../model/requestRefusals.js";
import { posix } from "node:path";
import { canonicalise, type ResolvedPath } from "../cli/canonical.js";
import type { CanonicalMachine as CanonicalMachine } from "../cli/canonical.js";
import { type FileKind } from "../runtime/runtime.js";
import { machinePrefix, type MachineNames } from "../../model/machineName.js";
import {
	failureText,
	fileNotFound,
	folderNotFile,
	NamedFailure,
} from "../../model/failure.js";
import { pathBelow, isBelow } from "../../model/pathWithin.js";
import { stripSlashes } from "../../model/pathNames.js";

/** As much of a machine as the answer needs. */
export interface GoneMachine {
	readonly stat: (path: string) => Promise<FileKind>;
	readonly names: MachineNames;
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
	const roots = [...new Set(options.roots.map(stripSlashes))];
	// The deepest folder above it that is there, and the first one under it
	// that is not.
	let missing = path;
	let above = posix.dirname(path);
	while (above !== missing && (await machine.stat(above)) === "absent") {
		missing = above;
		above = posix.dirname(above);
	}
	const lines = [
		`${options.base === undefined ? "" : `${options.base} を起点に、`}${machinePrefix(machine.names)}${path} を探しました。`,
	];
	let suffix: string | undefined;
	if (missing === path) {
		lines.push(
			`フォルダ ${above} はありますが、ファイルがありません。リンクができた後に、名前が変わったか削除されたと考えられます。`,
		);
		const holder = roots
			.filter((root) => isBelow(path, root))
			.sort((a, b) => b.length - a.length)[0];
		if (holder !== undefined) suffix = pathBelow(path, holder);
	} else {
		lines.push(
			`フォルダ ${missing} がもうありません。リンクができた後に、ワークツリーかチェックアウトが削除されたと考えられます。`,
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
				`同じファイルが ${elsewhere.join(", ")} にあります（開いている別のワークスペースの、メインのチェックアウトか別のワークツリー）。そちらから開いてください。`,
			);
	}
	return lines.join("");
}

/** Refuses `path`, looked at as `target`, when it is not there (`fileNotFound`), with why, or is a folder (`folderNotFile`). */
export async function requireFile(
	target: ResolvedPath,
	machine: GoneMachine,
	path: string,
	options: Parameters<typeof notThereDetail>[2],
): Promise<void> {
	if (!target.exists)
		throw fileNotFound(path, await notThereDetail(machine, path, options));
	if (target.isDirectory) throw folderNotFile(target.path);
}

/** A failure's words, for a message: its own detail or message. */
export function errorWords(error: unknown): string {
	if (error instanceof NamedFailure)
		return error.wire.detail ?? error.wire.summary;
	return failureText(error);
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
