/**
 * A folder picked in Settings ▸ Trust, on this machine and its real files:
 * what is listed there, and what trusting everything under it takes and
 * refuses. The rules of the grants are `folderTrust.test.ts`'s.
 */

import { THIS_MACHINE } from "../../model/machineId.js";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeOf } from "../../model/fake.testKit.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import type { SitePermissions } from "../browser/browserFile.js";
import type { WorkspaceSettings } from "../extensionHosts/workspaceSettings.js";
import { LocalRuntime } from "../runtime/local.js";
import { trustSettings } from "../shell/trustSettings.js";
import { FolderTrust } from "./folderTrust.js";
import type { McpProbe } from "./mcpIdentity.js";

let base: string;
beforeEach(() => {
	base = realpathSync(mkdtempSync(join(tmpdir(), "devhub-trusted-")));
	mkdirSync(join(base, "work", "app"), { recursive: true });
	writeFileSync(join(base, "work", "notes.txt"), "");
	symlinkSync(join(base, "work"), join(base, "link"));
	symlinkSync(join(base, "work", "notes.txt"), join(base, "file-link"));
});
afterEach(() => {
	rmSync(base, { recursive: true, force: true });
});

const file = () => join(base, "folder-trust.json");
const load = () =>
	FolderTrust.load(file(), {
		ownFolders: () => Promise.resolve([]),
		ask: () => Promise.reject(new Error("nobody is to be asked")),
		identify: () =>
			Promise.resolve({ kind: "none", reason: "not-a-repository" }),
		workTree: () => Promise.reject(new Error("no work tree is to be read")),
		probe: () => fakeOf<McpProbe>("McpProbe", {}),
	}).trust;

/** Settings ▸ Trust over `trust`, of this machine alone. */
const settingsOf = (trust: FolderTrust) => {
	const model = scratchModel();
	return trustSettings(
		trust,
		fakeOf<Pick<WorkspaceSettings, "untrusted" | "onDidChangeUntrusted">>(
			"WorkspaceSettings",
			{},
		),
		() => model,
		fakeOf<SitePermissions>("SitePermissions", { permissions: () => [] }),
		{
			list: () => [],
			onChanged: () => () => undefined,
			ask: () => Promise.resolve(),
		},
		() => undefined,
	);
};

const parents = (trust: FolderTrust) =>
	trust
		.grants()
		.flatMap((grant) =>
			grant.kind === "unit" && grant.unit.kind === "parent"
				? [grant.unit.path]
				: [],
		);

describe("a folder picked in Settings ▸ Trust", () => {
	it("is listed, by the place a link leads to", async () => {
		const settings = settingsOf(load());
		expect(await settings.browse(THIS_MACHINE, join(base, "link"))).toEqual({
			path: join(base, "work"),
			parent: base,
			folders: ["app"],
		});
	});

	it("is trusted with all that is under it, and still after a restart", async () => {
		const trust = load();
		await settingsOf(trust).trustParent(THIS_MACHINE, join(base, "work"));
		expect(parents(trust)).toEqual([join(base, "work")]);
		expect(parents(load())).toEqual([join(base, "work")]);
		const { trusted } = await load().trustOf(
			new LocalRuntime(),
			THIS_MACHINE,
			join(base, "work", "app"),
		);
		expect(trusted).toBe(true);
	});

	it("is trusted by its real path, a link to it given", async () => {
		const trust = load();
		await settingsOf(trust).trustParent(THIS_MACHINE, join(base, "link"));
		expect(parents(trust)).toEqual([join(base, "work")]);
	});

	it.each([
		["a file", "work/notes.txt", /はフォルダではありません/],
		["a link to a file", "file-link", /はフォルダではありません/],
		["what is not there", "work/gone", /./],
	])(
		"is refused when it is %s, and nothing is remembered",
		async (_, path, why) => {
			const trust = load();
			const settings = settingsOf(trust);
			const at = join(base, path);
			await expect(settings.browse(THIS_MACHINE, at)).rejects.toThrow(why);
			await expect(settings.trustParent(THIS_MACHINE, at)).rejects.toThrow(why);
			expect(trust.grants()).toEqual([]);
		},
	);

	it("is never the whole machine, nor by a file that says so", async () => {
		const trust = load();
		await expect(
			settingsOf(trust).trustParent(THIS_MACHINE, "/"),
		).rejects.toThrow(/\/ より下のフォルダ/);
		await trust.trustParent(new LocalRuntime(), THIS_MACHINE, base);
		writeFileSync(
			file(),
			readFileSync(file(), "utf8").replace(
				JSON.stringify(base),
				JSON.stringify("/"),
			),
		);
		expect(load().grants()).toEqual([]);
	});
});
