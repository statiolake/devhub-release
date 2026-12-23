/**
 * Where each terminal pane's shell last was (`PaneContext`): what a new shell
 * in its place is opened in when its PTY went with the machine while DevHub
 * was not running (`TreeLayout`, `PageKindPort.again`). The PTY server says it
 * while the terminal runs and nobody can once it is gone, so it is kept in a
 * file of its own beside the state, which follows (`storage/keptFile.ts`).
 */

import { isRecord } from "../../model/record.js";
import type { FileSaid } from "../storage/fileSaid.js";
import { KeptFile } from "../storage/keptFile.js";
import { JsonShapeRefused } from "../storage/jsonFile.js";
import type { PaneContext } from "./ports.js";

/** How long a change waits for others: a `cd` is followed by more. */
const FOLLOWS_MS = 1_000;

export class TerminalPlaces {
	readonly #places: KeptFile<Map<string, PaneContext>>;

	constructor(path: string) {
		this.#places = new KeptFile(path, {
			empty: new Map(),
			decode: decodePlaces,
			text: (places) => `${JSON.stringify(Object.fromEntries(places))}\n`,
			lost: "再起動後の新しいシェルは、ワークスペースのフォルダで開きます",
			delayMs: FOLLOWS_MS,
		});
	}

	/** Why the file could not be read, for the person to be told. */
	get refused(): FileSaid | undefined {
		return this.#places.refused;
	}

	of(pane: string): PaneContext | undefined {
		return this.#places.value.get(pane);
	}

	/** The PTY server read terminal `pane` there. */
	seen(pane: string, place: PaneContext): void {
		const before = this.#places.value.get(pane);
		if (
			before !== undefined &&
			before.cwd === place.cwd &&
			before.container === place.container
		)
			return;
		this.#places.value.set(pane, place);
		this.#places.changed();
	}

	/**
	 * What runs in front of a PTY is in `cwd` now, a folder of its machine. A
	 * container's shell has none there: that it is the container's stays. A
	 * PTY never `seen` is no terminal pane's (an Agent's).
	 */
	moved(pane: string, cwd: string): void {
		const before = this.#places.value.get(pane);
		if (cwd === "" || before === undefined || before.container === true) return;
		this.seen(pane, { cwd });
	}

	/** The panes the trees hold now: the rest are forgotten. */
	keepOnly(held: ReadonlySet<string>): void {
		let changed = false;
		for (const pane of this.#places.value.keys())
			if (!held.has(pane)) changed = this.#places.value.delete(pane) || changed;
		if (changed) this.#places.changed();
	}
}

function decodePlaces(value: unknown): Map<string, PaneContext> {
	const wrong = () =>
		new JsonShapeRefused("it is not DevHub's record of where terminals were");
	if (!isRecord(value)) throw wrong();
	for (const place of Object.values(value as Record<string, unknown>)) {
		const { cwd, container } = (place ?? {}) as Record<string, unknown>;
		if (
			typeof place !== "object" ||
			(cwd !== undefined && typeof cwd !== "string") ||
			(container !== undefined && container !== true)
		)
			throw wrong();
	}
	return new Map(Object.entries(value as Record<string, PaneContext>));
}
