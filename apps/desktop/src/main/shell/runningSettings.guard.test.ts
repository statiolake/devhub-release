/**
 * `settings.toml` has one reader: `RunningSettings` (`runningSettings.ts`).
 *
 * Everything else asks it or subscribes to it. Each reader of its own was a
 * second answer to "what are the settings", with its own idea of what a file
 * DevHub cannot use means — and one of those ideas was to throw, which stopped
 * every GUI Agent's conversation and every terminal pane over a typo in the
 * file. This walks the app's sources and fails on any way back to that: a
 * `ConfigStore` made or held anywhere else, the file's path or name worked out
 * anywhere else, or its text parsed anywhere but the model that defines it.
 */

import { describe, expect, it } from "vitest";
import { shippedSources } from "../../model/sourceImports.testKit.js";

/** Every source file of the app, tests aside, its comments left out. */
const sources = () =>
	shippedSources().map(({ path, text }) => ({
		path,
		code: withoutComments(text),
	}));

/** The code without its comments, which may name anything they like. */
function withoutComments(text: string): string {
	return text
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** The files `pattern` occurs in, outside `allowed`. */
function offenders(pattern: RegExp, allowed: readonly string[]): string[] {
	return sources()
		.filter(({ path, code }) => !allowed.includes(path) && pattern.test(code))
		.map(({ path }) => path);
}

const OWNER = "main/shell/runningSettings.ts";
/** The model that defines the file: what it says, what of it is read, what is written, who holds it. */
const MODEL = [
	"model/config.ts",
	"model/configPaths.ts",
	"model/configPermissions.ts",
	"model/configReading.ts",
	"model/configStore.ts",
	"model/configWriting.ts",
];

describe("the settings file", () => {
	it("is found by the sources", () => {
		// A walk that found nothing would pass every rule below.
		const paths = sources().map(({ path }) => path);
		expect(paths).toContain(OWNER);
		for (const path of MODEL) expect(paths).toContain(path);
		expect(paths).toContain("main/shell/appController.ts");
	});

	it("is opened by RunningSettings alone", () => {
		expect(
			offenders(/\bConfigStore\b/, [OWNER, "model/configStore.ts"]),
		).toEqual([]);
		expect(
			offenders(/\bdefaultConfigPaths\b/, [
				OWNER,
				"model/configPaths.ts",
				// Tells the shell scripts that start a DevHub where the file is; reads nothing.
				"main/profilePaths.ts",
			]),
		).toEqual([]);
		// A new profile's file is copied in on the way to being opened.
		expect(
			offenders(/\bseedProfileSettings\b/, [OWNER, "main/profileSeed.ts"]),
		).toEqual([]);
	});

	it("is parsed and validated by the model that defines it, for RunningSettings", () => {
		expect(
			offenders(/\b(parseConfigText|parseConfig|interpretConfig)\s*\(/, MODEL),
		).toEqual([]);
	});

	it("is named nowhere else", () => {
		// The file's name, as code: a path built from it is a second reader in
		// the making. A message says the name, and never reads the file.
		expect(
			offenders(/join\([^;]*\bSETTINGS_FILE_NAME\b/, [
				...MODEL,
				"main/profileSeed.ts",
			]),
		).toEqual([]);
		expect(
			offenders(/["'`]settings(\.local)?\.toml["'`]/, [
				"model/workspaceSettings.ts",
				// The names it had, to say of such a file that it is not read.
				"model/configPaths.ts",
			]),
		).toEqual([]);
	});

	it("is not read before it is loaded, from its text", () => {
		// The window used to be made from a forgiving second read of the file
		// (`titleBarModeIn`, `colorThemesIn`, `appearanceModeIn`), which gave
		// a file DevHub refused a theme and a title bar the rest of the app
		// did not have.
		expect(
			offenders(/\b(titleBarModeIn|colorThemesIn|appearanceModeIn)\b/, []),
		).toEqual([]);
	});

	it("has no consumer that can find the settings missing", () => {
		// `config` is always a `Config` (`RunningSettings.config`). A consumer
		// that asks for "no settings" has a way to fail that the file's owner
		// already answered.
		expect(offenders(/\brequireConfig\b|\bcurrentConfig\b/, [])).toEqual([]);
		// The model's own check of a save has what the file said before it, which
		// is nothing for the first.
		expect(
			offenders(/:\s*Config\s*\|\s*undefined/, ["model/configSecrets.ts"]),
		).toEqual([]);
	});
});
