/**
 * A file of this machine that may go into a page: where it really is, and
 * which file it was when that was looked up.
 *
 * A name an Agent gives is resolved here once, and everything after goes by
 * the real path: what the person is shown, what is held to the Workspace's
 * folder, and what the page is handed. It is looked at again right before it
 * is handed over (`filesToHand`), so a file put in its place, or a link made
 * on its way, between the answer and the sending is refused, not sent.
 */

import { lstat, realpath } from "node:fs/promises";
import { Refusal } from "../../model/refusal.js";
import { NotAllowed } from "./policy.js";

export interface PageFile {
	/** Its real path. */
	readonly path: string;
	/** The name it was asked for by. */
	readonly named: string;
	readonly dev: number;
	readonly ino: number;
}

/** The file `named` is now; refused when it is none. */
export async function pageFile(named: string): Promise<PageFile> {
	let path: string;
	let stat: Awaited<ReturnType<typeof lstat>>;
	try {
		path = await realpath(named);
		stat = await lstat(path);
	} catch {
		throw new Refusal(`${named} はこのマシンにない。`);
	}
	if (!stat.isFile())
		throw new Refusal(
			`${named} はファイルではない。ページに渡せるのはファイルだけ。`,
		);
	return { path, named, dev: stat.dev, ino: stat.ino };
}

/** What every refusal to hand files over says of them. */
export const SENT_NOTHING = "何も送っていない。";

/** The paths of `files`, each still the file it was; asked right before a page is handed them. */
export async function filesToHand(
	files: readonly PageFile[],
): Promise<readonly string[]> {
	for (const file of files) {
		const now = await pageFile(file.path).catch(() => undefined);
		if (
			now === undefined ||
			now.path !== file.path ||
			now.dev !== file.dev ||
			now.ino !== file.ino
		)
			throw new NotAllowed(
				`${file.path} は許可されたときのファイルではなくなっている (許可のあとに置き換えられたか、移されたか、消された)。何も渡していない。渡すファイルを確かめて、もう一度送る。新しい要求として確かめ直される。`,
			);
	}
	return files.map((file) => file.path);
}
