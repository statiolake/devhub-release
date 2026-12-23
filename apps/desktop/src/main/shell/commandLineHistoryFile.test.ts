import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";
import { CommandLineHistory } from "./commandLineHistoryFile.js";

describe("the command line's history on disk", () => {
	it("survives a restart, and holds no line twice", () => {
		const folder = makeTempDir("devhub-history-");
		const history = new CommandLineHistory(folder);
		expect(history.lines).toEqual([]);
		for (const line of ["w", "pane list", "w"]) history.push(line);
		expect(history.lines).toEqual(["pane list", "w"]);
		flushUnwrittenFiles();
		const again = new CommandLineHistory(folder);
		expect(again.lines).toEqual(["pane list", "w"]);
		expect(again.refused).toBeUndefined();
	});

	it("sets a file that is not a list of lines aside, says so, and starts empty", () => {
		const folder = makeTempDir("devhub-history-");
		const path = join(folder, "command-line-history.json");
		writeFileSync(path, '{"lines":1}');
		const history = new CommandLineHistory(folder);
		expect(history.lines).toEqual([]);
		expect(history.refused?.detail).toContain(`${path}.corrupt に移し`);
		expect(readFileSync(`${path}.corrupt`, "utf8")).toBe('{"lines":1}');
	});
});
