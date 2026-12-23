import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devhubOwner, OWNER_FILE } from "./owner.js";
import { isOwnerId } from "./owner.js";

describe("this DevHub's owner id", () => {
	it("is made once and kept: the next launch is the same DevHub", () => {
		const dir = mkdtempSync(join(tmpdir(), "owner-"));
		const said: string[] = [];
		const first = devhubOwner(join(dir, OWNER_FILE), (s) => said.push(s));
		expect(isOwnerId(first)).toBe(true);
		expect(devhubOwner(join(dir, OWNER_FILE), (s) => said.push(s))).toBe(first);
		expect(said).toEqual([]);
	});

	it("differs between two user-data directories (two Macs, two profiles)", () => {
		const one = devhubOwner(
			join(mkdtempSync(join(tmpdir(), "owner-")), OWNER_FILE),
			() => undefined,
		);
		const two = devhubOwner(
			join(mkdtempSync(join(tmpdir(), "owner-")), OWNER_FILE),
			() => undefined,
		);
		expect(one).not.toBe(two);
	});

	it("sets aside a file that is not an id, says so, and starts a new one", () => {
		const dir = mkdtempSync(join(tmpdir(), "owner-"));
		writeFileSync(join(dir, OWNER_FILE), "not an id\n");
		const said: string[] = [];
		const made = devhubOwner(join(dir, OWNER_FILE), (s) => said.push(s));
		expect(isOwnerId(made)).toBe(true);
		expect(said).toHaveLength(1);
		expect(said[0]).toMatch(/left running, as another DevHub's/);
		expect(readFileSync(join(dir, `${OWNER_FILE}.corrupt`), "utf8")).toBe(
			"not an id\n",
		);
	});
});
