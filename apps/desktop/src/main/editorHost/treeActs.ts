/**
 * What the file tree does to files, as one command on their machine: making,
 * renaming, moving, copying and deleting, and where a path really is.
 *
 * One script for every machine, this one included. All that can refuse an act
 * is looked at in the command that acts: a path that resolves (symbolic links
 * followed) outside the root, a name that is taken, a folder into itself,
 * nothing there. So nothing is asked first and acted on later, and an act on
 * another machine is one round trip, whatever number of paths it is on.
 *
 * The script is constant text. Paths are its arguments, so no name is ever
 * read by the shell; and what became of each is answered in order, in fields
 * that end in a NUL, the one byte no name holds.
 *
 * The connection to it going away does not stop it: an act whose answer was
 * lost was done, or is under way, or never began, and is said to be so.
 */

import { withoutStop } from "../../model/cutText.js";
import {
	machineScript,
	whyFailed,
	unknownAnswer,
} from "../runtime/machineScript.js";
import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import type { EditorTreeOpWire } from "../../ipc/editorFiles.js";
import { baseName, tidyPath, isAbsolutePath } from "../../model/pathNames.js";
import {
	intoItself,
	transferPlan,
	type TransferWay,
	TRANSFER_WORDS,
} from "../../model/fileTreeCommands.js";
import { failureText } from "../../model/failure.js";
import { PROBE_LIMITS } from "../runtime/remoteScript.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { batches } from "../runtime/filesByCommand.js";
import { NOT_ALLOWED } from "../runtime/wholeFileScripts.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";

/**
 * An act on paths under `root`, never on the root itself: the tree's own
 * (`EditorTreeOpWire`), a delete for good (`remove`: a workspace edit's), and
 * a look at where paths are, for an act that is not the machine's (`place`:
 * the Trash's).
 */
export type FileTreeAct =
	| Exclude<EditorTreeOpWire, { readonly kind: "trash" }>
	| (Omit<Extract<EditorTreeOpWire, { readonly kind: "trash" }>, "kind"> & {
			readonly kind: "remove" | "place";
	  });

/** What became of one of an act's paths. A move to where it is already is none. */
export type TreeResult =
	/** Done: where it is now. */
	| { readonly kind: "done"; readonly path: string; readonly to: string }
	/** Not done, and why, for the person. */
	| { readonly kind: "refused"; readonly path: string; readonly reason: string }
	/** The machine could not: its own words. */
	| { readonly kind: "failed"; readonly path: string; readonly reason: string };

/** How long the machine may take to begin. */
const BEGIN_TIMEOUT_MS = 30_000;
/** How long one path may take once it has: a copy or a delete is of a whole folder. */
const PATH_TIMEOUT_MS = 10 * 60_000;

/**
 * How `TREE_ACT_SCRIPT` is told which act. `rename-case`: only the case of the
 * last name changes. `copy-in`: from outside the root.
 */
type ScriptAct =
	| "create-file"
	| "create-folder"
	| "rename"
	| "rename-case"
	| "move"
	| "copy"
	| "copy-in"
	| "remove"
	| "place";

/**
 * `act root other nonce path…`, `other` being the folder of a move or a copy
 * and the new path of a rename. Paths are absolute and plain: no `.`, no
 * `..`, no `/` twice or at the end.
 *
 * What is at a path and what is put there are looked at and done next to each
 * other, and what is put there never replaces: a name that was free a moment
 * ago is made with no-clobber, or taken with `mv -n`. A copied file is
 * made whole under a name of its own first, so its place gets all of it or
 * nothing. A folder copied or moved to a name that became a folder meanwhile
 * goes into that folder.
 *
 * A disk that ignores case (a Mac's default) has something at `foo` when
 * `Foo` is there, and it is `Foo` itself: a rename that changes only the
 * case of the last name is done when both names are one file and the folder
 * has only the old one (`own`). Two files, two hard links of one file
 * included, are both in the folder, and the new name is taken.
 *
 * It keeps to what GNU of any age, BusyBox and macOS share.
 */
