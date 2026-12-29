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
	/** Draw a separator above this item (the destructive ones stand apart). */
	separatorBefore: optional(oneOf(true)),
	/** Shown greyed, and cannot be chosen. */
	enabled: optional(oneOf(false)),
	/**
	 * The key that does the same, as an Electron accelerator (`Ctrl+V`,
	 * `Shift+R`), shown in the menu's key column. Display only: the page
	 * keeps its keys.
	 */
	accelerator: optional(text),
};

/**
 * One item of a context menu a page asks main to put up.
 *
 * Only what the menu draws: the act stays with the page, which runs the item
 * whose id comes back (`main/shell/contextMenu.ts`).
 */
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
/** A context menu, and where the click that opened it was. */
export type ContextMenu = Taken<typeof menu>;

/** Whether a rule is drawn above `item`: it stands apart, and something is above it. */
export function ruledOff(item: ContextMenuItem, index: number): boolean {
	return item.separatorBefore === true && index > 0;
}

export const CONTEXT_MENU_CALLS = family("contextMenu", {
	/**
	 * Put it up. Resolves to the id of the item chosen, or `undefined` when
	 * the menu was dismissed; the page runs the item itself, the way its own
	 * buttons would.
	 */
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
