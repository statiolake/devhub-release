/**
 * The Workspace's `.devhub/` keeps DevHub's own files out of git with one
 * `.gitignore` (`devhubFolder.ts`): everything but the repository's
 * settings file, written once and never over one that is there.
 */

import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	DEVHUB_FOLDER_IGNORE,
	DEVHUB_FOLDER_KEPT,
	devhubFolderIgnoreText,
	prepareDevhubFolder,
} from "./devhubFolder.js";
import { makeScratchDir } from "../../model/scratch.testKit.js";

describe("prepareDevhubFolder", () => {
	it("keeps the repository's settings file and nothing else", () => {
		expect(DEVHUB_FOLDER_KEPT).toEqual(["editor-settings.toml"]);
	});

	it("writes the .gitignore once and leaves one that is there", () => {
		const root = makeScratchDir("devhub-folder");
		prepareDevhubFolder(root, ".devhub/downloads");
		const file = join(root, DEVHUB_FOLDER_IGNORE);
		expect(readFileSync(file, "utf8")).toBe(devhubFolderIgnoreText());
		writeFileSync(file, "own\n");
		prepareDevhubFolder(root, ".devhub/downloads");
		expect(readFileSync(file, "utf8")).toBe("own\n");
	});

	it("is what git ignores: DevHub's own files, not the settings", () => {
		const root = makeScratchDir("devhub-folder-git");
		execFileSync("git", ["init", "-q", root]);
		prepareDevhubFolder(root, ".devhub/downloads");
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

	it("makes the folder asked for, and one that is a link within the Workspace is one", () => {
		const root = makeScratchDir("devhub-folder-made");
		expect(prepareDevhubFolder(root, ".devhub/downloads")).toBe(
			join(root, ".devhub/downloads"),
		);
		const linked = makeScratchDir("devhub-folder-linked");
		mkdirSync(join(linked, "inbox"));
		mkdirSync(join(linked, ".devhub"));
		symlinkSync("../inbox", join(linked, ".devhub/downloads"));
		prepareDevhubFolder(linked, ".devhub/downloads");
		expect(existsSync(join(linked, ".devhub/downloads"))).toBe(true);
	});

	it("writes nothing through a link that leads out of the Workspace, and says which", () => {
		for (const link of [".devhub", ".devhub/downloads"])
			for (const there of [true, false]) {
				const root = makeScratchDir("devhub-folder-link");
				const outside = makeScratchDir("devhub-folder-outside");
				const to = there ? outside : join(outside, "gone");
				if (link !== ".devhub") mkdirSync(join(root, ".devhub"));
				symlinkSync(to, join(root, link));
				expect(() => prepareDevhubFolder(root, ".devhub/downloads")).toThrow(
					`${link} はワークスペースのフォルダの外 (${there ? realpathSync(outside) : "ない場所"}) を指すリンク`,
				);
				expect(readdirSync(outside)).toEqual([]);
			}
	});
});
