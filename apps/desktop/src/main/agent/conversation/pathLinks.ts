/**
 * Which of the paths a GUI conversation's text names are files, on the Agent's
 * machine (`docs/agent-gui.md`, "File paths are links").
 */

import { briefly } from "../../runtime/briefly.js";
import { splitLines } from "../../../model/lineDiff.js";
import { succeeded } from "../../../model/endedWords.js";
import { commandRefusal, machineScript } from "../../runtime/machineScript.js";
import { posix } from "node:path";
import { type Runtime } from "../../runtime/runtime.js";
import { machinePrefix } from "../../../model/machineName.js";
import { joined } from "../../../model/japaneseSpacing.js";
import { Refusal } from "../../../model/refusal.js";
import { expandHome, isBelowHome } from "../../../model/homePath.js";
import { isAbsolutePath } from "../../../model/pathNames.js";

export type PathMachine = Pick<Runtime, "exec" | "home" | "names">;

/** At most this many paths to one `/bin/sh`, so its argv stays well inside `ARG_MAX`. */
const PER_SHELL = 250;
const TIMEOUT_MS = 15_000;

const SCRIPT = 'for p do if [ -f "$p" ]; then echo 1; else echo 0; fi; done';

/**
 * Each of `paths` as the absolute path of the file it names on `machine`, or
 * `null` when it names none. A relative path with no `cwd` is a broken promise
 * of the page's.
 */
export async function resolvePathCandidates(
	machine: PathMachine,
	cwd: string | undefined,
	paths: readonly string[],
): Promise<readonly (string | null)[]> {
	const home = paths.some(isBelowHome) ? await machine.home() : undefined;
	const absolute = paths.map((path) => absoluteOf(path, cwd, home));
	const answers: (string | null)[] = [];
	for (let at = 0; at < absolute.length; at += PER_SHELL) {
		const batch = absolute.slice(at, at + PER_SHELL);
		const files = await filesAmong(machine, batch);
		batch.forEach((path, index) => {
			answers.push(files[index] ? path : null);
		});
	}
	return answers;
}

function absoluteOf(
	path: string,
	cwd: string | undefined,
	home: string | undefined,
): string {
	if (path.includes("\0") || path === "") {
		throw new Error(`${JSON.stringify(path)} is not a path`);
	}
	if (isAbsolutePath(path)) return posix.normalize(path);
	if (isBelowHome(path)) {
		if (home === undefined) throw new Error(`no home to resolve ${path} in`);
		return posix.normalize(expandHome(path, home));
	}
	if (cwd === undefined || !isAbsolutePath(cwd)) {
		throw new Error(
			`${path} is relative, and the conversation named no directory it is relative to`,
		);
	}
	return posix.join(cwd, path);
}

async function filesAmong(
	machine: PathMachine,
	paths: readonly string[],
): Promise<readonly boolean[]> {
	const result = await machine.exec({
		argv: machineScript(SCRIPT, paths, "devhub-path-links"),
		...briefly(TIMEOUT_MS),
	});
	if (!succeeded(result)) {
		const failed = `${joined("DevHub は", machinePrefix(machine.names, "で"))}、会話中のどのパスがファイルかを確かめられませんでした`;
		throw commandRefusal(failed, result);
	}
	const lines = splitLines(result.stdout.toString("utf8"));
	if (lines.length !== paths.length) {
		throw new Refusal(
			`${machinePrefix(machine.names)}/bin/sh に ${paths.length} 個のパスを尋ねましたが、答えは ${lines.length} 個でした`,
		);
	}
	return lines.map((line) => line === "1");
}
