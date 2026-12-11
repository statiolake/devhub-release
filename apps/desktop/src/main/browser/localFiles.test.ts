import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	fileInside,
	localPartition,
	LOCAL_PARTITION_PREFIX,
} from "./localFiles.js";

describe("what a local folder's profile serves", () => {
	let base = "";
	let root = "";
	beforeEach(() => {
		base = realpathSync(mkdtempSync(join(tmpdir(), "local-files-")));
		root = join(base, "site");
		mkdirSync(join(root, "pages"), { recursive: true });
		writeFileSync(join(root, "index.html"), "<p>in</p>");
		writeFileSync(join(root, "pages", "a.html"), "<p>a</p>");
		writeFileSync(join(base, "secret.txt"), "out");
		symlinkSync(join(base, "secret.txt"), join(root, "link.txt"));
		symlinkSync(join(root, "pages"), join(root, "inner"));
	});
	afterEach(() => {
		rmSync(base, { recursive: true, force: true });
	});
	const url = (path: string) => pathToFileURL(path).href;

	it("serves a file inside the folder, by its real path", async () => {
		expect(await fileInside(url(join(root, "index.html")), root)).toBe(
			join(root, "index.html"),
		);
		expect(await fileInside(url(join(root, "inner", "a.html")), root)).toBe(
			join(root, "pages", "a.html"),
		);
	});

	it("refuses a file outside it: beside it, by `..`, by a symlink out", async () => {
		expect(
			await fileInside(url(join(base, "secret.txt")), root),
		).toBeUndefined();
		expect(
			await fileInside(`file://${root}/pages/../../secret.txt`, root),
		).toBeUndefined();
		expect(await fileInside(url(join(root, "link.txt")), root)).toBeUndefined();
		expect(await fileInside("file:///etc/passwd", root)).toBeUndefined();
	});

	it("refuses what is not there, another scheme, and a file on another host", async () => {
		expect(
			await fileInside(url(join(root, "gone.html")), root),
		).toBeUndefined();
		expect(
			await fileInside("https://example.com/index.html", root),
		).toBeUndefined();
		expect(
			await fileInside(`file://server${root}/index.html`, root),
		).toBeUndefined();
	});

	it("gives each folder a profile of its own, in memory", () => {
		const one = localPartition("/a/site");
		expect(one.startsWith(LOCAL_PARTITION_PREFIX)).toBe(true);
		expect(one.startsWith("persist:")).toBe(false);
		expect(localPartition("/a/site")).toBe(one);
		expect(localPartition("/a/other")).not.toBe(one);
	});
});
