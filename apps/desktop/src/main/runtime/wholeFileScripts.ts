/**
 * A whole file read or saved on another machine, in one command there
 * (`wholeFile.ts` has what is asked and answered), and the versions of many
 * at once: the scripts, and how their answers are read.
 *
 * They are constant text. A path, a size and a version are arguments, and the
 * bytes are stdin and stdout, so nothing of a file is ever read by the shell.
 * They keep to what POSIX `sh` has and to tools that behave alike on GNU of
 * any age, BusyBox and macOS: no `truncate`, `mv -T` or `readlink -f`, and
 * `stat`, whose options differ, only where `look` does without its answer.
 * Messages are asked for in English (`LC_ALL=C`), which is what
 * `errnoFromMessage` reads.
 *
 * What they ask, in which order, and what they answer is `readHere`'s and
 * `saveHere`'s (`wholeFile.ts`), and `runtime.contract.suite.ts` holds both to
 * it.
 *
 * An answer is a line of words (`say`) and exit 0. Anything else is a failure
 * of the machine's, with the machine's words on stderr.
 */

import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import type { FileAsk, FileFound, FileSaved } from "./wholeFile.js";
import { ANY_VERSION, versionOf } from "./wholeFile.js";
import type { DirectoryEntry } from "../../model/directoryEntry.js";

const FILE_AS_IT_WAS = "ファイルは元のままです。";

/**
 * What `ls` says of a path, as a `case` pattern, when nothing is there: no
 * complaint (a link to nothing), or that there is no such file, which is
 * `meansAbsent`'s two. Any other word is a machine that could not look (not
 * allowed to, a disk that fails, a network drive that has gone), where there
 * may well be something. The end of the message: a name with "no such file" in
 * it is only a name.
 */
export const NOTHING_THERE = `""|*"o such file or directory"|*"ot a directory"`;

/**
 * The shell's `real <path>`: where a path that exists really is. A directory
 * is asked of itself; a file has its folder asked, and is followed first
 * while it is a link (a loop of links is not there, so it never comes here).
 */
export const REAL = [
	`real() {`,
	`  f=$1`,
	`  while [ ! -d "$f" ] && [ -L "$f" ]; do`,
	`    t=$(readlink -- "$f") || return 1`,
	`    case "$t" in /*) f=$t;; *) f=$(dirname -- "$f")/$t;; esac`,
	`  done`,
	`  if [ -d "$f" ]; then (cd -P -- "$f" && pwd -P); return; fi`,
	`  d=$(cd -P -- "$(dirname -- "$f")" && pwd -P) || return 1`,
	`  printf '%s/%s\\n' "\${d%/}" "$(basename -- "$f")"`,
	`}`,
].join("\n");

/** The shell's `sha256`: of what comes on stdin, first in its line. 127 where the machine has no program for it. */
export const SHA256 = `sha256() {
	if command -v sha256sum >/dev/null 2>&1; then sha256sum
	elif command -v shasum >/dev/null 2>&1; then shasum -a 256
	else return 127
	fi
}`;

const COMMON = `LC_ALL=C; export LC_ALL
${SHA256}
say() { printf '%s\\n' "$*"; exit 0; }
# $now: the version (sha256) of what comes on stdin.
digest() {
	now=$(sha256) || { [ $? -eq 127 ] && say unversioned; exit 1; }
	now=\${now%% *}
}
# $now: the version of the file $1.
version() { digest < "$1" || exit 1; }
# The file at $1 as two looks at it are compared: the same one, unwritten in
# between. Its inode, size and time written, as finely as the machine says it:
# the ls of macOS and BusyBox stops at the second, in which a whole file is
# read and written again, and their stat goes on (its options: GNU's, macOS's).
look() {
	ls -ldiLn --full-time -- "$1" 2>/dev/null || ls -ldiLnT -- "$1" 2>/dev/null || ls -ldiLn -- "$1" || return
	at=$(stat -Lc %y -- "$1" 2>/dev/null) || at=$(stat -Lf %Fm -- "$1" 2>/dev/null) || at=
	printf '%s\\n' "$at"
}
# Nothing is at $1: or it could not be looked at, which is a failure.
absent() {
	why=$(ls -ldL -- "$1" 2>&1 >/dev/null) || :
	case $why in ${NOTHING_THERE}) ;; *) printf '%s\\n' "$why" >&2; exit 1;; esac
}
`;

/** What is at `path` (`Runtime.stat`). */
export const KIND_AT = `${COMMON}
if [ -d "$1" ]; then say directory; fi
if [ -e "$1" ]; then say file; fi
absent "$1"
say absent
`;

/**
 * What `READ_FILE` ends in when what it sent is what is there; a space and
 * the file's own path (`REAL`) follow where that is another.
 */
