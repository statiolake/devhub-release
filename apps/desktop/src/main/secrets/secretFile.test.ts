/**
 * The one rule for a file DevHub reads a secret from (`secretFile.ts`).
 */

import { needs } from "../../model/needs.testKit.js";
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
	lacksPermissions,
} from "../../model/scratch.testKit.js";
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
			const others =
				mode === 0o700 ? "" : "（ほかのログインにも開かれています）";
			expect(refusal(path)).toContain(
				` の mode が ${mode.toString(8).padStart(4, "0")} です${others}。DevHub はシークレットを、mode が 0600 か 0400 のファイルからだけ読みます`,
			);
		}
	});

	it("is not a symlink, even to a good one, nor a directory", () => {
		const target = join(directory, "key");
		writeFileSync(target, "sk-x", { mode: 0o600 });
		const link = join(directory, "link");
		symlinkSync(target, link);
		expect(refusal(link)).toContain("はシンボリックリンクです");
		const folder = join(directory, "folder");
		mkdirSync(folder, { mode: 0o700 });
		expect(refusal(folder)).toContain("はファイルではありません");
	});

	it("is not another login's", () => {
		const path = join(directory, "key");
		writeFileSync(path, "sk-x", { mode: 0o600 });
		const stat = lstatSync(path);
		expect(secretFileRefusal(path, stat, stat.uid + 1)).toContain(
			"は別のログイン",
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
			// Nor the folder it would be in: that name is a file's.
			expect(await readSecretFile(join(path, "none"))).toEqual({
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
				reason: `${path} は DevHub がシークレットを読む上限 ${String(SECRET_FILE_BYTES)} バイトを超えています`,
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
				reason: `${link} はシンボリックリンクです。DevHub はシークレットを専用のファイルからだけ読みます`,
			});
		});

		it("refuses a pipe at once, never waiting on it", async () => {
			const path = join(directory, "pipe");
			expect(spawnSync("mkfifo", ["-m", "600", path]).status).toBe(0);
			const read = await readSecretFile(path);
			expect(read).toMatchObject({ kind: "refused" });
			expect(read.kind === "refused" && read.reason).toContain(
				"はファイルではありません",
			);
		});

		it("says why one cannot be opened", needs(lacksPermissions), async () => {
			const path = join(directory, "key");
			writeFileSync(path, "sk-x");
			chmodSync(path, 0o000);
			const read = await readSecretFile(path);
			expect(read).toMatchObject({ kind: "refused" });
			expect(read.kind === "refused" && read.reason).toContain(
				`${path} を開けませんでした（権限がありません）`,
			);
		});
	});
});
