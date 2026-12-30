/** Every theme `[appearance] theme` can name, for the Settings window. */

import type { SettingsThemesWire } from "../../ipc/settings.js";
import type { SettingsThemesHost } from "./settingsWindow.js";
import type { ShellTheme } from "./shellTheme.js";

export interface ThemeSettingsOptions {
	readonly theme: () => ShellTheme;
}

export function themeSettings(
	options: ThemeSettingsOptions,
): SettingsThemesHost {
	return {
		themes(): Promise<SettingsThemesWire> {
			const shell = options.theme();
			const temporary = shell.temporaryTheme();
			return Promise.resolve({
				available: shell.available().map((theme) => ({ ...theme })),
				...(temporary ? { temporary: temporary.name } : {}),
			});
		},
		revertTemporary() {
			const shell = options.theme();
			if (shell.temporaryTheme()) shell.wearTemporarily(undefined, "session");
		},
	};
}
