/**
 * Where each terminal pane's shell last was: what a new shell in its place is
 * opened in when its PTY went with the machine (`PageKindPort.again`). The PTY
 * server says it while the terminal runs and nobody can once it is gone, so it
 * is kept in a file of its own beside the state, which follows
 * (`storage/keptFile.ts`).
 */

import { type PtyId, readId } from "../../model/ids.js";
import { isRecord } from "../../model/record.js";
import type { FileSaid } from "../storage/fileSaid.js";
import { OLDER_MARK } from "../pty/ptyServer.js";
import { KeptFile } from "../storage/keptFile.js";
import {
	eachRead,
	JsonShapeRefused,
	type LeaveOut,
} from "../storage/jsonFile.js";
import { named } from "../../model/cutText.js";
import type { PaneContext } from "./ports.js";

/** A `cd` is followed by more. */
const FOLLOWS_MS = 1_000;

export class TerminalPlaces {
	readonly #places: KeptFile<Map<PtyId, PaneContext>>;

	constructor(path: string) {
		this.#places = new KeptFile(path, {
			empty: new Map(),
			decode: decodePlaces,
			text: (places) => `${JSON.stringify(Object.fromEntries(places))}\n`,
			lost: "再起動後の新しいシェルは、ワークスペースのフォルダで開きます",
			delayMs: FOLLOWS_MS,
		});
	}

	get refused(): FileSaid | undefined {
		return this.#places.refused;
	}

	of(ptyId: PtyId): PaneContext | undefined {
		return this.#places.value.get(ptyId);
	}

	seen(ptyId: PtyId, place: PaneContext): void {
		const before = this.#places.value.get(ptyId);
		if (
			before !== undefined &&
			before.cwd === place.cwd &&
			before.container === place.container
		)
			return;
		this.#places.value.set(ptyId, place);
		this.#places.changed();
	}

	/**
	 * What runs in front of a PTY is in `cwd` now, a folder of its machine. A
	 * container's shell has none there: that it is the container's stays. A PTY
	 * never `seen` is no terminal pane's (an Agent's).
	 */
	moved(pty: PtyId, cwd: string): void {
		const before = this.#places.value.get(pty);
		if (cwd === "" || before === undefined || before.container === true) return;
		this.seen(pty, { cwd });
	}

	/** Those the trees hold now. */
	keepOnly(held: ReadonlySet<PtyId>): void {
		let changed = false;
		for (const paneId of this.#places.value.keys())
			if (!held.has(paneId))
				changed = this.#places.value.delete(paneId) || changed;
		if (changed) this.#places.changed();
	}
}

function decodePlaces(
	value: unknown,
	leaveOut: LeaveOut,
): Map<PtyId, PaneContext> {
	if (!isRecord(value))
		throw new JsonShapeRefused(
			"it is not DevHub's record of where terminals were",
		);
	return new Map(
		eachRead(
			// One marked before ids were UUIDs is taken in under a new id
			// (`OlderSessions`), and seen again where it is.
			Object.entries(value).filter(([mark]) => !OLDER_MARK.test(mark)),
			leaveOut,
			([mark]) => `ターミナル ${named(mark)} の場所`,
			([mark, place]) => {
				const id = readId<PtyId>(mark);
				const { cwd, container } = (place ?? {}) as Record<string, unknown>;
				if (
					id === undefined ||
					!isRecord(place) ||
					(cwd !== undefined && typeof cwd !== "string") ||
					(container !== undefined && container !== true)
				)
					throw new JsonShapeRefused("it is not where a terminal was");
				return [id, place as PaneContext];
			},
		),
	);
}
