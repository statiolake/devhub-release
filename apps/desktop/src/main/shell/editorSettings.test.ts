/**
 * The settings the Editor pages resolve with (`editorSettings.ts`): their
 * layers, what is set for this run, and what is written to a file.
 */

import { aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it, vi } from "vitest";
import { extensionSettingDeclarations } from "../../model/extensions/extensionSettings.js";
import type { ExtensionManifest } from "../../model/extensions/manifest.js";
import { defaultConfig, type Config } from "../../model/config.js";
import { Refusal } from "../../model/refusal.js";
import { EditorSettings, type EditorSettingsPorts } from "./editorSettings.js";
import { fakeOf } from "../../model/fake.testKit.js";

/** An extension with one setting, which a language may have its own value of. */
const COPILOT = fakeOf<ExtensionManifest>("ExtensionManifest", {
	name: "copilot",
	settings: {
		enabled: {
			schema: { type: "boolean" },
			default: true,
			scopes: ["global", "language"],
			description: "Whether it completes.",
		},
	},
});

function world(config: Config = defaultConfig()) {
	const did: string[] = [];
	const setPerson = vi.fn(async () => undefined);
	const saved: Config[] = [];
	const change: EditorSettingsPorts["settings"]["change"] = async (edit) => {
		saved.push(edit(config));
		did.push("saved");
	};
	const tellHosts = vi.fn(() => {
		did.push("hosts");
	});
	const settings = new EditorSettings({
		settings: fakeOf<EditorSettingsPorts["settings"]>("RunningSettings", {
			config,
			change,
		}),
		extensions: fakeOf<EditorSettingsPorts["extensions"]>("EnabledExtensions", {
			enabled: [{ manifest: COPILOT }],
			settingDeclarations: () => extensionSettingDeclarations([COPILOT]),
		}),
		files: () =>
			fakeOf<ReturnType<EditorSettingsPorts["files"]>>("WorkspaceSettings", {
				setPerson,
			}),
		tellPages: () => did.push("pages"),
		tellHosts,
	});
	return { settings, did, saved, setPerson, tellHosts };
}

const NOTHING = { global: {}, languages: {} };

describe("a Workspace whose own files are not read", () => {
	it("has its pages told why, and told again once they are", () => {
		const { settings, did } = world();
		settings.untrusted(aWorkspaceId("w1"), "why");
		expect(settings.wire().untrusted).toEqual({ w1: "why" });
		settings.untrusted(aWorkspaceId("w1"), undefined);
		expect(settings.wire().untrusted).toEqual({});
		expect(did).toEqual(["pages", "pages"]);
	});
});

describe("a setting for this run", () => {
	it("is a layer over the files', global and per language, and dropped with null", () => {
		const { settings, did, tellHosts } = world();
		settings.setForRun("editor.tab_width", 2, null);
		settings.setForRun("copilot.enabled", false, "go");
		const run = {
			global: { "editor.tab_width": 2 },
			languages: { go: { "copilot.enabled": false } },
		};
		expect(settings.runValues()).toEqual(run);
		expect(settings.wire().run).toEqual(run);
		expect(tellHosts).toHaveBeenLastCalledWith(run);
		expect(did).toEqual(["pages", "hosts", "pages", "hosts"]);

		settings.setForRun("editor.tab_width", null, null);
		settings.setForRun("copilot.enabled", null, "go");
		expect(settings.runValues()).toEqual(NOTHING);
	});

	it("answers the revision of the layers that have it", () => {
		const { settings } = world();
		const first = settings.setForRun("editor.tab_width", 2, null);
		expect(settings.wire().runRevision).toBe(first);
		expect(settings.setForRun("editor.tab_width", 3, null)).toBeGreaterThan(
			first,
		);
	});

	it("is held to the words the setting takes", () => {
		const { settings } = world();
		expect(() =>
			settings.setForRun("editor.number_formats", "octal", null),
		).toThrow(/^editor\.number_formats: .*"octal" はありません$/u);
	});

	it("is refused in words when no setting has the key, or its schema refuses the value", () => {
		const { settings, did } = world();
		expect(() => settings.setForRun("editor.nothing", 1, null)).toThrow(
			Refusal,
		);
		expect(() => settings.setForRun("editor.nothing", 1, null)).toThrow(
			/editor\.nothing という設定はありません/u,
		);
		expect(() => settings.setForRun("editor.tab_width", "x", null)).toThrow(
			/^editor\.tab_width: /u,
		);
		expect(() => settings.setForRun("copilot.enabled", true, "g o")).toThrow(
			/言語 id ではありません/u,
		);
		expect(settings.runValues()).toEqual(NOTHING);
		expect(did).toEqual([]);
	});
});

describe("a setting written to its file", () => {
	it("is saved in DevHub's own, its value for this run dropped", async () => {
		const { settings, did, saved, setPerson } = world();
		settings.setForRun("editor.tab_width", 2, null);
		did.length = 0;
		await settings.persist("editor.tab_width", 8, null);
		expect(saved[0]!.editor.global).toEqual({
			...defaultConfig().editor.global,
			"editor.tab_width": 8,
		});
		expect(setPerson).not.toHaveBeenCalled();
		expect(settings.runValues()).toEqual(NOTHING);
		expect(did).toEqual(["saved", "pages", "hosts"]);
	});

	it("keeps a value set for this run while it was written, and leaves no empty language", async () => {
		const { settings } = world();
		settings.setForRun("editor.tab_width", 2, "go");
		const written = settings.persist("editor.tab_width", 8, "go");
		settings.setForRun("editor.tab_width", 3, "go");
		await written;
		expect(settings.runValues()).toEqual({
			global: {},
			languages: { go: { "editor.tab_width": 3 } },
		});
		await settings.persist("editor.tab_width", 8, "go");
		expect(settings.runValues()).toEqual(NOTHING);
	});

	it("leaves a language its section when its last value goes: what else the file has there stays", async () => {
		const { settings, saved } = world();
		await settings.persist("editor.tab_width", null, "go");
		expect(saved[0]!.editor.languages).toEqual({ go: {} });
	});

	it("is an extension's in the person's file, under the language it is for", async () => {
		const { settings, saved, setPerson } = world();
		await settings.persist("copilot.enabled", false, "go");
		expect(setPerson).toHaveBeenLastCalledWith(
			"language.go.copilot.enabled",
			false,
		);
		await settings.persist("copilot.enabled", null, null);
		expect(setPerson).toHaveBeenLastCalledWith("copilot.enabled", undefined);
		expect(saved).toEqual([]);
	});
});

describe("the files' layer", () => {
	it("is each Workspace's own tree over the person's, while it is open", () => {
		const { settings, did } = world();
		settings.read(null, { copilot: { enabled: true } });
		settings.read(aWorkspaceId("w-1"), { copilot: { enabled: false } });
		// Read again and the same: nobody is told.
		settings.read(aWorkspaceId("w-1"), { copilot: { enabled: false } });
		expect(did).toEqual(["pages", "pages"]);
		const wire = settings.wire();
		expect(wire.file.global["copilot.enabled"]).toBe(true);
		expect(wire.workspaces[aWorkspaceId("w-1")]?.global).toEqual({
			"copilot.enabled": false,
		});

		settings.untrusted(aWorkspaceId("w-1"), "why");

		settings.keepOnly([]);
		expect(settings.wire().untrusted).toEqual({});
		expect(settings.wire().workspaces).toEqual({});
		expect(settings.wire().file.global["copilot.enabled"]).toBe(true);
	});
});
