/** Hear of `window` coming in sight or going out of it: shown, hidden, minimised or restored. */
export function onWindowSeen(
	window: Electron.BrowserWindow,
	changed: () => void,
): void {
	for (const event of ["show", "hide", "minimize", "restore"] as const)
		window.on(event as "show", changed);
}

/** Whether `window` is in sight: shown, and not minimised. */
export function isWindowSeen(window: Electron.BrowserWindow): boolean {
	return window.isVisible() && !window.isMinimized();
}

/** `window` in front, with the keys. One in the Dock is not visible, and `focus` does nothing to one that is not. */
export function toFront(window: Electron.BrowserWindow): void {
	if (window.isMinimized()) window.restore();
	window.show();
	window.focus();
}
