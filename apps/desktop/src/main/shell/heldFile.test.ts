/**
 * A person's file DevHub runs on, held (`heldFile.ts`): a change made
 * outside DevHub is not the text in use until the person says to reload it.
 */

import {
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PendingChange } from "../../model/pendingChange.js";
import { programChanges, tomlChanges } from "../../model/settingsDiff.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { HeldFile } from "./heldFile.js";

let directory: string;
let file: string;

beforeEach(() => {
	directory = makeScratchDir("held-file");
	file = join(directory, "editor-settings.toml");
});

afterEach(() => {
	removeScratchDir(directory);
});

function held(diff: typeof tomlChanges | typeof programChanges = tomlChanges): {
	readonly held: HeldFile;
	readonly applied: (string | undefined)[];
	readonly pending: (PendingChange | undefined)[];
} {
	const applied: (string | undefined)[] = [];
	const pending: (PendingChange | undefined)[] = [];
	const made: HeldFile = new HeldFile({
		file,
		diff,
		applied: () => {
			try {
				applied.push(made.text());
			} catch {
				applied.push("(cannot be read)");
			}
		},
		pending: (change) => pending.push(change),
	});
	return { held: made, applied, pending };
}

describe("a held file", () => {
	it("is read as it is at start, and a file not there is none", () => {
		expect(held().held.text()).toBeUndefined();
		writeFileSync(file, "a = 1\n");
		expect(held().held.text()).toBe("a = 1\n");
	});

	it("does not write over bytes that are no text", async () => {
		const bytes = Buffer.from([...Buffer.from("a = 1 # "), 0x93, 0xfa, 10]);
		writeFileSync(file, bytes);
		await expect(held().held.write("a = 2\n")).rejects.toThrow(/UTF-8/u);
		expect(readFileSync(file)).toEqual(bytes);
	});

	it("keeps the text in use when the file changes, and asks once with the diff", async () => {
		writeFileSync(file, "a = 1\n");
		const { held: one, applied, pending } = held();
		writeFileSync(file, "a = 2\n");
		await one.check();
		await one.check();
		expect(one.text()).toBe("a = 1\n");
		expect(applied).toEqual([]);
		expect(pending).toHaveLength(1);
		expect(pending[0]?.lines).toEqual(["a: 1 → 2"]);
		expect(one.pending).toEqual(pending[0]);
	});

	it("runs on the file once the person says to reload it", async () => {
		writeFileSync(file, "a = 1\n");
		const { held: one, applied, pending } = held();
		writeFileSync(file, "a = 2\n");
		await one.check();
		expect(await one.accept(pending[0]?.revision ?? "")).toBe(true);
		expect(one.text()).toBe("a = 2\n");
		expect(applied).toEqual(["a = 2\n"]);
		expect(pending.at(-1)).toBeUndefined();
		expect(one.pending).toBeUndefined();
	});

	it("applies nothing on an answer to a diff the file is no longer, and asks again", async () => {
		writeFileSync(file, "a = 1\n");
		const { held: one, applied, pending } = held();
		writeFileSync(file, "a = 2\n");
		await one.check();
		writeFileSync(file, "a = 3\n");
		expect(await one.accept(pending[0]?.revision ?? "")).toBe(false);
		expect(one.text()).toBe("a = 1\n");
		expect(applied).toEqual([]);
		expect(pending.map((change) => change?.lines)).toEqual([
			["a: 1 → 2"],
			["a: 1 → 3"],
		]);
	});

	it("no longer asks once the file is put back, or removed and put back", async () => {
		writeFileSync(file, "a = 1\n");
		const { held: one, pending } = held();
		rmSync(file);
		await one.check();
		expect(pending[0]?.lines).toEqual(["a: 1 →（未設定）"]);
		writeFileSync(file, "a = 1\n");
		await one.check();
		expect(pending).toHaveLength(2);
		expect(pending[1]).toBeUndefined();
		expect(one.text()).toBe("a = 1\n");
	});

	it("takes a change with nothing to show as it is", async () => {
		writeFileSync(file, "a = 1\n");
		const { held: one, applied, pending } = held();
		writeFileSync(file, "# why\na = 1\n");
		await one.check();
		expect(one.text()).toBe("# why\na = 1\n");
		expect(applied).toHaveLength(1);
		expect(pending).toEqual([]);
	});

	it("takes a text that cannot be diffed as it is, and asks about the next one from the last that could", async () => {
		writeFileSync(file, "a = 1\n");
		const { held: one, applied, pending } = held();
		writeFileSync(file, "[a\n");
		await one.check();
		// What reads it says it is not TOML, and runs on what it last used.
		expect(one.text()).toBe("[a\n");
		expect(applied).toHaveLength(1);
		writeFileSync(file, "a = 2\n");
		await one.check();
		expect(one.text()).toBe("[a\n");
		expect(pending[0]?.lines).toEqual(["a: 1 → 2"]);
	});

	it("reads the first text that can be diffed, in a run that started on one that could not", async () => {
		writeFileSync(file, "[a\n");
		const { held: one, pending } = held();
		writeFileSync(file, "a = 2\n");
		await one.check();
		expect(one.text()).toBe("a = 2\n");
		expect(pending).toEqual([]);
		writeFileSync(file, "a = 3\n");
		await one.check();
		expect(one.text()).toBe("a = 2\n");
		expect(pending).toHaveLength(1);
	});

	it("is the text DevHub itself writes at once; over a file changed outside, the write is refused", async () => {
		writeFileSync(file, "a = 1\n");
		const { held: one, applied, pending } = held();
		await one.write("a = 5\n");
		expect(one.text()).toBe("a = 5\n");
		expect(readFileSync(file, "utf8")).toBe("a = 5\n");
		await one.check();
		expect(applied).toEqual([]);
		expect(pending).toEqual([]);

		writeFileSync(file, "a = 6\n");
		await expect(one.write("a = 7\n")).rejects.toThrow(
			/DevHub の外で変更されていて、その変更がまだ適用されていないため、書き込みませんでした/,
		);
		expect(readFileSync(file, "utf8")).toBe("a = 6\n");
		expect(pending[0]?.lines).toEqual(["a: 5 → 6"]);
	});

	it("that is a link is written where it leads, and stays a link; leading nowhere, it is not written", async () => {
		const target = join(directory, "dotfiles.toml");
		writeFileSync(target, "a = 1\n");
		symlinkSync(target, file);
		const { held: one } = held();
		await one.write("a = 5\n");
		expect(lstatSync(file).isSymbolicLink()).toBe(true);
		expect(readFileSync(target, "utf8")).toBe("a = 5\n");
		expect(readdirSync(directory).sort()).toEqual([
			"dotfiles.toml",
			"editor-settings.toml",
		]);

		rmSync(target);
		await expect(held().held.write("a = 6\n")).rejects.toThrow(
			/リンク先のファイルがない/,
		);
		expect(lstatSync(file).isSymbolicLink()).toBe(true);
	});

	it("leaves a file that cannot be read to its reader: text throws while it cannot, and nothing waits", async () => {
		writeFileSync(file, "a = 1\n");
		const { held: one, applied, pending } = held();
		// A folder in the file's place: a read that fails, not a file not there.
		rmSync(file);
		mkdirSync(file);
		await one.check();
		expect(() => one.text()).toThrow(/EISDIR/);
		expect(applied).toHaveLength(1);
		expect(pending).toEqual([]);
		rmSync(file, { recursive: true });
		writeFileSync(file, "a = 1\n");
		await one.check();
		expect(one.text()).toBe("a = 1\n");
		expect(applied).toHaveLength(2);
		expect(pending).toEqual([]);
	});

	it("starts on a file that cannot be read without failing", () => {
		mkdirSync(file);
		const { held: one } = held();
		expect(() => one.text()).toThrow(/EISDIR/);
	});

	it("asks about a program by its lines", async () => {
		writeFileSync(file, "one\ntwo\n");
		const { held: one, pending } = held(programChanges);
		writeFileSync(file, "one\nthree\n");
		await one.check();
		expect(pending[0]?.lines).toEqual(["- two", "+ three"]);
	});
});
