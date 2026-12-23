/** A directory that is DevHub's alone on this machine, made or found. */

import { chmodSync, mkdirSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Refusal } from "../../model/refusal.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { privateDirectory } from "./privateDirectory.js";

const mode = (path: string) => statSync(path).mode & 0o777;

describe("a directory of DevHub's own on this machine", () => {
	const root = makeTempDir("devhub-private-");

	it("is shut to everybody else, whether it was made or was there", () => {
		const made = join(root, "a", "b");
		privateDirectory(made);
		expect(mode(made)).toBe(0o700);
		const found = join(root, "found");
		mkdirSync(found);
		chmodSync(found, 0o755);
		privateDirectory(found);
		expect(mode(found)).toBe(0o700);
		// A link the person made to a folder of their own is that folder.
		const linked = join(root, "linked");
		symlinkSync(found, linked);
		chmodSync(found, 0o755);
		privateDirectory(linked);
		expect(mode(found)).toBe(0o700);
	});

	it("is refused when it is somebody else's, saying which", () => {
		const theirs = join(root, "theirs");
		mkdirSync(theirs);
		const uid = vi
			.spyOn(process as { getuid(): number }, "getuid")
			.mockReturnValue(statSync(theirs).uid + 1);
		try {
			expect(() => privateDirectory(theirs)).toThrow(Refusal);
			expect(() => privateDirectory(theirs)).toThrow(theirs);
		} finally {
			uid.mockRestore();
		}
	});
});
