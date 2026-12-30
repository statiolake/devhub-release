/**
 * Which appearance DevHub runs in, and the one writer of
 * `nativeTheme.themeSource`.
 *
 * That is a process-wide fact: what Electron reports the system appearance to
 * be, to every native surface DevHub draws and to every page's
 * `prefers-color-scheme`. DevHub picks the half of `[appearance] theme` from it
 * (`shellTheme.ts`, on `nativeTheme`'s `updated`).
 */

import type { AppearanceConfig } from "../../model/configTables/appearance.js";

type ThemeSource = "system" | "light" | "dark";

type Mode = AppearanceConfig["mode"];

const THEME_SOURCE: Readonly<Record<Mode, ThemeSource>> = {
	// `system` is the only value under which Electron reports the real OS.
	auto: "system",
	light: "light",
	dark: "dark",
};

export class AppearanceMode {
	private write: ((value: ThemeSource) => void) | undefined;
	private mode: Mode = "auto";

	/**
	 * Called once, from `bootstrapShell`, before the settings' appearance is
	 * applied and before any window exists.
	 */
	ownNativeTheme(nativeTheme: { themeSource: ThemeSource }): void {
		this.own((value) => {
			nativeTheme.themeSource = value;
		});
	}

	/** `writer` is told the appearance as it is, and every one applied from here on. */
	own(writer: (value: ThemeSource) => void): void {
		if (this.write) {
			throw new Error("DevHub's appearance already has an owner");
		}
		this.write = writer;
		writer(THEME_SOURCE[this.mode]);
	}

	/**
	 * With no restart: assigning `themeSource` makes Electron fire
	 * `nativeTheme`'s `updated`, which carries it to every page and to the
	 * shell's chrome.
	 */
	apply(mode: Mode): void {
		this.mode = mode;
		this.write?.(THEME_SOURCE[mode]);
	}

	current(): Mode {
		return this.mode;
	}
}

let currentMode: AppearanceMode | undefined;

export function appearanceMode(): AppearanceMode {
	currentMode ??= new AppearanceMode();
	return currentMode;
}
