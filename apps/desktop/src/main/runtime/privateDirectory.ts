/**
 * A directory DevHub keeps its own files in on a machine — the launch
 * scripts' scratch, the copies of secrets — as lines for `sh`: made if it is
 * not there (`mkdir -p -m 700`), and refused unless it is a directory (not a
 * symlink to one), this login's own, and no one else's to read or write.
 *
 * Its mode is 0700, or 2700: a parent with setgid on gives a new directory
 * its bit, and the bit lets no one else in. Anything looser is refused with
 * what it is and how to make it right, and never loosened past or tightened
 * behind the person's back.
 */

import { PRIVATE_FOLDER, isOpenToOthers } from "../../model/atomicFile.js";
import { chmodSync, mkdirSync, statSync } from "node:fs";
import { Refusal } from "../../model/refusal.js";

const OWN_FOLDER_ONLY =
	"DevHub は自分のファイルを、このログイン自身のフォルダにだけ置きます。";
const MOVE_IT_AWAY = "これをほかへ移せば、DevHub がフォルダを作ります。";

/**
 * The lines, for a directory named by `path`: one shell word, quoted
 * (`shellQuote`) or a `"$var"`. It is read once into a variable of its own,
 * and only that variable, in double quotes, is used after: a path with a
 * space, a `$` or a backquote in it is a name, never run.
 */
export function privateDirectoryLines(path: string): string[] {
	return [
		`devhub_dir=${path}`,
		`mkdir -p -m 700 -- "$devhub_dir" || exit 1`,
		`if [ -L "$devhub_dir" ] || [ ! -d "$devhub_dir" ]; then`,
		`  printf '%s\\n' "${OWN_FOLDER_ONLY}フォルダの場所にあるのはリンクかファイルです: $(ls -ld -- "$devhub_dir")。${MOVE_IT_AWAY}" >&2`,
		`  exit 1`,
		`fi`,
		`if [ -z "$(find "$devhub_dir" -prune -user "$(id -u)" \\( -perm 700 -o -perm 2700 \\))" ]; then`,
		// The name in the command quoted as one shell word, a quote in it too.
		`  devhub_quoted=$(printf '%s' "$devhub_dir" | sed "s/'/'\\\\\\\\''/g")`,
		`  printf '%s\\n' "DevHub は自分のファイルを、このログイン自身の、ほかの人が読み書きできないフォルダ (mode 0700) にだけ置きます。このフォルダはそうなっていません: $(ls -ld -- "$devhub_dir")。このログイン自身のフォルダなら、chmod 700 '$devhub_quoted' で権限を直してください。" >&2`,
		`  exit 1`,
		`fi`,
	];
}

/**
 * The same directory on this machine, for what is DevHub's alone: a socket is
 * reached by whoever reaches its directory. Made if it is not there; one that
 * is must be this login's own, and is shut to everybody else if it was not. A
 * link the person made to a folder of their own is that folder. For a path
 * whose last folder is DevHub's.
 */
export function privateDirectory(path: string): void {
	mkdirSync(path, { recursive: true, mode: PRIVATE_FOLDER });
	const found = statSync(path);
	if (found.uid !== process.getuid?.())
		throw new Refusal(
			`${OWN_FOLDER_ONLY}${path} は別のユーザーのものです。${MOVE_IT_AWAY}`,
		);
	if (isOpenToOthers(found.mode)) chmodSync(path, PRIVATE_FOLDER);
}
