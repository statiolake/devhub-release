import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

// The build of the Node-side bundles (`scripts/build-main-bundles.mjs`) and
// the stacks of the processes that run them (`scripts/sourceMappedStacks.mjs`).

const desktop = fileURLToPath(new URL("../..", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "devhub-main-bundles-"));

describe("a bundle's stacks", () => {
	it("name the source file's lines, once the bundle is registered", async () => {
		const source = join(scratch, "thrower.ts");
		writeFileSync(
			source,
			[
				"export function outer(): string {",
				"\treturn inner();",
				"}",
				"function inner(): string {",
				'\treturn new Error("boom").stack ?? "";',
				"}",
				"",
			].join("\n"),
		);
		const bundle = join(scratch, "out", "thrower.js");
		await build({
			entryPoints: [source],
			outfile: bundle,
			bundle: true,
			format: "esm",
			platform: "node",
			sourcemap: "linked",
			sourcesContent: false,
			banner: { js: "// a line the source does not have\n".repeat(5) },
			logLevel: "silent",
		});
		// In a Node of its own: Vitest would load the bundle through its own
		// transform, with locations of its own.
		const mapper = new URL(
			"../../scripts/sourceMappedStacks.mjs",
			import.meta.url,
		).href;
		const url = pathToFileURL(bundle).href;
		const stack = execFileSync(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				`const { mapStacksOf } = await import(${JSON.stringify(mapper)});
mapStacksOf(${JSON.stringify(url)});
const { outer } = await import(${JSON.stringify(url)});
process.stdout.write(outer());`,
			],
			{ encoding: "utf8" },
		);

		expect(stack.split("\n")[0], stack).toBe("Error: boom");
		expect(stack).toContain(`at inner (${source}:5:9)`);
		expect(stack).toContain(`at outer (${source}:2:9)`);
		expect(stack).not.toContain("thrower.js");
	});
});

describe("the main bundle", () => {
	it("keeps every module's own import.meta.url: its file in the emitted tree", async () => {
		const { buildMainBundles } = (await import(
			// @ts-expect-error: a script, with no types.
			"../../scripts/build-main-bundles.mjs"
		)) as { buildMainBundles: (outDir: string) => Promise<void> };
		const outDir = join(scratch, "bundle");
		await buildMainBundles(outDir);
		const main = join(outDir, "main", "main.js");
		const text = readFileSync(main, "utf8");
		const own = [
			...text.matchAll(/new URL\("([^"]+)", import\.meta\.url\)\.href/g),
		].map((match) => match[1] ?? "");
		// appRoot.ts and electron.ts at least.
		expect(own.length).toBeGreaterThanOrEqual(2);
		for (const relative of own) {
			const emitted = fileURLToPath(
				new URL(relative, pathToFileURL(join(dirname(main), "x"))),
			);
			const sourceFile = emitted
				.replace(join(desktop, "out"), join(desktop, "src"))
				.replace(/\.(c?)js$/, (_, kind: string) => `.${kind}ts`);
			expect(existsSync(sourceFile), sourceFile).toBe(true);
		}
		// Nothing reads the bundle's own URL but the banner's `require`.
		const bare = text
			.replaceAll(/new URL\("[^"]+", import\.meta\.url\)\.href/g, "")
			.match(/import\.meta\.url/g);
		expect(bare).toHaveLength(1);
		expect(existsSync(join(outDir, "main.js"))).toBe(true);
		expect(existsSync(join(outDir, "sourceMappedStacks.js"))).toBe(true);
		expect(existsSync(`${main}.map`)).toBe(true);
	}, 120_000);
});
