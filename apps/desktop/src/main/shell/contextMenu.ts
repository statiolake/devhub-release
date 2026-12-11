/**
 * Context menus, drawn by macOS.
 *
 * A page that offers a right-click menu says *what* is in it — an id and a
 * label per item — and main puts a native `Menu` up over the window. The page
 * then runs the item that was chosen, exactly the way its own buttons run it,
 * so the menu holds no act of its own and cannot drift from the row's.
 *
 * Native rather than a DOM menu: it is at the platform's own size and look,
 * above a browser tab's page as well, and it already answers the keyboard
 * (arrows, type-to-select, Return, Escape) the way every other Mac menu does —
 * the workbench's included, which are native on a Mac too. One kind of
 * context menu in the window. (It was first chosen because a page was then a
 * view of its own, which clipped a box drawn in it: the Sidebar's row menu, on
 * a 44px rail, was a sliver nobody could read.)
 */

import { electron } from "../electron.js";
import type {
	ContextMenuItemWire,
	ContextMenuRequestWire,
} from "../../ipc/contract.js";

/**
 * The template for a request: one item per entry, in order, each choosing
 * its own id.
 *
 * Pure, so what a page asked for and what macOS is handed can be compared
 * without a menu on screen.
 */
export function contextMenuTemplate(
	items: readonly ContextMenuItemWire[],
	choose: (id: string) => void,
): Electron.MenuItemConstructorOptions[] {
	return items.flatMap((item, index): Electron.MenuItemConstructorOptions[] => [
		// Never at the top: a separator with nothing above it is a stray line.
		...(item.separatorBefore === true && index > 0
			? [{ type: "separator" as const }]
			: []),
		item.submenu !== undefined
			? {
					label: item.label,
					...(item.enabled === false ? { enabled: false } : {}),
					submenu: contextMenuTemplate(item.submenu, choose),
				}
			: {
					id: item.id,
					label: item.label,
					...(item.enabled === false ? { enabled: false } : {}),
					...(item.accelerator !== undefined
						? { accelerator: item.accelerator, registerAccelerator: false }
						: {}),
					click: () => {
						choose(item.id);
					},
				},
	]);
}

/**
 * Where the menu goes: the point the page asked at, in the window's
 * coordinates — the document is the whole window — in whole pixels.
 */
export function contextMenuPoint(at: ContextMenuRequestWire["at"]): {
	readonly x: number;
	readonly y: number;
} {
	return { x: Math.round(at.x), y: Math.round(at.y) };
}

/**
 * Put the menu up and answer with the id that was chosen, or nothing when it
 * was dismissed.
 *
 * `callback` is the menu closing, which is not ordered against the chosen
 * item's `click` on every path; so a close settles one turn later, and a
 * click that arrives by then is the answer.
 */
export function popupContextMenu(
	window: Electron.BaseWindow,
	request: ContextMenuRequestWire,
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