export const TREE_ACT_SCRIPT = `LC_ALL=C; export LC_ALL
trap '' HUP INT TERM PIPE
exec </dev/null
nl='
'
act=$1 root=$2 other=$3 aside=.devhub-copy-$4
shift 4
say() { printf '%s\\0%s\\0' "$1" "$2"; }
# The first line of what a tool said.
failed() { say failed "\${why%%"$nl"*}"; }
# Something is at $1, if only a link to nothing.
there() { [ -e "$1" ] || [ -L "$1" ]; }
# $found: whether something is at $1. 1 when DevHub may not look.
look() {
	found=1
	if there "$1"; then return 0; fi
	found=
	why=$(ls -ld -- "$1" 2>&1 >/dev/null) || :
	case $why in ${NOT_ALLOWED}) return 1;; esac
	return 0
}
# $real: where $1 really is ("" for /): the deepest folder of it that is
# there, resolved, and the rest as it is written.
resolve() {
	at=$1
	rest=
	while [ -n "$at" ] && [ ! -d "$at" ]; do
		look "$at" || return 1
		rest=/\${at##*/}$rest
		at=\${at%/*}
	done
	real=$(cd -- "\${at:-/}" 2>&1 && pwd -P && echo .) || {
		why=$(ls -ld -- "$at/." 2>&1 >/dev/null) || :
		[ -n "$why" ] || why=$real
		return 1
	}
	real=\${real%"$nl".}
	[ "$real" != / ] || real=
	real=$real$rest
}
# $real: $1 itself, a link not followed, in its folder as it really is.
place() {
	resolve "\${1%/*}" || return 1
	real=$real/\${1##*/}
}
# Whether $1 is under the root, and not the root.
under() {
	case $1 in "$top"/?*) return 0;; esac
	return 1
}
# Put $1 at $2, where nothing was a moment ago. 1: it could not. 2: something
# is there now, and both are as they were.
settle() {
	why=$(mv -n -- "$1" "$2" 2>&1) || {
		case $why in *"not replacing"*) return 2;; esac
		return 1
	}
	if there "$1"; then return 2; fi
	return 0
}
inode() { ls -di -- "$1" 2>/dev/null | { read -r one rest; printf %s "$one"; }; }
# Whether what is at $2 is $1 itself, by a name its folder does not have.
own() {
	[ "\${1%/*}" = "\${2%/*}" ] && [ "$(inode "$1")" = "$(inode "$2")" ] || return 1
	old= new=
	for one in "\${1%/*}"/* "\${1%/*}"/.*; do
		case $one in
		"$1") old=1;;
		"$2") new=1;;
		esac
	done
	[ -n "$old" ] && [ -z "$new" ]
}
create() {
	place "$1" || { failed; return; }
	under "$real" || { say outside "$1"; return; }
	look "$real" || { failed; return; }
	[ -z "$found" ] || { say taken "$1"; return; }
	why=$(mkdir -p -- "\${real%/*}/" 2>&1) || { failed; return; }
	case $act in
	create-folder) why=$(mkdir -- "$real" 2>&1);;
	*) why=$( (set -C; : > "$real") 2>&1);;
	esac && { say done; return; }
	if there "$real"; then say taken "$1"; else failed; fi
}
rename() {
	place "$1" || { failed; return; }
	under "$real" || { say outside "$1"; return; }
	from=$real
	place "$other" || { failed; return; }
	under "$real" || { say outside "$other"; return; }
	look "$from" || { failed; return; }
	[ -n "$found" ] || { say gone "$1"; return; }
	look "$real" || { failed; return; }
	if [ -n "$found" ]; then
		[ "$act" = rename-case ] && own "$from" "$real" || { say taken "$other"; return; }
	fi
	case $real in "$from"/*) say inside; return;; esac
	why=$(mkdir -p -- "\${real%/*}/" 2>&1) || { failed; return; }
	what=$from
	if [ -n "$found" ]; then
		# Aside first: mv replaces nothing (-n), not even a file by itself.
		what=\${real%/*}/$aside
		settle "$from" "$what" || { failed; return; }
	fi
	settle "$what" "$real"
	got=$?
	if [ "$got" -ne 0 ] && [ "$what" != "$from" ]; then
		said=$why
		settle "$what" "$from" || { say aside "$what"; return; }
		why=$said
	fi
	case $got in
	0) say done;;
	2) say taken "$other";;
	*) failed;;
	esac
}
# A move or a copy into $folder, under the name $1 has, or when that is taken
# the first that is free of "a copy.txt", "a copy 2.txt" and on, as Finder
# and VS Code name them. The extension begins at the last dot that is not the
# name's first byte.
carry() {
	if [ "$act" = copy-in ]; then
		resolve "$1" || { failed; return; }
		from=$1
	else
		place "$1" || { failed; return; }
		under "$real" || { say outside "$1"; return; }
		from=$real
	fi
	if [ "$act" = move ] && [ "\${real%/*}" = "$folder" ]; then say stay; return; fi
	case $folder/ in "$real"/*) say inside; return;; esac
	look "$from" || { failed; return; }
	[ -n "$found" ] || { say gone "$1"; return; }
	name=\${1##*/}
	case $name in
	?*.*) stem=\${name%.*} after=.\${name##*.};;
	*) stem=$name after=;;
	esac
	what=$from
	if [ "$act" != move ] && { [ -L "$from" ] || [ ! -d "$from" ]; }; then
		what=$folder/$aside
		why=$(cp -R -- "$from" "$what" 2>&1) || {
			failed
			rm -f -- "$what" 2>/dev/null
			return
		}
	fi
	to=$name
	n=0
	while :; do
		look "$folder/$to" || { failed; break; }
		if [ -z "$found" ]; then
			if [ "$act" != move ] && [ "$what" = "$from" ]; then
				why=$(cp -R -- "$from" "$folder/$to" 2>&1) || { failed; break; }
				say done "$to"
				return
			fi
			settle "$what" "$folder/$to"
			case $? in
			0) say done "$to"; return;;
			1) failed; break;;
			esac
		fi
		n=$((n + 1))
		if [ "$n" -eq 1 ]; then to="$stem copy$after"; else to="$stem copy $n$after"; fi
	done
	[ "$what" = "$from" ] || rm -f -- "$what" 2>/dev/null
}
remove() {
	place "$1" || { failed; return; }
	under "$real" || { say outside "$1"; return; }
	if why=$(rm -rf -- "$real" 2>&1); then say done; else failed; fi
}
where() {
	place "$1" || { failed; return; }
	if under "$real"; then say done; else say outside "$1"; fi
}
say begun
resolve "$root" && [ -z "$rest" ] || {
	[ -z "$rest" ] || why=$(ls -ld -- "$root/." 2>&1 >/dev/null)
	for path do failed; done
	exit 0
}
top=$real
case $act in
move|copy|copy-in)
	resolve "$other" || { for path do failed; done; exit 0; }
	folder=$real
	if [ "$folder" != "$top" ] && ! under "$folder"; then
		for path do say outside "$other"; done
		exit 0
	fi
	if [ ! -d "$folder/" ]; then
		for path do say unfolder "$other"; done
		exit 0
	fi
	;;
esac
for path do
	case $act in
	create-*) create "$path";;
	rename*) rename "$path";;
	remove) remove "$path";;
	place) where "$path";;
	*) carry "$path";;
	esac
done
`;

