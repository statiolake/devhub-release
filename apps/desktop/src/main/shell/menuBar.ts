/**
 * On Linux Electron draws the menu as a bar in every window, in the GTK theme's
 * colours (`docs/window-and-pages.md`): it is hidden until Alt is pressed.
 * (`GTK_THEME=<theme>:dark` at launch would paint it dark, but only as things
 * were when DevHub started, never following a change.)
 */
export function menuBarOptions(
	platform: NodeJS.Platform = process.platform,
): Pick<Electron.BrowserWindowConstructorOptions, "autoHideMenuBar"> {
	return platform === "linux" ? { autoHideMenuBar: true } : {};
}
