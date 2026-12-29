/**
 * Where the main window was, kept across runs (`windowPlace.ts` has what a
 * place is) in a file of its own: the window is made before `state.json` is
 * read, and nothing of its place is worth making it wait. The file is small,
 * read once before the window, and follows it once a move has settled
 * (`storage/keptFile.ts`).
 */

import { isOneOf } from "../../model/oneOf.js";
import { isWhole } from "../../model/wholeNumber.js";
import { isRecord } from "../../model/record.js";
import { ownDirectory } from "../../model/profile.js";
import { join } from "node:path";
import { KeptFile } from "../storage/keptFile.js";
import type { FileSaid } from "../storage/fileSaid.js";
import { JsonShapeRefused } from "../storage/jsonFile.js";
import { type PlacedWindow, WINDOW_FILLS, WindowPlace } from "./windowPlace.js";
import { STATE_FILES } from "../storage/recordFiles.js";

const FIRST = { width: 1440, height: 900 };

/** `refused`: why the file could not be read, for the person to be told. */
export function mainWindowPlace(userDataPath: string): {
	readonly place: WindowPlace;
	readonly refused: FileSaid | undefined;
} {
	const kept = new KeptFile<PlacedWindow | undefined>(
		join(ownDirectory(userDataPath), STATE_FILES.window),
		{
			empty: undefined,
			decode,
			text: (placed) => `${JSON.stringify(placed)}\n`,
			lost: "ウインドウは最初の大きさで開きました",
			evenUnopened: true,
		},
	);
	return {
		place: new WindowPlace(FIRST, kept.value, (now) => {
			kept.value = now;
			kept.changed();
		}),
		refused: kept.refused,
	};
}

/** Longer than any display is, and what a window can be told. */
const FARTHEST = 32_768;

function decode(value: unknown): PlacedWindow {
	const { bounds, area, fills } = fieldsOf(value);
	if (!isOneOf(WINDOW_FILLS, fills))
		throw new JsonShapeRefused("it does not say what the window filled");
	return { bounds: rectangle(bounds), area: rectangle(area), fills };
}

function rectangle(value: unknown): Electron.Rectangle {
	const { x, y, width, height } = fieldsOf(value);
	return {
		x: whole(x, -FARTHEST),
		y: whole(y, -FARTHEST),
		width: whole(width, 1),
		height: whole(height, 1),
	};
}

function whole(value: unknown, least: number): number {
	if (!isWhole(value, least) || value > FARTHEST)
		throw new JsonShapeRefused("it has a length no window has");
	return value;
}

function fieldsOf(value: unknown): Readonly<Record<string, unknown>> {
	if (!isRecord(value))
		throw new JsonShapeRefused("it is not a window's place");
	return value as Readonly<Record<string, unknown>>;
}
