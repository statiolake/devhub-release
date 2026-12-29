/**
 * How a folder of DevHub's gets its name on a machine it is sent to: a tool, an
 * extension, the extension host, each named by its version or digest, so that
 * one there is a whole one. What is sent is written beside it, in a folder of
 * this command's own, and gets the name by the rename that ends a whole write.
 *
 * Two DevHubs (or one, whose connection dropped while its command went on)
 * may be putting the same folder there at once, so neither writes in the
 * other's. And what comes on stdin ends early, without a failure, when the
 * connection drops: `tar` notices, and a file that is only copied is held to
 * its length (`whole`).
 */

import type { ExecResult } from "./runtime.js";

/** What a script says where the folder is there already, a whole one: nothing need be sent. */
export const SAY_PRESENT = "echo present";

/** Whether a script ended with that. */
export const saidPresent = ({
	code,
	stdout,
}: Pick<ExecResult, "code" | "stdout">): boolean =>
	code === 0 && stdout.toString("utf8").trim() === "present";

/**
 * The start of a script whose `$directory` is the folder: `$staging` is made,
 * for this command alone, with what one that was killed left behind (its
 * process gone, a day ago or more) taken away. Then:
 *
 * - `give_up [why]`: the staging is removed, and the script ends in 1;
 * - `whole <file> <bytes>`: stdin is that file, all of it;
 * - `placed <folder>`: that folder of the staging is `$directory` now.
 */
export const STAGED_FOLDER = [
	'staging="$directory.unpacking.$$"',
	'give_up() { rm -rf -- "$staging"; [ "$#" -eq 0 ] || printf "%s\\n" "$1" >&2; exit 1; }',
	"whole() {",
	'\tcat > "$1" || give_up',
	'\t[ "$(($(wc -c < "$1")))" -eq "$2" ] || give_up "the connection ended before all of it had come"',
	"}",
	'placed() { rm -rf -- "$directory" && mv -- "$1" "$directory" || give_up; rm -rf -- "$staging"; }',
	'for left in "$directory".unpacking "$directory".unpacking.*; do',
	'\t[ -d "$left" ] && [ -n "$(find "$left" -prune -mtime +0)" ] || continue',
	'\tkill -0 "${left##*.}" 2>/dev/null || rm -rf -- "$left"',
	"done",
	'mkdir -p -- "$staging" || exit 1',
].join("\n");
