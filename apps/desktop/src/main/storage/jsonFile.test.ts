import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	JsonShapeRefused,
	readJsonFile,
	readJsonFileAsync,
	writeFileAtomic,
} from "./jsonFile.js";
import { makeTempDir } from "../../model/testTemp.js";

const list = (value: unknown): readonly number[] => {
	if (!Array.isArray(value)) throw new JsonShapeRefused("it is not a list");
	return value as number[];
};

describe("a small JSON file of DevHub's own", () => {
	it("reads what is there, and nothing, quietly, for a file that is not", async () => {
		const folder = makeTempDir("devhub-json-");
		const path = join(folder, "periods.json");
		expect(readJsonFile(path, list, "x")).toEqual({
			value: undefined,
			refused: undefined,
		});
		writeFileAtomic(path, "[1,2]");
		expect(readJsonFile(path, list, "x").value).toEqual([1, 2]);
		expect((await readJsonFileAsync(path, list, "x")).value).toEqual([1, 2]);
		// Written whole: no temporary file is left beside it.
		expect(readdirSync(folder)).toEqual(["periods.json"]);
	});

	it("sets a file that is not JSON, or not its shape, aside and says where", async () => {
		const folder = makeTempDir("devhub-json-");
		const path = join(folder, "periods.json");
		writeFileSync(path, "{ half");
		const read = readJsonFile(path, list, "the periods start empty");
		expect(read.value).toBeUndefined();
		expect(read.refused).toMatch(
			new RegExp(
				`^${path.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")} could not be read \\(.+\\); it was moved to .+\\.corrupt, and the periods start empty\\.$`,
				"u",
			),
		);
		expect(readFileSync(`${path}.corrupt`, "utf8")).toBe("{ half");
		writeFileSync(path, '{"a":1}');
		const shaped = await readJsonFileAsync(
			path,
			list,
			"the periods start empty",
		);
		expect(shaped.refused).toContain("it is not a list");
		// Never over the one an earlier read set aside: that is the only copy
		// of what the file held then.
		expect(shaped.refused).toContain(`it was moved to ${path}.corrupt.1,`);
		expect(readFileSync(`${path}.corrupt`, "utf8")).toBe("{ half");
		expect(readFileSync(`${path}.corrupt.1`, "utf8")).toBe('{"a":1}');
	});

	it("throws what is not the file's own failure, rather than starting empty", () => {
		const folder = makeTempDir("devhub-json-");
		// A folder where the file should be: not a document that does not read.
		expect(() => readJsonFile(folder, list, "x")).toThrow();
		writeFileAtomic(join(folder, "b.json"), "[1]");
		expect(() =>
			readJsonFile(
				join(folder, "b.json"),
				() => {
					throw new Error("a bug in the reader");
				},
				"x",
			),
		).toThrow("a bug in the reader");
	});
});
