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
import { TAKE_NAME } from "./takeName.js";
import { succeeded } from "../../model/endedWords.js";

/** The folder is there already, a whole one. */
export const SAY_PRESENT = "echo present";

export const saidPresent = (
	result: Pick<ExecResult, "code" | "stdout">,
): boolean =>
	succeeded(result) && result.stdout.toString("utf8").trim() === "present";

/**
 * The start of a script whose `$directory` is the folder: `$staging` is made,
 * for this command alone, with what one that was killed left behind (its
 * process gone, a day ago or more) taken away. Then:
 * - `give_up [why]`: the staging is removed, and the script ends in 1;
 * - `whole <file> <bytes>`: stdin is that file, all of it;
 * - `placed <folder>`: that folder of the staging is `$directory` now (`$wrote`
 *   is `1`), or another command's is, which came since this one began and may
 *   be in use. What was there before is not a whole one, or nobody would send
 *   another: it is moved out of the way.
 */
export const STAGED_FOLDER = [
	TAKE_NAME,
	'was=$(inode "$directory")',
	'staging="$directory.unpacking.$$"',
	'give_up() { rm -rf -- "$staging"; [ "$#" -eq 0 ] || printf "%s\\n" "$1" >&2; exit 1; }',
	"whole() {",
	'\tcat > "$1" || give_up',
	'\t[ "$(($(wc -c < "$1")))" -eq "$2" ] || give_up "the connection ended before all of it had come"',
	"}",
	"placed() {",
	"\twrote=1",
	"\twhile :; do",
	'\t\tif ! there "$directory"; then',
	'\t\t\tsettle "$1" "$directory" && break',
	'\t\t\tthere "$directory" || give_up "$why"',
	"\t\tfi",
	'\t\tnow=$(inode "$directory")',
	'\t\t[ -n "$now" ] || continue',
	'\t\t[ "$now" = "$was" ] || { wrote=; break; }',
	'\t\tif settle "$directory" "$staging.old"; then',
	"\t\t\t# Another's came between the look and the move: back with it.",
	'\t\t\t[ "$(inode "$staging.old")" = "$was" ] || settle "$staging.old" "$directory"',
	'\t\t\trm -rf -- "$staging.old"',
	'\t\telif [ "$(inode "$directory")" = "$was" ]; then give_up "$directory cannot be moved: $why"',
	"\t\tfi",
	"\tdone",
	'\trm -rf -- "$staging"',
	"}",
	'for left in "$directory".unpacking "$directory".unpacking.*; do',
	'\t[ -d "$left" ] && [ -n "$(find "$left" -prune -mtime +0)" ] || continue',
	'\tkill -0 "${left##*.}" 2>/dev/null || rm -rf -- "$left"',
	"done",
	'mkdir -p -- "$staging" || exit 1',
].join("\n");
