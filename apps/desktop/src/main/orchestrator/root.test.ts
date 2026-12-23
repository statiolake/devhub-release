import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureOrchestratorRoot } from "./root.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const home = () => makeTempDir("devhub-orchestrator-root-");

describe("the orchestrator's folder", () => {
	it("is made by the window's Start when it is missing", () => {
		const me = home();
		const path = ensureOrchestratorRoot("~/orchestrator", {
			create: true,
			home: me,
		});
		expect(path).toBe(join(me, "orchestrator"));
		expect(statSync(path).isDirectory()).toBe(true);
		// Its parents too.
		const deep = ensureOrchestratorRoot("~/workspace/work/ai", {
			create: true,
			home: me,
		});
		expect(statSync(deep).isDirectory()).toBe(true);
	});

	it("is never made for a command line, and a file is not a folder", () => {
		const me = home();
		expect(() =>
			ensureOrchestratorRoot("~/missing", { create: false, home: me }),
		).toThrow(/is not a folder on this machine/u);
		writeFileSync(join(me, "file"), "x");
		expect(() =>
			ensureOrchestratorRoot("~/file", { create: true, home: me }),
		).toThrow(/is not a folder/u);
	});
});
