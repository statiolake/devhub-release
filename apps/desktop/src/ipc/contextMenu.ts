/** A context menu a page asks main to put up over the window, as a native one. */

import { call, family } from "./calls.js";
import {
	recordOf,
	finite,
	listOf,
	oneOf,
	optional,
	record,
	type RecordOf,
	type Take,
	type Taken,
	takes,
	text,
} from "./takes.js";
import type { Point } from "../model/geometry.js";

const itemFields = {
	id: text,
	label: text,
	/** The destructive ones stand apart. */
	separatorBefore: optional(oneOf(true)),
	/** Shown greyed, and cannot be chosen. */
	enabled: optional(oneOf(false)),
	/**
	 * As an Electron accelerator (`Ctrl+V`, `Shift+R`). Display only: the page
	 * keeps its keys.
	 */
	accelerator: optional(text),
};

/** Only what the menu draws (`main/shell/contextMenu.ts`). */
export interface ContextMenuItem extends RecordOf<typeof itemFields> {
	/** Items under this one; it is not chosen itself. */
	readonly submenu?: readonly ContextMenuItem[];
}
const item: Take<ContextMenuItem> = (given, what) =>
	record({ ...itemFields, submenu: optional(listOf(item)) })(given, what);

const menu = record({
	items: listOf(item),
	/** In the window's document: the window's own coordinates. */
	at: recordOf<Point>({ x: finite, y: finite }),
});
export type ContextMenu = Taken<typeof menu>;

export function ruledOff(item: ContextMenuItem, index: number): boolean {
	return item.separatorBefore === true && index > 0;
}

export const CONTEXT_MENU_CALLS = family("contextMenu", {
	/** The id of the item chosen; `undefined`: the menu was dismissed. */
	showContextMenu: call<(request: ContextMenu) => string | undefined>({
		heard: takes(["menu", menu]),
	}),
});

/** `items`, a separator above the first: a group apart from what a menu has before them. */
export function setApart<T extends object>(
	items: readonly T[],
): readonly (T & Pick<ContextMenuItem, "separatorBefore">)[] {
	return items.map((item, at) =>
		at === 0 ? { ...item, separatorBefore: true as const } : item,
	);
}
