/**
 * Why a file a link named is not there to open, in words the person can act on
 * (`fileNotFound`'s detail;
 * docs/agent-gui.md, "File paths are links").
 */

import { fileUncheckable } from "../../model/requestRefusals.js";
import { posix } from "node:path";
import {
	canonicalise,
	type CanonicalMachine,
	deepestExisting,
	type ResolvedPath,
} from "../cli/canonical.js";
import { machinePrefix, type MachineNames } from "../../model/machineName.js";
import {
	errorWords,
	fileNotFound,
	folderNotFile,
} from "../../model/failure.js";
import { pathBelow, isBelow } from "../../model/pathWithin.js";
import { selfAndAncestors, stripSlashes } from "../../model/pathNames.js";

export interface GoneMachine extends CanonicalMachine {
	readonly names: MachineNames;
}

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
	const folders = selfAndAncestors(posix.dirname(path));
	const found = await deepestExisting(machine, folders);
	const at = found?.index ?? folders.length - 1;
	const above = folders[at]!;
	// A link to nothing is no folder.
	const missing =
		found === undefined || "link" in found ? above : (folders[at - 1] ?? path);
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

/** `path`, looked at as `target`. */
export async function requireFile(
	target: ResolvedPath,
	machine: GoneMachine,
	path: string,
	options: Parameters<typeof notThereDetail>[2],
): Promise<void> {
	if (target.kind === "absent")
		throw fileNotFound(path, await notThereDetail(machine, path, options));
	if (target.kind === "directory") throw folderNotFile(target.path);
}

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
