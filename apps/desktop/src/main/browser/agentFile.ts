/**
 * A file DevHub writes on this machine because an Agent asked for it by path:
 * the one way it is written. DevHub writes as the person, and an Agent may be
 * let to do less, so the path is held to where an Agent's files are
 * (`docs/browser.md`, "Security").
 *
 * The file is made anew beside its name and renamed over it: a link at the name
 * is replaced, never written through. A folder on the way swapped for a link
 * between the look and the write is not seen: Node opens by path only.
 */

import { mkdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { writeFileAtomic } from "../../model/atomicFile.js";
import { selfAndAncestors } from "../../model/pathNames.js";
import { isWithin } from "../../model/pathWithin.js";
import { whereReally } from "../whereReally.js";
import { NotAllowed } from "./policy.js";

const STICKY_FOR_ALL = 0o1002;
/** The mode of a file any program makes, before the person's umask. */
const ANYONES = 0o666;

/** `folder`: a real path. */
function isTemporary(folder: string): boolean {
	const own = whereReally(tmpdir());
	if (own !== undefined && isWithin(folder, own)) return true;
	return selfAndAncestors(folder).some(
		(at) =>
			((statSync(at, { throwIfNoEntry: false })?.mode ?? 0) &
				STICKY_FOR_ALL) ===
			STICKY_FOR_ALL,
	);
}

/**
 * `path` is absolute, and its folders are made. `root`: the Agent's Workspace's
 * folder; undefined: it is not on this machine.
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
			`${path} には保存していない。${folder === dirname(path) ? "" : `途中にリンクがあり、実際の場所は ${folder ?? "ない場所"} になる。`}DevHub がエージェントの指定で書くのは${root === undefined ? "" : `、ワークスペースのフォルダ (${root}) の中と`}、一時フォルダ (${tmpdir()} など) の中だけ。そこのパスを指定してやり直す。場所を選ばないなら保存先を省く: take-screenshot は DevHub のフォルダに保存してその場所を答え、page.screenshot は画像を base64 で返す。`,
		);
	mkdirSync(folder, { recursive: true });
	writeFileAtomic(join(folder, basename(path)), bytes, ANYONES);
}
