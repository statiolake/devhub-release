import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";
import { SAID_LIMIT, SaidNotices } from "./saidNotices.js";

describe("which standing notes were said, on disk", () => {
	it("survives a restart, as a hash: a state may quote the settings", () => {
		const folder = makeTempDir("devhub-said-");
		const said = new SaidNotices(folder);
		said.keep("a", "quoted-from-the-file");
		said.keep("b", "x");
		said.drop("b");
		flushUnwrittenFiles();
		expect(
			readFileSync(join(folder, "said-notices.json"), "utf8"),
		).not.toContain("quoted-from-the-file");
		const again = new SaidNotices(folder);
		expect(again.refused).toBeUndefined();
		expect(again.holds("a", "quoted-from-the-file")).toBe(true);
		expect(again.holds("a", "another")).toBe(false);
		expect(again.holds("b", "x")).toBe(false);
	});

	it("keeps so many, and lets the ones said longest ago go", () => {
		const said = new SaidNotices(makeTempDir("devhub-said-"));
		for (let n = 0; n <= SAID_LIMIT; n += 1) said.keep(String(n), "x");
		expect(said.holds("0", "x")).toBe(false);
		expect(said.holds("1", "x")).toBe(true);
	});

	it("sets a file it cannot read aside and says so", () => {
		const folder = makeTempDir("devhub-said-");
		const path = join(folder, "said-notices.json");
		writeFileSync(path, "[1]");
		const said = new SaidNotices(folder);
		expect(said.holds("a", "x")).toBe(false);
		expect(said.refused?.detail).toContain(`${path}.corrupt に移し`);
	});
});
