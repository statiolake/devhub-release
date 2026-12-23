/**
 * A file DevHub writes on this machine because an Agent asked for it by path
 * (a picture of a page): the one way it is written, whoever asks.
 *
 * DevHub writes as the person, and an Agent may be let to do less, so a path
 * it names is held to where an Agent's files are: its Workspace's folder, or a
 * temporary folder. A temporary folder is known by what it is and not by a
 * list of names: the system's own for this person (`tmpdir`), and one every
 * user may write in and none may clear for another (world-writable and sticky,
 * as `/tmp` is). An Agent's scratch folder is in one. All of it goes by where
 * the file really is.
 *
 * The file is made anew beside its name and renamed over it: a link at the name
 * is replaced, never written through. A folder on the way swapped for a link
 * between the look and the write is not seen: Node opens by path only.
 */

import { mkdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { writeFileAtomic } from "../../model/atomicFile.js";
import { isWithin } from "../../model/pathWithin.js";
import { whereReally } from "../whereReally.js";
import { NotAllowed } from "./policy.js";

const STICKY_FOR_ALL = 0o1002;
/** The mode of a file any program makes, before the person's umask. */
const ANYONES = 0o666;

/** Whether `folder` (a real path) is a temporary one, or in one. */
function isTemporary(folder: string): boolean {
	const own = whereReally(tmpdir());
	if (own !== undefined && isWithin(folder, own)) return true;
	for (let at = folder; ; at = dirname(at)) {
		const mode = statSync(at, { throwIfNoEntry: false })?.mode ?? 0;
		if ((mode & STICKY_FOR_ALL) === STICKY_FOR_ALL) return true;
		if (dirname(at) === at) return false;
	}
}

/**
 * Write `bytes` at `path` (absolute) for an Agent whose Workspace's folder is
 * `root` (`undefined` when it is not on this machine), making its folders.
 * Refused anywhere an Agent's files are not, with where to write instead.
 */
export function writeAgentFile(
	path: string,
	bytes: Uint8Array,
	root: string | undefined,
): void {
	const folder = whereReally(dirname(path));
	const realRoot = root === undefined ? undefined : whereReally(root);
	if (
		folder === undefined ||
		!(
			(realRoot !== undefined && isWithin(folder, realRoot)) ||
			isTemporary(folder)
		)
	)
		throw new NotAllowed(
			`${path} には保存していない。${folder === dirname(path) ? "" : `途中にリンクがあり、実際の場所は ${folder ?? "ない場所"} になる。`}DevHub がエージェントの指定で書くのは${root === undefined ? "" : `、ワークスペースのフォルダ (${root}) の中と`}、一時フォルダ (${tmpdir()} など) の中だけ。そこのパスを指定してやり直す。場所を選ばないなら保存先を省く: take-screenshot は一時フォルダに保存してその場所を答え、page.screenshot は画像を base64 で返す。`,
		);
	mkdirSync(folder, { recursive: true });
	writeFileAtomic(join(folder, basename(path)), bytes, ANYONES);
}
