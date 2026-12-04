/**
 * The settings tree (decisions 23 and 24): `editor-settings.toml` under
 * `.vscode/settings.json` (JSONC) under `.devhub/settings.toml`, one tree;
 * writes to `.devhub/settings.toml`, in place.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	mergeSettings,
	parseJsonc,
	settingsSection,
	settingsTree,
	workspaceSettings,
} from "../../model/workspaceSettings.js";
import { LocalRuntime } from "../runtime/local.js";
import { WorkspaceSettings, withSetting } from "./workspaceSettings.js";

let scratch: string;

beforeAll(async () => {
	scratch = await mkdtemp(join(tmpdir(), "devhub-wss-"));
});

afterAll(async () => {
	await rm(scratch, { recursive: true, force: true });
});

const VSCODE = `{
	// The interpreter.
	"python.defaultInterpreterPath": "\${workspaceFolder}/.venv/bin/python",
	/* the checker */
	"python.analysis": { "typeCheckingMode": "basic", "extraPaths": ["a"], },
	"python.analysis.autoImportCompletions": true,
	"ruff.path": ["// not a comment"],
	"[python]": { "editor.formatOnSave": true },
}
`;

describe("the settings tree", () => {
	it("reads JSONC: comments, trailing commas, and a // in a string", () => {
		expect(parseJsonc('{ "a": "x // y", /* c */ "b": [1, 2,], }')).toEqual({
			a: "x // y",
			b: [1, 2],
		});
		expect(() => parseJsonc('{\n"a": 1\n"b": 2}')).toThrow(
			/not JSON with comments \(line 3\)/u,
		);
	});

	it("makes dotted and nested keys one tree, merges with .devhub winning, and says what it leaves out", () => {
		const problems: string[] = [];
		const tree = workspaceSettings(
			{
				vscode: VSCODE,
				devhub: {
					python: { analysis: { typeCheckingMode: "strict" } },
					"ruff.lint.select": ["E"],
				},
			},
			problems,
		);
		expect(tree).toEqual({
			python: {
				defaultInterpreterPath: "${workspaceFolder}/.venv/bin/python",
				analysis: {
					typeCheckingMode: "strict",
					extraPaths: ["a"],
					autoImportCompletions: true,
				},
			},
			ruff: { path: ["// not a comment"], lint: { select: ["E"] } },
		});
		expect(settingsSection(tree, "python.analysis.typeCheckingMode")).toBe(
			"strict",
		);
		expect(settingsSection(tree, "nope.x")).toBeNull();
		expect(problems).toEqual([
			".vscode/settings.json: [python] is a language override, which DevHub does not read",
		]);
		expect(mergeSettings({ a: [1, 2] }, { a: [3] })).toEqual({ a: [3] });
		expect(settingsTree({ "a.b": 1, a: { c: 2 } })).toEqual({
			a: { b: 1, c: 2 },
		});
		const bad: string[] = [];
		expect(
			workspaceSettings({ vscode: "{ nope", devhub: { x: 1 } }, bad),
		).toEqual({ x: 1 });
		expect(bad[0]).toMatch(/^\.vscode\/settings\.json is not read: /u);
	});

	it("layers editor-settings.toml under .vscode under .devhub", () => {
		const problems: string[] = [];
		const tree = workspaceSettings(
			{
				user: {
					"rust-analyzer.check.command": "clippy",
					"rust-analyzer": { checkOnSave: true },
					gopls: { staticcheck: true },
					"python.analysis.typeCheckingMode": "basic",
				},
				vscode:
					'{ "python.analysis.typeCheckingMode": "strict", "gopls.staticcheck": false }',
				devhub: { gopls: { staticcheck: true }, "[go]": {} },
			},
			problems,
		);
		expect(tree).toEqual({
			"rust-analyzer": { check: { command: "clippy" }, checkOnSave: true },
			gopls: { staticcheck: true },
			python: { analysis: { typeCheckingMode: "strict" } },
		});
		expect(problems).toEqual([
			".devhub/settings.toml: [go] is a language override, which DevHub does not read",
		]);
	});

	it("takes only a top-level key as a dotted path, as VS Code does", () => {
		expect(
			settingsTree({
				"deno.suggest.imports.hosts": { "https://deno.land": true },
				deno: { "lint.x": 1 },
			}),
		).toEqual({
			deno: {
				suggest: { imports: { hosts: { "https://deno.land": true } } },
				"lint.x": 1,
			},
		});
	});

	it("sets a key where the document spells it, else as tables", () => {
		expect(withSetting({ "ruff.path": ["a"] }, "ruff.path", ["b"])).toEqual({
			"ruff.path": ["b"],
		});
		expect(
			withSetting({ python: { analysis: { x: 1 } } }, "python.analysis.y", 2),
		).toEqual({ python: { analysis: { x: 1, y: 2 } } });
		expect(withSetting({}, "a.b.c", true)).toEqual({ a: { b: { c: true } } });
		// Below the top level a dotted key is one name, not this setting.
		expect(withSetting({ a: { "b.c": 1 } }, "a.b.c", 2)).toEqual({
			a: { "b.c": 1, b: { c: 2 } },
		});
		expect(
			withSetting({ a: { b: { c: true } }, d: 1 }, "a.b.c", undefined),
		).toEqual({ d: 1 });
	});
});

describe("a Workspace's settings on its machine", () => {
	it("reads both files, writes .devhub/settings.toml in place, and tells the listeners", async () => {
		const folder = join(scratch, "ws");
		await mkdir(join(folder, ".vscode"), { recursive: true });
		await writeFile(join(folder, ".vscode", "settings.json"), VSCODE);
		const log: string[] = [];
		const told: unknown[] = [];
		const store = new WorkspaceSettings({
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			log: (line) => log.push(line),
		});
		store.onDidChange((workspace, settings) =>
			told.push([workspace, settings]),
		);
		expect(await store.get("w1", "python.analysis.typeCheckingMode")).toBe(
			"basic",
		);
		expect(log).toEqual([
			`the settings of w1 (${folder}): .vscode/settings.json: [python] is a language override, which DevHub does not read`,
		]);
		// The first write makes the directory and the file.
		const after = await store.set(
			"w1",
			"python.analysis.typeCheckingMode",
			"strict",
		);
		expect(settingsSection(after, "python.analysis.typeCheckingMode")).toBe(
			"strict",
		);
		expect(told).toHaveLength(1);
		expect(told[0]).toEqual(["w1", after]);
		// A comment of the person's stays; a key they spelled flat stays flat.
		const path = join(folder, ".devhub", "settings.toml");
		await writeFile(
			path,
			`# mine\n"ruff.path" = ["/x/ruff"]\n\n${await readFile(path, "utf8")}`,
		);
		await store.set("w1", "ruff.path", ["/y/ruff"]);
		await store.set("w1", "ruff.lint.select", ["E", "F"]);
		const text = await readFile(path, "utf8");
		expect(text).toMatch(/^# mine\n"ruff\.path" = \[ "\/y\/ruff" \]\n/u);
		expect(await store.get("w1", "ruff")).toEqual({
			path: ["/y/ruff"],
			lint: { select: ["E", "F"] },
		});
		await store.set("w1", "ruff.lint.select", undefined);
		expect(await store.get("w1", "ruff.lint")).toBeNull();
		await expect(store.set("w1", "x", null)).rejects.toThrow(/TOML has none/u);
		// .vscode/settings.json is never written.
		expect(
			await readFile(join(folder, ".vscode", "settings.json"), "utf8"),
		).toBe(VSCODE);
		// An edit by hand is seen at the next read, and told.
		const count = told.length;
		await writeFile(path, '"python.analysis.typeCheckingMode" = "off"\n');
		expect(await store.get("w1", "python.analysis.typeCheckingMode")).toBe(
			"off",
		);
		expect(told).toHaveLength(count + 1);
	});

	it("puts editor-settings.toml under the Workspace's files, and tells its edit", async () => {
		const folder = join(scratch, "user");
		await mkdir(join(folder, ".devhub"), { recursive: true });
		await writeFile(
			join(folder, ".devhub", "settings.toml"),
			'"gopls.usePlaceholders" = false\n',
		);
		let user: string | undefined =
			'"gopls.usePlaceholders" = true\n[gopls]\nstaticcheck = true\n';
		const told: unknown[] = [];
		const log: string[] = [];
		const store = new WorkspaceSettings({
			place: () => Promise.resolve({ folder, machine: new LocalRuntime() }),
			user: () => Promise.resolve(user),
			log: (line) => log.push(line),
		});
		store.onDidChange((workspace, settings) =>
			told.push([workspace, settings]),
		);
		expect(await store.get("w1", "gopls")).toEqual({
			usePlaceholders: false,
			staticcheck: true,
		});
		// Unchanged: nothing told.
		await store.checkUser();
		expect(told).toEqual([]);
		user = "[gopls]\nstaticcheck = false\n";
		await store.checkUser();
		expect(told).toEqual([
			["w1", { gopls: { usePlaceholders: false, staticcheck: false } }],
		]);
		// Not TOML: said, and counts as empty.
		user = "[gopls\n";
		await store.checkUser();
		expect(told).toHaveLength(2);
		expect(told[1]).toEqual(["w1", { gopls: { usePlaceholders: false } }]);
		expect(log.at(-1)).toMatch(
			/the settings of w1 \(.*\): editor-settings\.toml is not read: /u,
		);
		const state = await store.state("w1");
		expect(state.problems[0]).toMatch(/^editor-settings\.toml is not read: /u);
		// Removed: the layer is gone.
		user = undefined;
		await store.checkUser();
		expect(told).toHaveLength(2);
	});
});