/** A path as the script takes one; `undefined` for one it is not given: relative, or with a `..` or a NUL. */
function plainPath(path: string): string | undefined {
	if (!isAbsolutePath(path) || path.split("/").includes("..")) return undefined;
	return tidyPath(path);
}

/** What an act is called in what is said of it. */
function nounOf(act: FileTreeAct): string {
	switch (act.kind) {
		case "create":
			return "作成";
		case "rename":
			return "名前の変更";
		case "transfer":
			return TRANSFER_WORDS[act.way];
		case "remove":
			return "削除";
		case "place":
			return "場所の確認";
	}
}

/** The paths `act` is on. */
export function actPaths(act: FileTreeAct): readonly string[] {
	switch (act.kind) {
		case "create":
			return [act.path];
		case "rename":
			return [act.from];
		default:
			return act.paths;
	}
}

/** The act as the script is asked it, and the other path of a rename or a transfer. */
function asked(act: FileTreeAct): {
	readonly name: ScriptAct;
	readonly other: string;
} {
	switch (act.kind) {
		case "create":
			return {
				name: act.directory ? "create-folder" : "create-file",
				other: "/",
			};
		case "rename":
			return {
				name: onlyCaseDiffers(act.from, act.to) ? "rename-case" : "rename",
				other: act.to,
			};
		case "transfer":
			return {
				name: act.outside === true ? "copy-in" : act.way,
				other: act.folder,
			};
		case "remove":
		case "place":
			return { name: act.kind, other: "/" };
	}
}

/** Whether two paths are one but for the case of the last name. */
function onlyCaseDiffers(from: string, to: string): boolean {
	return (
		from !== to &&
		posix.dirname(from) === posix.dirname(to) &&
		baseName(from).toLowerCase() === baseName(to).toLowerCase()
	);
}

/** The script's answer about a path: a word, and the path or the message it is about. */
interface Answer {
	readonly word: string;
	readonly about: string;
}

/**
 * Do `act` on its machine, and say what became of each of its paths, in their
 * order. It rejects for nothing: a machine that did not answer is a refusal of
 * each path it was asked about.
 */
