/**
 * Appearance's colour themes, behind the Settings window: every theme
 * `[appearance] theme` can name (Theme: Preview… to try them on is the
 * command `preview_color_theme`, which Settings' button runs).
 */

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