const KEPT = "\nkept";

/**
 * Read a file: `path at-most unless`. Its bytes follow the line that says
 * their number, and `KEPT` follows them unless it was written meanwhile.
 */
export const READ_FILE = `${COMMON}
${REAL}
file=$1 most=$2 unless=$3
if [ -d "$file" ]; then say directory; fi
if [ ! -e "$file" ]; then absent "$file"; say absent; fi
[ -f "$file" ] || say special
before=$(look "$file") || exit 1
size=$(wc -c < "$file") || exit 1
size=$(($size))
[ "$size" -le "$most" ] || say large "$size"
if [ -n "$unless" ]; then
	version "$file"
	if [ "$unless" = '${ANY_VERSION}' ] || [ "$unless" = "$now" ]; then say same "$now"; fi
fi
printf 'bytes %s\\n' "$size"
head -c "$((size + 1))" < "$file" || exit 1
[ "$(look "$file")" = "$before" ] || exit 0
printf '\\nkept'
own=$(real "$file" 2>/dev/null) || exit 0
[ "$own" = "$file" ] || printf ' %s' "$own"
exit 0
`;

/**
 * The versions of what is at many paths: `most`, then each path after the
 * word for what it is followed as (`file`, `folder`). A line for each, in
 * their order: its version, `absent`, or a word that is neither where it
 * cannot be told so (no file, one of more than `most` bytes, not allowed).
 * A folder's version is that of its listing as `ls -A1p` has it
 * (`listingVersion`).
 */
export const VERSIONS = `${COMMON}
most=$1
shift
one() (
	if [ "$1" = folder ]; then
		all=$(ls -A1p -- "$2/" 2>/dev/null) || exit 1
		printf '%s\\n' "$all" | { digest; say "$now"; }
	elif [ -f "$2" ]; then
		size=$(wc -c < "$2") && [ "$(($size))" -le "$most" ] || exit 1
		version "$2"
		say "$now"
	elif [ ! -e "$2" ]; then absent "$2"; say absent
	else exit 1
	fi
)
while [ $# -gt 1 ]; do
	one "$1" "$2" 2>/dev/null || echo untold
	shift 2
done
`;

/** The version of a folder whose entries are `entries`, as `VERSIONS` says it. */
export function listingVersion(entries: readonly DirectoryEntry[]): string {
	const names = entries.map(({ name, directory }) => ({
		bytes: Buffer.from(name),
		mark: directory ? "/\n" : "\n",
	}));
	names.sort((a, b) => Buffer.compare(a.bytes, b.bytes));
	return versionOf(
		Buffer.concat(
			names.length === 0
				? [Buffer.from("\n")]
				: names.flatMap(({ bytes, mark }) => [bytes, Buffer.from(mark)]),
		),
	);
}

/** How `SAVE_FILE` is told that nothing was at the path. */
const NOTHING = "-";

/**
 * Save a file: `path size over version nonce mode`, the bytes on stdin.
 *
 * A connection cut in the middle ends stdin as its end does, so the bytes are
 * put aside first and counted, and the file is touched only once all of them
 * are on its machine. From there on the save needs no connection, and what
 * ends the commands of a lost one (`cli/hub.go`, `endAll`) does not stop it.
 * The look at the file and the write into it are next to each other.
 */
export const SAVE_FILE = `${COMMON}
file=$1 size=$2 over=$3 saved=$4 aside=\${TMPDIR:-/tmp}/devhub-save.$5 mode=$6
# What stops this comes as two signals: the second must not stop the clearing.
trap 'rm -f -- "$aside"' EXIT
trap 'trap "" HUP INT TERM; exit 1' HUP INT TERM
(umask 077; set -C; : > "$aside") && cat > "$aside" || {
	# Read to its end all the same: a sender cut off says that, not this.
	cat >/dev/null
	say full "\${TMPDIR:-/tmp}"
}
came=$(wc -c < "$aside") || exit 1
[ "$(($came))" -eq "$size" ] || say short
trap '' HUP INT TERM PIPE
made=
created=
if [ -d "$file" ]; then say directory
elif [ -e "$file" ]; then
	[ -f "$file" ] || say special
	if [ "$over" != '${ANY_VERSION}' ]; then
		before=$(look "$file") || exit 1
		version "$file"
		# What is saved is there already: a save whose answer was lost.
		[ "$now" = "$over" ] || [ "$now" = "$saved" ] || say changed
		[ "$(look "$file")" = "$before" ] || say changed
	fi
else
	absent "$file"
	[ "$over" = '${NOTHING}' ] || [ "$over" = '${ANY_VERSION}' ] || say changed
	created=created
	# Only while the name is still free. A link to nothing is written through
	# to the file it names.
	if [ ! -L "$file" ]; then
		if ([ -z "$mode" ] || umask 077; set -C; : > "$file") 2>/dev/null; then made=1
		elif [ -e "$file" ] && [ "$over" != '${ANY_VERSION}' ]; then say changed
		fi
	fi
	# Its mode is on it before any of its bytes are.
	if [ -n "$mode" ] && { [ -n "$made" ] || [ -L "$file" ]; }; then
		(umask 077; : > "$file") && chmod "$mode" "$file" || {
			[ -z "$made" ] || rm -f -- "$file"
			exit 1
		}
	fi
fi
if cat "$aside" > "$file"; then say written $created; fi
# Half of a file made here is nobody's file.
[ -z "$made" ] || rm -f -- "$file"
exit 1
`;

