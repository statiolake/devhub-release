/**
 * The lines among a host's files that are DevHub's own and no CLI's: every
 * type there is, whose it is, and how one is written and known. A line is
 * known by how it begins, by a shell too (`OVER_SCRIPT`), so its type is
 * always first.
 *
 * What each says, and what is done at it, is its owner's.
 */

/** Where each is, and the file that says what it holds. */
const DEVHUB_LINES = {
	/** Among those written to the CLI, never handed to it (`ownLines.ts`). */
	devhub_aside: "own",
	devhub_goal: "own",
	devhub_loop: "own",
	devhub_limit: "own",
	/** In the journal, between two CLIs (`journalMarks.ts`). */
	devhub_restart: "mark",
	devhub_resume: "mark",
	devhub_rewind: "mark",
	devhub_forked: "mark",
	devhub_fork_failed: "mark",
	/** In the journal, where no CLI runs: put to sleep (`SLEEP_MARK`), or over with its host (`hostOver.ts`). */
	devhub_sleep: "gone",
	devhub_over: "gone",
} as const;

type DevhubLineType = keyof typeof DEVHUB_LINES;
type LineKind = (typeof DEVHUB_LINES)[DevhubLineType];

type LineOf<K extends LineKind> = {
	[T in DevhubLineType]: (typeof DEVHUB_LINES)[T] extends K ? T : never;
}[DevhubLineType];

const HEAD = '{"type":"';

export function lineStart(type: DevhubLineType): string {
	return `${HEAD}${type}"`;
}

export function devhubLine<L extends { readonly type: DevhubLineType }>({
	type,
	...facts
}: L): string {
	return JSON.stringify({ type, ...facts });
}

export function lineTypeOf<K extends LineKind>(
	kind: K,
	line: string,
): LineOf<K> | undefined {
	if (!line.startsWith(HEAD)) return undefined;
	const type = line.slice(HEAD.length, line.indexOf('"', HEAD.length));
	return Object.hasOwn(DEVHUB_LINES, type) &&
		DEVHUB_LINES[type as DevhubLineType] === kind
		? (type as LineOf<K>)
		: undefined;
}
