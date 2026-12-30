import { fakeOf } from "../../model/fake.testKit.js";
import type { SettingsHost } from "./settingsWindow.js";

/** A Settings window's host with `parts` alone. */
export const settingsHostOf = (
	parts: Pick<Partial<SettingsHost>, "secrets">,
): SettingsHost =>
	fakeOf<SettingsHost>("SettingsHost", {
		preloadPath: "/preload.js",
		secrets: undefined,
		themes: undefined,
		trust: undefined,
		extensions: undefined,
		claudeApiKeyState: undefined,
		readApiKeyAgain: undefined,
		...parts,
	});
