/**
 * Which host names a host key is known for, from the person's known_hosts
 * files: how a `[[ssh.keys]]` entry's `hosts` meets the host key
 * `session-bind@openssh.com` carries (`sshAgent.ts`). That extension names
 * the host by its key, not by a name, so a name in `hosts` is matched as
 * OpenSSH's own `ssh-add -h` matches one: through the keys known_hosts
 * holds for it.
 *
 * Read: `~/.ssh/known_hosts`, `~/.ssh/known_hosts2` and
 * `/etc/ssh/ssh_known_hosts`, `…2`. A line's names are matched as ssh does:
 * plain names and `[name]:port` (any port), `*` and `?` patterns, `!`
 * negations, and hashed names (`|1|salt|hash`, HMAC-SHA1 of the name, which
 * matches `name` on the default port only). `@cert-authority` lines are not
 * a key of the host and are skipped; a `@revoked` key is never a match.
 */

import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The known_hosts files read, in order. */
export function knownHostsFiles(home = homedir()): readonly string[] {
	return [
		join(home, ".ssh", "known_hosts"),
		join(home, ".ssh", "known_hosts2"),
		"/etc/ssh/ssh_known_hosts",
		"/etc/ssh/ssh_known_hosts2",
	];
}

/** One line's key, and the names it is for. */
interface KnownLine {
	readonly patterns: string;
	readonly blob: Buffer;
	readonly revoked: boolean;
}

function readLines(files: readonly string[]): KnownLine[] {
	const lines: KnownLine[] = [];
	for (const file of files) {
		let text: string;
		try {
			text = readFileSync(file, "utf8");
		} catch {
			continue;
		}
		for (const raw of text.split("\n")) {
			const line = raw.trim();
			if (line === "" || line.startsWith("#")) continue;
			const words = line.split(/\s+/u);
			let marker: string | undefined;
			if (words[0]?.startsWith("@") === true) marker = words.shift();
			if (marker === "@cert-authority") continue;
			const [patterns, , key] = words;
			if (patterns === undefined || key === undefined) continue;
			lines.push({
				patterns,
				blob: Buffer.from(key, "base64"),
				revoked: marker === "@revoked",
			});
		}
	}
	return lines;
}

/** A glob of ssh's (`*`, `?`) as a regular expression. */
function globOf(pattern: string): RegExp {
	const escaped = pattern
		.split("")
		.map((character) =>
			character === "*"
				? ".*"
				: character === "?"
					? "."
					: character.replace(/[.+^${}()|[\]\\]/gu, "\\$&"),
		)
		.join("");
	return new RegExp(`^${escaped}$`, "iu");
}

/** Whether one known_hosts pattern list names `name`. */
export function patternsName(patterns: string, name: string): boolean {
	if (patterns.startsWith("|1|")) {
		const [, , salt, hash] = patterns.split("|");
		if (salt === undefined || hash === undefined) return false;
		const mac = createHmac("sha1", Buffer.from(salt, "base64"))
			.update(name)
			.digest("base64");
		return mac === hash;
	}
	let matched = false;
	for (const one of patterns.split(",")) {
		const negated = one.startsWith("!");
		const pattern = negated ? one.slice(1) : one;
		const bracket = /^\[(.+)\]:\d+$/u.exec(pattern);
		const host = bracket === null ? pattern : bracket[1]!;
		if (!globOf(host).test(name)) continue;
		if (negated) return false;
		matched = true;
	}
	return matched;
}

/**
 * The names of `names` that `blob` is a known host key of, by the files
 * (`knownHostsFiles`); empty when none, or when the key is revoked.
 */
export function namesOfHostKey(
	blob: Buffer,
	names: readonly string[],
	files: readonly string[] = knownHostsFiles(),
): readonly string[] {
	const lines = readLines(files);
	if (lines.some((line) => line.revoked && line.blob.equals(blob))) return [];
	const keyed = lines.filter((line) => !line.revoked && line.blob.equals(blob));
	return names.filter((name) =>
		keyed.some((line) => patternsName(line.patterns, name)),
	);
}

/**
 * The names a host key is known under, where known_hosts writes them in
 * the clear (a hashed line names nobody): for the approval's sentence.
 */
export function plainNamesOfHostKey(
	blob: Buffer,
	files: readonly string[] = knownHostsFiles(),
): readonly string[] {
	const names = new Set<string>();
	for (const line of readLines(files)) {
		if (line.revoked || !line.blob.equals(blob)) continue;
		if (line.patterns.startsWith("|")) continue;
		for (const one of line.patterns.split(",")) {
			if (one.startsWith("!") || /[*?]/u.test(one)) continue;
			names.add(/^\[(.+)\]:\d+$/u.exec(one)?.[1] ?? one);
		}
	}
	return [...names];
}
