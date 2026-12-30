/**
 * How every script that puts something at a name on a machine takes that name.
 *
 * What is put at a path never replaces what is there. A name is taken by
 * making something new of it, which the system does for one asker alone
 * (`claim`): an empty file, which the file then replaces, or a folder that is
 * filled. `mv -n` does not do for a file: on macOS, in BusyBox and in GNU's
 * before 9 it looks first and renames after, over whatever came between the
 * two. A folder is moved by `mv -n`, which can replace nothing but an empty
 * folder, and is taken out again of one it went into because the name became
 * one meanwhile (`settle`).
 *
 * Killed between the two steps, a file is where it was, whole, and an empty
 * one is at the new name.
 *
 * It keeps to what POSIX `sh`, GNU of any age, BusyBox and macOS share.
 */
export const TAKE_NAME = `# Something is at $1, if only a link to nothing.
there() { [ -e "$1" ] || [ -L "$1" ]; }
inode() { ls -di -- "$1" 2>/dev/null | { read -r one rest; printf %s "$one"; }; }
# Whether $1 is a folder itself, not a link to one.
folder() { [ -d "$1" ] && [ ! -L "$1" ]; }
# Make $2, an empty $1 (file, folder, closed-folder: nobody else's to look
# into), whose name nothing had a moment ago. 1: it could not. 2: something
# has it now.
claim() {
	case $1 in
	folder) why=$(mkdir -- "$2" 2>&1);;
	closed-folder) why=$(umask 077; mkdir -- "$2" 2>&1);;
	*) why=$( (set -C; : > "$2") 2>&1);;
	esac && return 0
	if there "$2"; then return 2; fi
	return 1
}
# Put $1 at $2, where nothing was a moment ago. 1: it could not. 2: something
# is there now, and both are as they were.
settle() {
	if ! folder "$1"; then
		claim file "$2" || return $?
		why=$(mv -f -- "$1" "$2" 2>&1) && return 0
		# $1 went meanwhile: the empty file stands for nothing either.
		if there "$1" || { [ ! -L "$2" ] && [ ! -s "$2" ]; }; then rm -f -- "$2" 2>/dev/null; fi
		return 1
	fi
	self=$(inode "$1")
	why=$(LC_ALL=C mv -n -- "$1" "$2" 2>&1) || {
		case $why in *"not replacing"*|*"irectory not empty"|*"ile exists") return 2;; esac
		return 1
	}
	if there "$1"; then return 2; fi
	inside=$2/\${1##*/}
	[ -n "$self" ] && [ "$(inode "$inside")" = "$self" ] || return 0
	why=$(mv -n -- "$inside" "$1" 2>&1) || return 1
	return 2
}`;
