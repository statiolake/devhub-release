/**
 * Reading `~/.ssh/config`, and the files it includes; what they mean is in
 * `model/sshConfig.ts`.
 *
 * A file that cannot be read is not an error: `~/.ssh/config` is optional, and
 * `Include ~/.ssh/config.d/*` matching nothing is what an empty directory looks
 * like.
 *
 * Two bounds, since the files are not DevHub's: `Include` can include a file
 * that includes it back, so a file is read once; and a glob that matches a
 * thousand files is a picker nobody can read.
 */

import { readFile } from "node:fs/promises";
import { glob } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
	collectSshHosts,
	parseSshConfig,
	type SshConfigContents,
	type SshConfigHost,
} from "../../model/sshConfig.js";
import { expandHome } from "../../model/homePath.js";
import { failureText } from "../../model/failure.js";
import { isMissing } from "../../model/isMissing.js";
import { isAbsolutePath } from "../../model/pathNames.js";

/** OpenSSH's own limit. */
const MAX_INCLUDE_DEPTH = 16;
/** However the globs are written. */
const MAX_FILES = 64;

export function sshConfigPath(home = homedir()): string {
	return join(home, ".ssh", "config");
}

function includeRoot(home: string): string {
	return join(home, ".ssh");
}

/**
 * Every host `~/.ssh/config` and its includes name, in the order OpenSSH would
 * read them: an included file's at the point its `Include` appeared. The order
 * is the precedence (`collectSshHosts`).
 */
export async function readSshHosts(
	home = homedir(),
): Promise<readonly SshConfigHost[]> {
	const seen = new Set<string>();
	const files: SshConfigContents[] = [];
	await readInto(sshConfigPath(home), home, 0, seen, files);
	return collectSshHosts(files);
}

async function readInto(
	path: string,
	home: string,
	depth: number,
	seen: Set<string>,
	files: SshConfigContents[],
): Promise<void> {
	const canonical = resolve(path);
	if (seen.has(canonical)) return;
	if (depth > MAX_INCLUDE_DEPTH || files.length >= MAX_FILES) {
		console.warn(
			`[devhub] ${canonical} was not read for SSH hosts: at most ${String(MAX_FILES)} files, ${String(MAX_INCLUDE_DEPTH)} includes deep, are`,
		);
		return;
	}
	seen.add(canonical);

	let text: string;
	try {
		text = await readFile(canonical, "utf8");
	} catch (error: unknown) {
		if (!isMissing(error))
			console.warn(
				`[devhub] ${canonical} was not read for SSH hosts: ${failureText(error)}`,
			);
		return;
	}

	const contents = parseSshConfig(text);
	files.push(contents);
	for (const include of contents.includes) {
		for (const included of await matchInclude(include.pattern, home)) {
			await readInto(included, home, depth + 1, seen, files);
		}
	}
}

/** Sorted, so that a read is reproducible. */
async function matchInclude(
	pattern: string,
	home: string,
): Promise<readonly string[]> {
	const expanded = expandHome(pattern, home);
	const absolute = isAbsolutePath(expanded)
		? expanded
		: join(includeRoot(home), expanded);
	const matched: string[] = [];
	try {
		for await (const entry of glob(absolute)) {
			matched.push(entry);
			if (matched.length >= MAX_FILES) break;
		}
	} catch {
		// A pattern that matches nothing, or a directory that cannot be listed.
		return [];
	}
	return matched.sort();
}
