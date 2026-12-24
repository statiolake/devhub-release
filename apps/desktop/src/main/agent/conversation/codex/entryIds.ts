/** What the transcript's entries that are of no one item of Codex's are called. */

import { entryId, type EntryId } from "../../../../model/conversation.js";

/** The end of turn `turn` of a thread. */
export const turnEndEntry = (thread: string, turn: string): EntryId =>
	entryId(`${thread}/turn/${turn}`);

/** An item's own words as Codex wrote them, beside what `item` draws of them. */
export const rawEntry = (item: string): EntryId => entryId(`${item}#raw`);
