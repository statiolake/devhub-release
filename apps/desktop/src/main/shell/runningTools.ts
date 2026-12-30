/**
 * How long an Agent's running tools have run. A transcript does not say when a
 * tool started, so each is timed from the reading that first found it running.
 */

import type { AgentId } from "../../model/ids.js";
import type {
	ToolEntry,
	TranscriptEntry,
	EntryId,
} from "../../model/conversation.js";
import { isRunning } from "../../model/conversation.js";

export class RunningTools {
	readonly #seen = new Map<AgentId, ReadonlyMap<EntryId, number>>();
	readonly #open: () => ReadonlySet<AgentId>;

	constructor(open: () => ReadonlySet<AgentId>) {
		this.#open = open;
	}

	/** How long, in ms, each of `agentId`'s tools has run at `now`. */
	read(
		agentId: AgentId,
		entries: readonly TranscriptEntry[],
		now: number,
	): (entry: ToolEntry) => number | undefined {
		const before = this.#seen.get(agentId);
		const running = new Map<EntryId, number>();
		for (const entry of entries)
			if (isRunning(entry)) running.set(entry.id, before?.get(entry.id) ?? now);
		const open = this.#open();
		for (const id of [...this.#seen.keys()])
			if (!open.has(id)) this.#seen.delete(id);
		this.#seen.set(agentId, running);
		return (entry) => {
			const since = running.get(entry.id);
			return since === undefined ? undefined : now - since;
		};
	}
}
