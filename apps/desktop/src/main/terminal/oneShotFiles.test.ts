import { existsSync, readFileSync, statSync } from "node:fs";
import { expect, it } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { LocalRuntime } from "../runtime/local.js";
import { OneShotFiles } from "./oneShotFiles.js";

it("a file for one tmux invocation is the person's alone, under a name of its own, and goes once read", async () => {
	const files = new OneShotFiles({
		host: new LocalRuntime(),
		directory: makeTempDir("one-shot-"),
		reportAnomaly: (failure) => {
			throw failure;
		},
	});
	const file = await files.create("pty", "TOKEN='placeholder'");
	expect(readFileSync(file.path, "utf8")).toBe("TOKEN='placeholder'");
	expect(statSync(file.path).mode & 0o777).toBe(0o600);
	expect((await files.create("pty", "")).path).not.toBe(file.path);
	await files.discard(file);
	expect(existsSync(file.path)).toBe(false);
});
