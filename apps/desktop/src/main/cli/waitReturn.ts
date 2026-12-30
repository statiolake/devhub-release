/**
 * Where a `--wait` open came from, so that closing it can go back there.
 *
 * `devhub --wait <file>` hands the person a file (`git commit` from a DevHub
 * terminal, usually), and the open moves the selection to the Workspace that
 * holds it. The open pushes, the end of the wait pops, keyed by the wait
 * marker: one marker, one push, one pop.
 *
 * It restores the earlier selection only if the selection now is still exactly
 * the one the open produced: a person who has gone elsewhere since chose where
 * they are. Whether what is gone back to still exists is the caller's to ask of
 * the model; when it does not, nothing is restored, for the model has moved the
 * selection by its own rule (`AppModel.closeWorkspace`).
 */

import type { PageWait } from "../pane/pageWaits.js";
import {
	sameSelection,
	type NavigationSelection,
} from "../../model/appModel.js";

interface WaitSelectionRecord {
	readonly before: NavigationSelection;
	/** What the pop is checked against. */
	readonly produced: NavigationSelection;
}

const keyOf = ({ machine, marker }: PageWait): string =>
	`${machine}\0${marker}`;

export class WaitSelectionReturns {
	private readonly records = new Map<string, WaitSelectionRecord>();

	/**
	 * Every `--wait` is recorded, one that moved nothing too: `take` counts the
	 * waits in flight.
	 */
	push(
		wait: PageWait,
		before: NavigationSelection,
		produced: NavigationSelection,
	): void {
		this.records.set(keyOf(wait), { before, produced });
	}

	/**
	 * The selection to go back to now that this wait has ended. Undefined for a
	 * marker never recorded too: its wait began before DevHub restarted. The
	 * record goes whatever the answer: kept past its wait, it would fire on
	 * somebody else's.
	 */
	take(
		wait: PageWait,
		current: NavigationSelection,
	): NavigationSelection | undefined {
		const key = keyOf(wait);
		const record = this.records.get(key);
		if (record === undefined) return undefined;
		// A `Map` keeps the order things were put into it: the last key is the wait
		// begun last.
		const inFlight = [...this.records.keys()];
		const laterWaitStands = inFlight.indexOf(key) < inFlight.length - 1;
		this.records.delete(key);
		// A wait that moved nothing has nothing to put back.
		if (sameSelection(record.before, record.produced)) return undefined;
		if (laterWaitStands) return undefined;
		return sameSelection(record.produced, current) ? record.before : undefined;
	}

	/** For tests alone. */
	get size(): number {
		return this.records.size;
	}
}
