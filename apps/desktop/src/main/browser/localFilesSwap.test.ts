/**
 * A local folder's page reads the file it checked, not one put in its
 * place between the check and the read (`readInside`, `localFiles.ts`):
 * a folder on the way swapped for a symlink out is caught after opening.
 */

import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Run once, right before the next `open`: the swap, between check and read. */
let beforeOpen: (() => void) | undefined;
vi.mock("node:fs/promises", async (original) => {
	const real = await original<typeof import("node:fs/promises")>();
	return {
		...real,
		open: (...args: Parameters<typeof real.open>) => {
			const swap = beforeOpen;
			beforeOpen = undefined;
			swap?.();
			return real.open(...args);
		},
	};
});

const { readInside } = await import("./localFiles.js");

describe("a local folder's page read while the folder changes", () => {
	let base = "";
	let root = "";
	beforeEach(() => {
		base = realpathSync(mkdtempSync(join(tmpdir(), "local-swap-")));
		root = join(base, "site");
		mkdirSync(join(root, "pages"), { recursive: true });
		writeFileSync(join(root, "pages", "a.html"), "<p>inside</p>");
		mkdirSync(join(base, "outside"));
		writeFileSync(join(base, "outside", "a.html"), "<p>outside</p>");
	});
	afterEach(() => {
		beforeOpen = undefined;
		rmSync(base, { recursive: true, force: true });
	});
	it("reads the file inside, as it is", async () => {
		const file = await readInside(
			pathToFileURL(join(root, "pages", "a.html")).href,
			root,
		);
		expect(file?.bytes.toString()).toBe("<p>inside</p>");
	});

	it("refuses a file whose folder became a symlink out after the check", async () => {
		beforeOpen = () => {
			renameSync(join(root, "pages"), join(root, "was-pages"));
			symlinkSync(join(base, "outside"), join(root, "pages"));
		};
		expect(
			await readInside(pathToFileURL(join(root, "pages", "a.html")).href, root),
		).toBeUndefined();
		expect(beforeOpen).toBeUndefined();
	});
});
