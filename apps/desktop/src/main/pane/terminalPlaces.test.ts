import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";
import { TerminalPlaces } from "./terminalPlaces.js";

function places() {
	const path = join(
		mkdtempSync(join(tmpdir(), "places-")),
		"terminal-places.json",
	);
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
		first.seen("r1", { cwd: "/work/alpha" });
		first.seen("r2", { container: true });
		first.seen("r3", { cwd: "/work/beta" });
		first.moved("r1", "/work/alpha/src");
		first.moved("r2", "/home/user");
		// No terminal's: an Agent's PTY.
		first.moved("a1", "/work/alpha");
		first.keepOnly(new Set(["r1", "r2"]));
		flushUnwrittenFiles();
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
			r1: { cwd: "/work/alpha/src" },
			r2: { container: true },
		});
		const next = open();
		expect(next.of("r1")).toEqual({ cwd: "/work/alpha/src" });
		expect(next.of("r2")).toEqual({ container: true });
		expect(next.of("r3")).toBeUndefined();
		expect(refused).toEqual([]);
	});

	it("one that does not read is said, and nothing is known", () => {
		const { path, refused, open } = places();
		writeFileSync(path, JSON.stringify({ r1: { cwd: 3 } }));
		expect(open().of("r1")).toBeUndefined();
		expect(refused).toHaveLength(1);
	});
});
