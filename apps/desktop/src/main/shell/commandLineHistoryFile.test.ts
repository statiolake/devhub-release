import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	historyPath,
	readHistory,
	writeHistory,
} from "./commandLineHistoryFile.js";

describe("the command line's history on disk", () => {
	it("survives a restart, and holds no line twice", () => {
		const path = historyPath(mkdtempSync(join(tmpdir(), "devhub-history-")));
		expect(readHistory(path)).toEqual([]);
		writeHistory(path, ["w", "pane list", "w"]);
		// Read back by the one rule: the earlier copy is gone, the newest last.
		expect(readHistory(path)).toEqual(["pane list", "w"]);
	});

	it("says a file that is not a list of lines", () => {
		const path = historyPath(mkdtempSync(join(tmpdir(), "devhub-history-")));
		writeFileSync(path, '{"lines":1}');
		expect(() => readHistory(path)).toThrow(/not a list of command lines/u);
	});
});
