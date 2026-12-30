import { aNumberedPtyId } from "../../model/ids.testKit.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";
import { TerminalPlaces } from "./terminalPlaces.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const R1 = aNumberedPtyId(1);
const R2 = aNumberedPtyId(2);
const R3 = aNumberedPtyId(3);
const A1 = aNumberedPtyId(4);

function places() {
	const path = join(makeTempDir("places-"), "terminal-places.json");
	const refused: string[] = [];
	return {
		path,
		refused,
		open: () => {
			const made = new TerminalPlaces(path);
			if (made.refused !== undefined) refused.push(made.refused.summary);
			return made;
		},
	};
}

describe("where each terminal was", () => {
	it("is there for the next run, a container's as the container's, and only of panes still held", () => {
		const { path, refused, open } = places();
		const first = open();
		first.seen(R1, { cwd: "/work/alpha" });
		first.seen(R2, { container: true });
		first.seen(R3, { cwd: "/work/beta" });
		first.moved(R1, "/work/alpha/src");
		first.moved(R2, "/home/user");
		// No terminal's: an Agent's PTY.
		first.moved(A1, "/work/alpha");
		first.keepOnly(new Set([R1, R2]));
		flushUnwrittenFiles();
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
			[R1]: { cwd: "/work/alpha/src" },
			[R2]: { container: true },
		});
		const next = open();
		expect(next.of(R1)).toEqual({ cwd: "/work/alpha/src" });
		expect(next.of(R2)).toEqual({ container: true });
		expect(next.of(R3)).toBeUndefined();
		expect(refused).toEqual([]);
	});

	it("one that does not read is said, and nothing is known", () => {
		const { path, refused, open } = places();
		writeFileSync(path, JSON.stringify({ [R1]: { cwd: 3 } }));
		expect(open().of(R1)).toBeUndefined();
		expect(refused).toHaveLength(1);
	});
});
