/**
 * The Workspace's `.devhub/` keeps DevHub's own files out of git with one
 * `.gitignore` (`model/devhubFolder.ts`): everything but the repository's
 * settings file, written once and never over one that is there.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	DEVHUB_FOLDER_IGNORE,
	DEVHUB_FOLDER_KEPT,
	devhubFolderIgnoreText,
} from "../../model/devhubFolder.js";
import { makeScratchDir } from "../../model/testScratch.js";
import { prepareDevhubFolder } from "./devhubFolder.js";

describe("prepareDevhubFolder", () => {
	it("keeps the repository's settings file and nothing else", () => {
		expect(DEVHUB_FOLDER_KEPT).toEqual(["editor-settings.toml"]);
	});

	it("writes the .gitignore once and leaves one that is there", () => {
		const root = makeScratchDir("devhub-folder");
		prepareDevhubFolder(root);
		const file = join(root, DEVHUB_FOLDER_IGNORE);
		expect(readFileSync(file, "utf8")).toBe(devhubFolderIgnoreText());
		writeFileSync(file, "own\n");
		prepareDevhubFolder(root);
		expect(readFileSync(file, "utf8")).toBe("own\n");
	});

	it("is what git ignores: DevHub's own files, not the settings", () => {
		const root = makeScratchDir("devhub-folder-git");
		execFileSync("git", ["init", "-q", root]);
		prepareDevhubFolder(root);
		mkdirSync(join(root, ".devhub", "dropped"), { recursive: true });
		writeFileSync(join(root, ".devhub", "dropped", "a.png"), "x");
		writeFileSync(join(root, ".devhub", "editor-settings.toml"), "");
		const status = execFileSync(
			"git",
			["-C", root, "status", "--porcelain", "--untracked-files=all"],
			{ encoding: "utf8" },
		);
		expect(status.trim()).toBe("?? .devhub/editor-settings.toml");
	});
});
