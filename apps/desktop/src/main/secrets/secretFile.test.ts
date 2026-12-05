/**
 * The one rule for a file DevHub reads a secret from (`secretFile.ts`).
 */

import { spawnSync } from "node:child_process";
import {
	chmodSync,
	lstatSync,
	mkdirSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	makeScratchDir,
	removeScratchDir,
	skipUnlessHeld,
} from "../../model/testScratch.js";
import {
	readSecretFile,
	SECRET_FILE_BYTES,
	secretFileRefusal,
} from "./secretFile.js";

describe("a file DevHub reads a secret from", () => {
	let directory: string;
	beforeEach(() => {
		directory = makeScratchDir("secret-file");
	});
	afterEach(() => {
		removeScratchDir(directory);
	});

	const refusal = (path: string) => secretFileRefusal(path, lstatSync(path));

	it("is a 0600 or 0400 file of this login's own", () => {
		for (const mode of [0o600, 0o400]) {
			const path = join(directory, `key-${mode.toString(8)}`);
			writeFileSync(path, "sk-x", { mode });
			expect(refusal(path)).toBeUndefined();
		}
	});

	it("is not one others can read or write, nor one that can be run", () => {
		for (const mode of [0o644, 0o640, 0o700, 0o602]) {
			const path = join(directory, `key-${mode.toString(8)}`);
			writeFileSync(path, "sk-x");
			// Set after: the umask takes bits off a mode given at creation.
			chmodSync(path, mode);
			expect(refusal(path)).toContain(
				`(mode ${mode.toString(8).padStart(4, "0")}); DevHub reads a secret only from a 0600 file`,
			);
		}
	});

	it("is not a symlink, even to a good one, nor a directory", () => {
		const target = join(directory, "key");
		writeFileSync(target, "sk-x", { mode: 0o600 });
		const link = join(directory, "link");
		symlinkSync(target, link);
		expect(refusal(link)).toContain("is a symlink");
		const folder = join(directory, "folder");
		mkdirSync(folder, { mode: 0o700 });
		expect(refusal(folder)).toContain("is not a file");
	});

	it("is not another login's", () => {
		const path = join(directory, "key");
		writeFileSync(path, "sk-x", { mode: 0o600 });
		const stat = lstatSync(path);
		expect(secretFileRefusal(path, stat, stat.uid + 1)).toContain(
			"belongs to another login",
		);
	});

	describe("read by the rule, on the file it opened", () => {
		it("reads a good one, and says none is there", async () => {
			const path = join(directory, "key");
			writeFileSync(path, "sk-x");
			chmodSync(path, 0o600);
			expect(await readSecretFile(path)).toEqual({
				kind: "read",
				text: "sk-x",
			});
			expect(await readSecretFile(join(directory, "none"))).toEqual({
				kind: "absent",
			});
		});

		it("reads one of the most it may hold, and refuses one byte over it", async () => {
			const path = join(directory, "key");
			writeFileSync(path, "k".repeat(SECRET_FILE_BYTES));
			chmodSync(path, 0o600);
			expect(await readSecretFile(path)).toEqual({
				kind: "read",
				text: "k".repeat(SECRET_FILE_BYTES),
			});
			writeFileSync(path, "k".repeat(SECRET_FILE_BYTES + 1));
			expect(await readSecretFile(path)).toEqual({
				kind: "refused",
				why: `${path} is over the ${String(SECRET_FILE_BYTES)} bytes DevHub reads a secret from`,
			});
		});

		it("refuses a symlink without following it, and says so", async () => {
			const target = join(directory, "key");
			writeFileSync(target, "sk-x");
			chmodSync(target, 0o600);
			const link = join(directory, "link");
			symlinkSync(target, link);
			expect(await readSecretFile(link)).toEqual({
				kind: "refused",
				why: `${link} is a symlink; DevHub reads a secret only from a file of its own`,
			});
		});

		it("refuses a pipe at once, never waiting on it", async () => {
			const path = join(directory, "pipe");
			expect(spawnSync("mkfifo", ["-m", "600", path]).status).toBe(0);
			const read = await readSecretFile(path);
			expect(read).toMatchObject({ kind: "refused" });
			expect(read.kind === "refused" && read.why).toContain("is not a file");
		});

		it("says why one cannot be opened", async (context) => {
			skipUnlessHeld(context);
			const path = join(directory, "key");
			writeFileSync(path, "sk-x");
			chmodSync(path, 0o000);
			const read = await readSecretFile(path);
			expect(read).toMatchObject({ kind: "refused" });
			expect(read.kind === "refused" && read.why).toContain(
				`${path} could not be opened (EACCES`,
			);
		});
	});
});
