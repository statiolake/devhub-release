export function onWindowSeen(
	window: Electron.BrowserWindow,
	changed: () => void,
): void {
	for (const event of ["show", "hide", "minimize", "restore"] as const)
		window.on(event as "show", changed);
}

export function isWindowSeen(window: Electron.BrowserWindow): boolean {
	return window.isVisible() && !window.isMinimized();
}

/** One in the Dock is not visible, and `focus` does nothing to one that is not. */
export function toFront(window: Electron.BrowserWindow): void {
	if (window.isMinimized()) window.restore();
	window.show();
	window.focus();
}
