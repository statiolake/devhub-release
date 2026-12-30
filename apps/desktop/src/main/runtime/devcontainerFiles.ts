/**
 * What a dev container's build draws in, fixed by its content
 * (`docs/container-workspaces.md`, "Attaching and creating", says which files).
 * The formats are not read: a word of a text that is a path, from the text's
 * own folder, the definition's or the Workspace's, names a file, and a word too
 * many only fixes a file too many.
 */

import type { BuiltContainer } from "./buildLog.js";
import { isBelow } from "../../model/pathWithin.js";
import { byCodeUnit } from "../../model/nameOrder.js";
import { sha256Hex } from "../../model/sha256.js";
import { commandTitle } from "../../model/commands.js";
import { Buffer } from "node:buffer";
import { posix } from "node:path";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken, portFailure } from "../terminal/ports.js";
import { machineScript, whyFailed } from "./machineScript.js";
import type { ExecLimits, Runtime } from "./runtime.js";
import { withFolder } from "./worktreeMount.js";
import { isAbsolutePath } from "../../model/pathNames.js";
import { STDERR_KEPT } from "../../model/programSaid.js";
import { succeeded } from "../../model/endedWords.js";

export interface DrawnIn {
	readonly definition: string | undefined;
	readonly digest: string;
	/** Too large, not readable or too many: only their size is in `digest`. */
	readonly unread: readonly string[];
}

/** The largest file read, and the most of all of them. */
const FILE_BYTES = 1024 * 1024;
const ALL_BYTES = 16 * 1024 * 1024;
const FILES = 1000;
const WORD_LENGTH = 1024;
const READ_TIMEOUT_MS = 60_000;

const LIMITS: ExecLimits = {
	// Base64, with the paths.
	stdoutBytes: 2 * ALL_BYTES,
	stderrBytes: STDERR_KEPT,
	overflow: {
		kind: "fail",
		failure: () =>
			new Error(
				"the files a dev container is built from are more than DevHub reads",
			),
	},
};

/**
 * The files among the paths on stdin and all of those in `$4`, each once: its
 * path, then `=` and its content in base64, or `-` and its size when it is
 * larger than `$1`, cannot be read, or is past `$2` bytes or `$3` files.
 */
const READ_SCRIPT = [
	"most=$1; left=$2; files=$3",
	'{ cat; if [ -n "$4" ] && [ -d "$4" ]; then find -L "$4" -type f 2>/dev/null; fi; } |',
	"while IFS= read -r path; do",
	'  [ -f "$path" ] || continue',
	'  size=$(wc -c 2>/dev/null <"$path") || size=0',
	"  size=$((size))",
	"  printf '%s\\n' \"$path\"",
	'  if [ -r "$path" ] && [ "$files" -gt 0 ] && [ "$size" -le "$most" ] && [ "$size" -le "$left" ]; then',
	"    left=$((left - size)); files=$((files - 1))",
	"    printf '='; base64 <\"$path\" | tr -d '\\n'; echo",
	"  else",
	"    printf -- '-%s\\n' \"$size\"",
	"  fi",
	"done",
].join("\n");

/** The parts of a line a path may be: between blanks, quotes and what shells, JSON and YAML put around a word. */
const WORD = /[^\s"'`;&|()<>{}[\],=:]+/gu;

function* named(
	text: string,
	path: string,
	{ root: folder, configFile }: Omit<BuiltContainer, "machine">,
): Generator<string> {
	const from = new Set([
		posix.dirname(path),
		posix.dirname(configFile),
		folder,
	]);
	const here = withFolder(text, folder).replaceAll(
		"${workspaceFolder}",
		() => folder,
	);
	// A whole string too: a path may have a blank in it.
	const quoted = Array.from(
		here.matchAll(/"((?:[^"\\\n]|\\.)*)"/gu),
		([whole, inside]) => {
			try {
				return String(JSON.parse(whole));
			} catch {
				return inside ?? "";
			}
		},
	);
	quoted.push(
		...[here, ...quoted].flatMap((one) =>
			Array.from(one.matchAll(/'([^'\n]*)'/gu), ([, inside]) => inside ?? ""),
		),
	);
	const words = [here, ...quoted].flatMap((one) => one.match(WORD) ?? []);
	for (const word of new Set([...quoted, ...words])) {
		if (
			word === "" ||
			word.length > WORD_LENGTH ||
			word.includes("\n") ||
			word.includes("\0")
		)
			continue;
		// By an absolute path only what is in the folder: `/bin/sh` is the machine's.
		if (isAbsolutePath(word)) {
			const path = posix.normalize(word);
			if (isBelow(path, folder)) yield path;
		} else for (const base of from) yield posix.join(base, word);
	}
}

export async function drawnIn(
	machine: Pick<Runtime, "exec">,
	folder: string,
	configFile: string,
): Promise<DrawnIn> {
	const asked = new Set<string>([configFile]);
	const files = new Map<string, string>();
	const unread: string[] = [];
	let definition: string | undefined;
	let next = [
		configFile,
		// Read by the CLI and by Compose without being named.
		posix.join(posix.dirname(configFile), ".devcontainer-lock.json"),
		posix.join(folder, ".env"),
	];
	let bytes = ALL_BYTES;
	// All of it: the CLI wants a feature of the folder's own there.
	let directory = posix.join(folder, ".devcontainer");
	while (next.length > 0) {
		const result = await machine.exec({
			argv: machineScript(READ_SCRIPT, [
				String(FILE_BYTES),
				String(bytes),
				String(FILES - files.size),
				directory,
			]),
			stdin: Buffer.from(`${next.join("\n")}\n`),
			deadline: OperationDeadline.in(READ_TIMEOUT_MS),
			cancel: new CancellationToken(),
			limits: LIMITS,
		});
		if (!succeeded(result))
			throw portFailure("failed", {
				reason: {
					message: `The files ${configFile} is built from could not be read, so nothing was built: ${whyFailed(result)}. Reopen in Container again.`,
					shown: `${configFile} のビルドに使うファイルを読めなかったため、ビルドしませんでした（${whyFailed(result)}）。「${commandTitle("reopen_in_container")}」をもう一度実行してください。`,
				},
			});
		directory = "";
		next = [];
		const lines = result.stdout.toString("utf8").split("\n");
		for (let at = 0; at + 1 < lines.length; at += 2) {
			const path = lines[at]!;
			const said = lines[at + 1]!;
			if (files.has(path)) continue;
			asked.add(path);
			if (!said.startsWith("=")) {
				files.set(path, said);
				unread.push(path);
				continue;
			}
			const content = Buffer.from(said.slice(1), "base64");
			bytes -= content.length;
			files.set(path, sha256Hex(content));
			const text = content.toString("utf8");
			if (path === configFile) definition = text;
			for (const one of named(text, path, { root: folder, configFile }))
				if (!asked.has(one)) {
					asked.add(one);
					next.push(one);
				}
			const environment = posix.join(posix.dirname(path), ".env");
			if (!asked.has(environment)) {
				asked.add(environment);
				next.push(environment);
			}
		}
	}
	return {
		definition,
		digest: sha256Hex(
			JSON.stringify([...files].sort(([a], [b]) => byCodeUnit(a, b))),
		),
		unread,
	};
}
