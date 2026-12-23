/**
 * The ripgrep inside DevHub (`out/rg`, `build:binaries`) and what the local
 * runtime says of it (`Runtime.rgProgram`).
 */

import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { devhubProduct } from "../product.js";
import { bundledRg, bundledRgMissing, bundledRgPath } from "./bundledRg.js";
import { LocalRuntime } from "./local.js";

describe("the bundled rg", () => {
	// `pnpm test` runs `build:binaries` first.
	it("is in out/rg and is the pinned version", () => {
		const rg = bundledRg();
		expect(rg).toBe(bundledRgPath());
		const said = spawnSync(rg ?? "", ["--version"], { encoding: "utf8" });
		expect(said.status).toBe(0);
		expect(said.stdout).toContain(
			`ripgrep ${devhubProduct().rgVersion ?? "?"}`,
		);
	});

	it("is what the local runtime gives the Editor's search", async () => {
		expect(await new LocalRuntime().rgProgram()).toEqual({
			kind: "resolved",
			path: bundledRgPath(),
		});
	});

	it("is found only where the build put it, executable", async () => {
		const root = await mkdtemp(join(tmpdir(), "devhub-rg-root-"));
		try {
			expect(bundledRg(root)).toBeUndefined();
			await mkdir(join(root, "out", "rg"), { recursive: true });
			await writeFile(bundledRgPath(root), "#!/bin/sh\n", { mode: 0o644 });
			expect(bundledRg(root)).toBeUndefined();
			await chmod(bundledRgPath(root), 0o755);
			expect(bundledRg(root)).toBe(bundledRgPath(root));
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("says what to run when a build has none", async () => {
		const empty = await mkdtemp(join(tmpdir(), "devhub-no-rg-"));
		try {
			expect(bundledRg(empty)).toBeUndefined();
			expect(bundledRgMissing(empty).message).toContain("build:binaries");
		} finally {
			await rm(empty, { recursive: true, force: true });
		}
	});
});
