/** The system's own open dialog. */
import { electron } from "./electron.js";

/** What the person chose in it, over `window` while there is one; none when they cancelled. */
export async function chosenInDialog(
	window: Electron.BrowserWindow | undefined,
	options: Electron.OpenDialogOptions,
): Promise<readonly string[]> {
	const result =
		window === undefined || window.isDestroyed()
			? await electron.dialog.showOpenDialog(options)
			: await electron.dialog.showOpenDialog(window, options);
	return result.canceled ? [] : result.filePaths;
}
