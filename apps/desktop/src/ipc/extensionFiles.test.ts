import { describe, expect, it } from "vitest";
import { factsOf, fileKindsWire, whenHolds } from "./extensionFiles.js";
import { validateManifest } from "./extensionManifest.js";

const WHEN = { workspaceHas: "openapi" };

describe("when, from a Workspace's file kinds", () => {
	it("always holds with no when", () => {
		expect(whenHolds("o/r", undefined, undefined)).toBe(true);
	});

	it("does not hold before the host has reported: nothing is shown rather than a tab that comes and goes", () => {
		expect(whenHolds("o/r", WHEN, undefined)).toBe(false);
	});

	it("holds while the kind has a file, for that extension's kind only", () => {
		const facts = (count: number) =>
			factsOf({
				kinds: [
					{ repository: "o/r", kind: "openapi", count, paths: [] },
					{ repository: "o/other", kind: "openapi", count: 3, paths: [] },
				],
			});
		expect(whenHolds("o/r", WHEN, facts(1))).toBe(true);
		expect(whenHolds("o/r", WHEN, facts(0))).toBe(false);
		expect(whenHolds("o/x", WHEN, facts(1))).toBe(false);
	});

	it("tells a host each enabled extension's kinds", () => {
		const result = validateManifest({
			name: "swagger",
			title: "Swagger",
			version: "1.0.0",
			apiVersion: 2,
			activation: ["page"],
			files: {
				openapi: { glob: ["**/*.yaml"], keys: ["openapi"] },
				any: { glob: ["**/*.json"] },
			},
			page: { title: "Swagger", when: WHEN },
			parts: { ui: { main: "dist/ui.js", capabilities: ["page"] } },
		});
		if (!result.ok) throw new Error("refused");
		expect(
			fileKindsWire([{ repository: "o/swagger", manifest: result.manifest }]),
		).toEqual([
			{
				repository: "o/swagger",
				kind: "openapi",
				glob: ["**/*.yaml"],
				keys: ["openapi"],
			},
			{ repository: "o/swagger", kind: "any", glob: ["**/*.json"] },
		]);
	});
});
