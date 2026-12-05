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
		`  printf '%s\\n' "DevHub keeps its files only in a directory of this login's own, and this is a link or a file in the folder's place: $(ls -ld -- "$devhub_dir"). Move it out of the way, and DevHub makes the folder" >&2`,
		`  exit 1`,
		`fi`,
		`if [ -z "$(find "$devhub_dir" -prune -user "$(id -u)" \\( -perm 700 -o -perm 2700 \\))" ]; then`,
		// The name in the command quoted as one shell word, a quote in it too.
		`  devhub_quoted=$(printf '%s' "$devhub_dir" | sed "s/'/'\\\\\\\\''/g")`,
		`  printf '%s\\n' "DevHub keeps its files only in a directory of this login's own that no one else can read or write (mode 0700), and this is not one: $(ls -ld -- "$devhub_dir"). Make it one with: chmod 700 '$devhub_quoted' (if it is this login's own directory)" >&2`,
		`  exit 1`,
		`fi`,
	];
}
