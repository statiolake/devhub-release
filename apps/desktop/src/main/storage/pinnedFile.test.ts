import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { PinnedFile } from "./pinnedFile.js";

interface Pin {
	readonly name: string;
	readonly digest: string;
}

function pins() {
	const folder = join(makeTempDir("devhub-pins-"), "pins");
	mkdirSync(folder);
	const path = join(folder, "lock.json");
	const file = new PinnedFile<Pin>(path, {
		nameOf: (pin) => pin.name,
		decode: (value) => value as readonly Pin[],
		text: (entries) => JSON.stringify(entries),
		refuse: ({ why }) => new Error(why),
	});
	return { folder, path, file };
}

const PIN: Pin = { name: "a", digest: "1" };

describe("a lock file", () => {
	it("holds a pin once it is on disk: one that could not be written is none", () => {
		const { folder, path, file } = pins();
		file.put(PIN);
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual([PIN]);
		rmSync(folder, { recursive: true });
		writeFileSync(folder, "a file where the folder was");
		expect(() => file.put({ ...PIN, digest: "2" })).toThrow();
		expect(() => file.forget("a")).toThrow();
		expect(file.entries()).toEqual([PIN]);
	});

	it("takes nothing written into it since it was read", () => {
		const { path, file } = pins();
		expect(file.entries()).toEqual([]);
		writeFileSync(path, JSON.stringify([PIN]));
		expect(file.get("a")).toBeUndefined();
	});
});
