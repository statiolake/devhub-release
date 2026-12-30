import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { SecretUsed } from "./secretUsed.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const KEY = "devhub://work/openai-api-key";

let state = "";
beforeEach(() => {
	state = makeTempDir("devhub-secret-used-");
});
describe("when a secret was last used", () => {
	it("is on disk as it is said, by reference, and gone with the secret", () => {
		const path = join(state, "secret-uses.json");
		const used = new SecretUsed(path, () => 5_000);
		expect(used.last(KEY)).toBeUndefined();
		used.used(KEY);
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
			version: 1,
			uses: { [KEY]: 5_000 },
		});
		expect(statSync(path).mode & 0o777).toBe(0o600);
		const later = new SecretUsed(path);
		expect(later.last(KEY)).toBe(5_000);
		later.forget(KEY);
		expect(later.last(KEY)).toBeUndefined();
		expect(readFileSync(path, "utf8")).not.toContain(KEY);
	});

	it("counts uses within a minute as one", () => {
		let now = 100_000;
		const used = new SecretUsed(join(state, "secret-uses.json"), () => now);
		used.used(KEY);
		now += 30_000;
		used.used(KEY);
		expect(used.last(KEY)).toBe(100_000);
		now += 60_000;
		used.used(KEY);
		expect(used.last(KEY)).toBe(190_000);
	});

	it("begins empty, saying so, where the file is another program's shape", () => {
		const path = join(state, "secret-uses.json");
		writeFileSync(path, JSON.stringify({ version: 1, uses: { a: "b" } }));
		const used = new SecretUsed(path);
		expect(used.last("a")).toBeUndefined();
		expect(used.refused?.detail).toContain("最後に使った日時");
	});
});