/** `READ_FILE`'s arguments. */
export function readArguments(path: string, ask: FileAsk): readonly string[] {
	return [path, String(ask.atMost), ask.unless ?? ""];
}

/** `SAVE_FILE`'s arguments; the fifth names the file its bytes are put aside in. */
export function saveArguments(
	path: string,
	size: number,
	over: string | null,
	version: string,
	mode: number | undefined,
): readonly string[] {
	return [
		path,
		String(size),
		over ?? NOTHING,
		version,
		randomUUID(),
		mode === undefined ? "" : mode.toString(8).padStart(4, "0"),
	];
}

/** The longest line an answer begins with. */
export const ANSWER_LINE_BYTES = 128;

/** The longest path a machine has (`PATH_MAX`, Linux's). */
const PATH_BYTES = 4096;

/** The most `READ_FILE` sends of a file of at most `atMost` bytes. */
export function answerBytes(atMost: number): number {
	return ANSWER_LINE_BYTES + atMost + 1 + KEPT.length + 1 + PATH_BYTES;
}

/** The bytes `READ_FILE` is about to send, once the line that says so has come. */
export function bytesComing(output: string): number | undefined {
	const size = /(?:^|\n)bytes (\d+)\n/u.exec(output)?.[1];
	return size === undefined ? undefined : Number(size);
}

function words(stdout: Buffer): {
	readonly what: string;
	readonly rest: string;
	readonly body: Buffer;
} {
	const end = stdout.indexOf("\n");
	if (end < 0) throw new Error("the machine's answer about a file has no line");
	const line = stdout.toString("utf8", 0, end);
	const space = line.indexOf(" ");
	return {
		what: space < 0 ? line : line.slice(0, space),
		rest: space < 0 ? "" : line.slice(space + 1),
		body: stdout.subarray(end + 1),
	};
}

function unexpected(what: string): Error {
	return new Error(`the machine answered "${what}" about a file`);
}

/** No tool there can tell one version of a file from another. */
const UNVERSIONED = {
	kind: "refused",
	unversioned: true,
	reason:
		"ファイルのあるマシンに sha256sum も shasum もないため、ファイルが変わったかどうかを調べられません。どちらかを入れてください",
} as const;

export function fileFound(stdout: Buffer): FileFound {
	const { what, rest, body } = words(stdout);
	switch (what) {
		case "absent":
		case "directory":
		case "special":
			return { kind: what };
		case "large":
			return { kind: "large", bytes: Number(rest) };
		case "same":
			return { kind: "same", version: rest };
		case "unversioned":
			return UNVERSIONED;
		case "bytes": {
			const size = Number(rest);
			const end = body.toString("utf8", size);
			const bytes = body.subarray(0, size);
			if (end === KEPT) return { kind: "bytes", bytes };
			return end.startsWith(`${KEPT} `)
				? { kind: "bytes", bytes, real: end.slice(KEPT.length + 1) }
				: { kind: "changing" };
		}
		default:
			throw unexpected(what);
	}
}

/** `said`: the machine's own words on stderr. */
export function fileSaved(
	stdout: Buffer,
	said: string,
	version: string,
): FileSaved {
	const { what, rest } = words(stdout);
	switch (what) {
		case "written":
			return { kind: "written", version, created: rest === "created" };
		case "changed":
		case "directory":
		case "special":
			return { kind: what };
		case "unversioned":
			return UNVERSIONED;
		case "short":
			return {
				kind: "refused",
				reason: `保存する内容が途中までしか届きませんでした。${FILE_AS_IT_WAS}もう一度保存してください`,
			};
		case "full":
			return {
				kind: "refused",
				reason: `保存する内容を先に置く ${rest} に書けません。${FILE_AS_IT_WAS}そのフォルダの空きと権限を確かめてから、もう一度保存してください（${said}）`,
			};
		default:
			throw unexpected(what);
	}
}
