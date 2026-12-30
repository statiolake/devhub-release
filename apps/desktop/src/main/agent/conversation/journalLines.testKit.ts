import type { JournalLine } from "./hostLink.js";

/** The iterator is left open. */
export async function readUntil(
	lines: AsyncIterator<JournalLine>,
	done: (seen: readonly JournalLine[]) => boolean,
): Promise<JournalLine[]> {
	const seen: JournalLine[] = [];
	while (!done(seen)) {
		const next = await lines.next();
		if (next.done === true) {
			throw new Error(`the journal ended after ${JSON.stringify(seen)}`);
		}
		seen.push(next.value);
	}
	return seen;
}
