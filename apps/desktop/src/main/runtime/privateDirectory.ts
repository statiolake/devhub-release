/**
 * A folder DevHub keeps its own files in on a machine, for this login alone,
 * under the login's own home or data folder (`machineHome.ts`), never in a
 * place others may write (`/tmp`).
 *
 * One that is not there is made, 0700. What is there must be a folder, taken by
 * what it is for (`FolderFor`), or it is refused: what stands there, whose it
 * is and what to do. A setgid bit a parent gave it may stay: it lets no one in.
 *
 * Said in `sh` for a program that runs on the machine, and here for the
 * folders of this process's sockets (`privateDirectory`).
 */

import {
	PRIVATE_FOLDER,
	PRIVATE_FOLDER_MODE,
	isOpenToOthers,
} from "../../model/atomicFile.js";
import { chmodSync, lstatSync, mkdirSync, statSync } from "node:fs";
import { Refusal } from "../../model/refusal.js";

const OWN_FOLDER_ONLY =
	"DevHub は自分のファイルを、このログイン自身のフォルダにだけ置きます。";
const MOVE_IT_AWAY = "これをほかへ移せば、DevHub がフォルダを作ります。";

/** Why what is at `path` is not taken; `seen`: what stands there. */
const notAFolder = (path: string, seen: string) =>
	`${OWN_FOLDER_ONLY}${path} にあるのはファイルか、フォルダに届かないリンクです（${seen}）。${MOVE_IT_AWAY}`;
const notOwn = (path: string, login: string, seen: string) =>
	`${OWN_FOLDER_ONLY}${path} は、このログイン（${login}）が作ったものではありません（${seen}）。${MOVE_IT_AWAY}`;
/** `why`: what came of shutting it. */
const notShut = (path: string, login: string, why: string, seen: string) =>
	`${OWN_FOLDER_ONLY}${path} を、このログイン（${login}）だけが使えるフォルダ (mode ${PRIVATE_FOLDER_MODE}) にできませんでした（${why}、${seen}）。${MOVE_IT_AWAY}`;

const NOT_THROUGH_A_LINK =
	"シークレットを扱うフォルダなので、リンクの先は使いません。";

/**
 * What a folder is for. One `secrets` are written into or read from is taken
 * only as DevHub makes it, this login's own, 0700 and no link: one found
 * otherwise may hold what others put there, which shutting it now would not
 * undo. Any `other` is taken if this login can shut it to the others: its
 * owner, or root. Root may use a home that is another uid's (a container,
 * `sudo` keeping HOME, a mounted home): whoever owns the home could change
 * what is in it anyway, so refusing would gain nothing. One DevHub has just
 * made there is taken whatever owner the file system shows, and a link to a
 * folder (on a larger disk) is that folder.
 */
export type FolderFor = "secrets" | "other";

/**
 * The rule as lines for `sh`, which end it with 1 where it refuses, for a
 * folder `holds` says the use of, named by `path`: one shell word, quoted (`shellQuote`) or a `"$var"`.
 * It is read once into a variable of its own, and only that variable, in
 * double quotes, is used after: a path with a space, a `$` or a backquote in
 * it is a name, never run.
 */
export function privateDirectoryLines(
	path: string,
	holds: FolderFor,
): string[] {
	const refuse = (why: string) => `{ printf '%s\\n' "${why}" >&2; exit 1; }`;
	// `find` looks at a link itself, and with `-H` at what it leads to.
	const own = (follow: string) =>
		`[ -n "$(find ${follow}"$devhub_dir" -prune -user "$(id -u)")" ]`;
	const seen = '$(ls -ld -- "$devhub_dir")';
	const seenThrough = `${seen}$([ ! -L "$devhub_dir" ] || printf ' → %s' "$(ls -ldL -- "$devhub_dir")")`;
	const login = "$(id -un)";
	return [
		`devhub_dir=${path}`,
		`if [ ! -d "$devhub_dir" ]; then`,
		`  if [ -e "$devhub_dir" ] || [ -L "$devhub_dir" ]; then ${refuse(notAFolder("${devhub_dir}", seen))}; fi`,
		`  mkdir -p -m 700 -- "$devhub_dir" || exit 1`,
		...(holds === "secrets"
			? [
					`fi`,
					`${own("")} && ${own("-H ")} || ${refuse(notOwn("${devhub_dir}", login, seenThrough))}`,
					`[ ! -L "$devhub_dir" ] || ${refuse(
						`${OWN_FOLDER_ONLY}\${devhub_dir} にあるのはリンクです（${seen}）。${NOT_THROUGH_A_LINK}${MOVE_IT_AWAY}`,
					)}`,
					`if [ -z "$(find "$devhub_dir" -prune \\( -perm 700 -o -perm 2700 \\))" ]; then`,
					// The name in the commands quoted as one shell word, a quote in it too.
					`  devhub_quoted=$(printf '%s' "$devhub_dir" | sed "s/'/'\\\\\\\\''/g")`,
					`  ${refuse(
						`\${devhub_dir} は、このログインだけが読み書きできるフォルダ (mode ${PRIVATE_FOLDER_MODE}) ではありません（${seen}）。シークレットを扱うフォルダなので、ほかの人が何かを置いたかもしれないまま使うことはしません。ls -lA '\${devhub_quoted}' で中身を確かめてください。覚えのないファイルがなければ、chmod 700 '\${devhub_quoted}' で権限を直してから、もう一度試してください。あれば、フォルダごとほかへ移してください。DevHub が作り直します。`,
					)}`,
					`fi`,
				]
			: [
					`else`,
					`  devhub_why=$(chmod 700 "$devhub_dir" 2>&1) || ${refuse(notShut("${devhub_dir}", login, "${devhub_why}", seenThrough))}`,
					`fi`,
				]),
	];
}

/**
 * The rule in this process, for a folder that holds sockets (the control
 * one's, the ssh and agent ones'). Whoever has such a folder can put a socket
 * of their own where DevHub's is looked for, and be spoken to as DevHub: it
 * must be this login's own, root's too. Shut to the others if it was not, for
 * what is in it is made anew; a link to a folder of its own is that folder.
 */
export function privateDirectory(path: string): void {
	const found = statSync(path, { throwIfNoEntry: false });
	const named = lstatSync(path, { throwIfNoEntry: false });
	if (found === undefined ? named !== undefined : !found.isDirectory())
		throw new Refusal(
			notAFolder(path, named?.isSymbolicLink() ? "リンク" : "ファイル"),
		);
	mkdirSync(path, { recursive: true, mode: PRIVATE_FOLDER });
	const uid = process.getuid?.();
	const { mode, uid: owner } = statSync(path);
	if (owner !== uid)
		throw new Refusal(
			notOwn(
				path,
				`uid ${String(uid)}`,
				`フォルダの持ち主は uid ${String(owner)}`,
			),
		);
	if (isOpenToOthers(mode)) chmodSync(path, PRIVATE_FOLDER);
}