export async function treeAct(
	runtime: Pick<ToolchainRuntime, "exec">,
	act: FileTreeAct,
): Promise<readonly TreeResult[]> {
	const { name, other } = asked(act);
	const paths = actPaths(act);
	const root = plainPath(act.root);
	const target = plainPath(other);
	const results: (TreeResult | undefined)[] = [];
	const toAsk: { readonly index: number; readonly plain: string }[] = [];
	paths.forEach((path, index) => {
		const plain = plainPath(path);
		const why =
			root === undefined || plain === undefined || plain === "/"
				? outsideTree(act.root, path)
				: target === undefined || (act.kind === "rename" && target === "/")
					? outsideTree(act.root, other)
					: act.kind === "transfer"
						? refusedPlan(plain, target, act.way)
						: undefined;
		if (why !== undefined)
			results[index] = { kind: "refused", path, reason: why };
		else if (plain !== undefined) toAsk.push({ index, plain });
	});
	let lost: string | undefined;
	for (const batch of batches(toAsk, (one) => one.plain)) {
		// The machine that did not answer is not asked on.
		const said =
			lost !== undefined
				? { answers: [], ended: lost }
				: await ask(runtime, [
						name,
						root ?? "/",
						target ?? "/",
						randomUUID(),
						...batch.map((one) => one.plain),
					]);
		batch.forEach(({ index }, at) => {
			const answer = said.answers[at];
			if (answer === undefined) lost = said.ended;
			results[index] = resultOf(act, paths[index] ?? "", answer, said.ended);
		});
	}
	return results.flatMap((result) => result ?? []);
}

/** What one answer says of `path`; `ended`: how the command ended, when it says nothing. */
function resultOf(
	act: FileTreeAct,
	path: string,
	answer: Answer | undefined,
	ended: string,
): TreeResult | undefined {
	const refused = (reason: string): TreeResult => ({
		kind: "refused",
		path,
		reason,
	});
	if (answer === undefined) return refused(unanswered(act, ended));
	const { word, about } = answer;
	switch (word) {
		case "done":
			return {
				kind: "done",
				path,
				to:
					act.kind === "transfer"
						? posix.join(act.folder, about)
						: act.kind === "rename"
							? act.to
							: path,
			};
		case "stay":
			return undefined;
		case "failed":
			return { kind: "failed", path, reason: about };
		case "outside":
			return refused(outsideTree(act.root, about));
		case "gone":
			return refused(`${baseName(about)} はもうありません`);
		case "taken":
			return refused(`${baseName(about)} はすでにあります`);
		case "aside":
			return refused(
				`名前を変える途中で止まり、元の名前にも戻せませんでした。いまは ${about} にあります`,
			);
		case "unfolder":
			return refused(`${baseName(about)} はフォルダではありません`);
		case "inside":
			return refused(
				intoItself(path, act.kind === "transfer" ? act.way : "move"),
			);
		default:
			throw unknownAnswer(word, path);
	}
}

/** Why the page's own rule refuses it, if it does. */
function refusedPlan(
	from: string,
	folder: string,
	way: TransferWay,
): string | undefined {
	const plan = transferPlan(from, folder, way);
	return plan.kind === "refused" ? plan.reason : undefined;
}

/** `path` is not in the tree drawn from `root`. */
export function outsideTree(root: string, path: string): string {
	return `${baseName(path)} はツリーのルート（${root}）の外にあります`;
}

/** What is said of a path whose answer never came. */
function unanswered(act: FileTreeAct, reason: string): string {
	const lost = `${nounOf(act)}の結果を受け取れませんでした（${withoutStop(reason)}）。`;
	return act.kind === "place"
		? `${lost}何も変えていません。もう一度行ってください`
		: `${lost}もう済んだか、途中か、まだ行われていないかのどれかです。フォルダの中を確かめてから、必要ならもう一度行ってください`;
}

/** The script's answers, one for each path it got to, and how it ended: why there are no more. */
async function ask(
	runtime: Pick<ToolchainRuntime, "exec">,
	args: readonly string[],
): Promise<{ readonly answers: readonly Answer[]; readonly ended: string }> {
	const deadline = OperationDeadline.in(BEGIN_TIMEOUT_MS);
	let result;
	try {
		result = await runtime.exec({
			argv: machineScript(TREE_ACT_SCRIPT, args),
			deadline,
			cancel: new CancellationToken(),
			limits: PROBE_LIMITS,
			// It has begun, or is done with a path: the next has its time.
			onOutput: () => {
				deadline.allow(PATH_TIMEOUT_MS);
			},
		});
	} catch (failure: unknown) {
		return { answers: [], ended: failureText(failure) };
	}
	const fields = result.stdout.toString("utf8").split("\0");
	const answers: Answer[] = [];
	// What follows the last NUL is no whole field.
	for (let at = 0; at + 2 < fields.length; at += 2)
		answers.push({ word: fields[at] ?? "", about: fields[at + 1] ?? "" });
	return {
		// The first says that it began.
		answers: answers.slice(1),
		ended: whyFailed(result),
	};
}
