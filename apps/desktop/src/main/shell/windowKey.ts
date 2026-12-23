/**
 * Whether each window of DevHub's is the key one, told to its own page
 * (`WINDOW_KEY_CALLS`), for every window here: Electron says of each as it
 * gains and loses the keys, and moving them between a window's document and
 * a web page in it says nothing. The page keeps it as one attribute of its
 * root (`shell/windowKey.ts`).
 */

import { WINDOW_KEY_CALLS } from "../../ipc/page.js";
import { electron } from "../electron.js";
import { answerCalls, type PageIpc } from "../pageIpc.js";
import { changed } from "../pageStates.js";

export function tellWindowKey(ipc: Pick<PageIpc, "handle" | "on">): void {
	/** What Electron said of each window last; of one it has not, the window is asked. */
	const said = new WeakMap<Electron.BrowserWindow, boolean>();
	answerCalls(ipc, WINDOW_KEY_CALLS, {
		onWindowKey: (page) => {
			const window = electron.BrowserWindow.fromWebContents(page);
			return window === null
				? undefined
				: (said.get(window) ?? window.isFocused());
		},
	});
	const moved = (window: Electron.BrowserWindow, key: boolean) => {
		said.set(window, key);
		changed(WINDOW_KEY_CALLS.onWindowKey);
	};
	electron.app.on("browser-window-focus", (_event, window) => {
		moved(window, true);
	});
	electron.app.on("browser-window-blur", (_event, window) => {
		moved(window, false);
	});
}
