/** What of an npm install is recorded, and refused when it cannot be (`npm.ts`). */

import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { npmArtifacts, npmBin } from "./npm.js";

function installed(packages: Record<string, unknown>): string {
	const directory = mkdtempSync(join(tmpdir(), "devhub-npm-"));
	writeFileSync(
		join(directory, "package-lock.json"),
		JSON.stringify({ packages: { "": {}, ...packages } }),
	);
	return directory;
}

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

describe("npmArtifacts", () => {
	it("is each tarball by its integrity, and a git repository by its commit", () => {
		expect(
			npmArtifacts(
				installed({
					"node_modules/a": {
						resolved: "https://registry.example.com/a.tgz",
						integrity: "sha512-aaa",
					},
					"node_modules/a/node_modules/b": { inBundle: true },
					"node_modules/c": {
						resolved: `git+ssh://git@example.com/c.git#${COMMIT}`,
					},
				}),
			),
		).toEqual([
			{ url: `git+ssh://git@example.com/c.git#${COMMIT}`, digest: COMMIT },
			{ url: "https://registry.example.com/a.tgz", digest: "sha512-aaa" },
		]);
	});

	it("refuses what nothing could be held to the next time", () => {
		expect(() =>
			npmArtifacts(
				installed({
					"node_modules/a": { resolved: "https://example.com/a.tgz" },
				}),
			),
		).toThrow(/no integrity/u);
	});
});

describe("npmBin", () => {
	function linked(target: string): string {
		const directory = mkdtempSync(join(tmpdir(), "devhub-npm-"));
		mkdirSync(join(directory, "node_modules", ".bin"), { recursive: true });
		symlinkSync(target, join(directory, "node_modules", ".bin", "server"));
		return directory;
	}

	it("is the file the bin links to, from the package", () => {
		expect(npmBin(linked("../server/cli.js"), "server")).toBe(
			"node_modules/server/cli.js",
		);
	});

	it("refuses one that leads out of the package, the folder above itself too", () => {
		for (const target of ["../../..", "../../../other/cli.js", "/bin/sh"])
			expect(() => npmBin(linked(target), "server")).toThrow(
				/points out of the package/u,
			);
	});
});
