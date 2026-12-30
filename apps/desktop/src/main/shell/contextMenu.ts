/**
 * Context menus, drawn by macOS.
 *
 * The page runs the item that was chosen, the way its own buttons run it, so
 * the menu holds no act of its own.
 *
 * Native rather than a DOM menu: it is at the platform's own size and look,
 * above a browser tab's page as well, and it already answers the keyboard
 * (arrows, type-to-select, Return, Escape).
 */

import { electron } from "../electron.js";
import {
	ruledOff,
	type ContextMenuItem,
	type ContextMenu,
} from "../../ipc/contextMenu.js";
import type { Point } from "../../model/geometry.js";

const shown = ({ label, enabled }: ContextMenuItem) => ({
	label,
	...(enabled === false ? { enabled } : {}),
});

export function contextMenuTemplate(
	items: readonly ContextMenuItem[],
	choose: (id: string) => void,
): Electron.MenuItemConstructorOptions[] {
	return items.flatMap((item, index): Electron.MenuItemConstructorOptions[] => [
		// Never at the top: a separator with nothing above it is a stray line.
		...(ruledOff(item, index) ? [{ type: "separator" as const }] : []),
		item.submenu !== undefined
			? {
					...shown(item),
					submenu: contextMenuTemplate(item.submenu, choose),
				}
			: {
					id: item.id,
					...shown(item),
					...(item.accelerator !== undefined
						? { accelerator: item.accelerator, registerAccelerator: false }
						: {}),
					click: () => {
						choose(item.id);
					},
				},
	]);
}

/** The document is the whole window, so the point is the window's. */
export function contextMenuPoint(at: ContextMenu["at"]): Point {
	return { x: Math.round(at.x), y: Math.round(at.y) };
}

/**
 * `callback` is the menu closing, which is not ordered against the chosen
 * item's `click` on every path; so a close settles one turn later, and a click
 * that arrives by then is the answer.
 */
export function popupContextMenu(
	window: Electron.BaseWindow,
	request: ContextMenu,
): Promise<string | undefined> {
	return new Promise((resolve) => {
		let settled = false;
		const settle = (id: string | undefined) => {
			if (settled) return;
			settled = true;
			resolve(id);
		};
		const menu = electron.Menu.buildFromTemplate(
			contextMenuTemplate(request.items, settle),
		);
		menu.popup({
			window,
			...contextMenuPoint(request.at),
			callback: () => {
				setTimeout(() => {
					settle(undefined);
				}, 0);
			},
		});
	});
}
