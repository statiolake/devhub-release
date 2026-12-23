/**
 * How long an Agent's running tools have run. A transcript does not say when
 * a tool started, so each is timed from the reading that first found it
 * running, and each Agent's are kept apart: a reading of one says nothing of
 * another's.
 */

import type { ToolEntry, TranscriptEntry } from "../../model/conversation.js";

export class RunningTools {
	/** By Agent, when each of its running tools was first seen running. */
	readonly #seen = new Map<string, ReadonlyMap<string, number>>();
	readonly #open: () => ReadonlySet<string>;

	/** `open`: the Agents there are; what was seen of any other is let go of. */
	constructor(open: () => ReadonlySet<string>) {
		this.#open = open;
	}

	/** `agentId`'s conversation read at `now`: how long, in ms, each of its tools has run. */
	read(
		agentId: string,
		entries: readonly TranscriptEntry[],
		now: number,
	): (entry: ToolEntry) => number | undefined {
		const before = this.#seen.get(agentId);
		const running = new Map<string, number>();
		for (const entry of entries)
			if (entry.kind === "tool" && entry.status === "running")
				running.set(entry.id, before?.get(entry.id) ?? now);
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
