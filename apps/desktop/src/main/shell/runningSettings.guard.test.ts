/**
 * `settings.toml` has one reader, `RunningSettings`: a second is a second
 * answer to "what are the settings", with its own idea of what a file DevHub
 * cannot use means.
 */

import { describe, expect, it } from "vitest";
import {
	shippedSources,
	withoutComments,
} from "../../model/sourceImports.testKit.js";

const sources = () =>
	shippedSources().map(({ path, text }) => ({
		path,
		code: withoutComments(text),
	}));

function offenders(pattern: RegExp, allowed: readonly string[]): string[] {
	return sources()
		.filter(({ path, code }) => !allowed.includes(path) && pattern.test(code))
		.map(({ path }) => path);
}

const OWNER = "main/shell/runningSettings.ts";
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
		// A path built from the name is a second reader in the making; a message that
		// says it reads nothing.
		expect(
			offenders(/join\((?:[^;()]|\([^()]*\))*\bSETTINGS_FILE_NAME\b/, [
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
		// A forgiving second read of the file: it gives the window a theme and a
		// title bar the rest of the app does not have.
		expect(
			offenders(/\b(titleBarModeIn|colorThemesIn|appearanceModeIn)\b/, []),
		).toEqual([]);
	});

	it("has no consumer that can find the settings missing", () => {
		expect(offenders(/\brequireConfig\b|\bcurrentConfig\b/, [])).toEqual([]);
		// The model's own check of a save has what the file said before it, which
		// is nothing for the first.
		expect(
			offenders(/:\s*Config\s*\|\s*undefined/, ["model/configSecrets.ts"]),
		).toEqual([]);
	});
});
