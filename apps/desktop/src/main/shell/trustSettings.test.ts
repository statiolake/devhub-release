/**
 * Settings ▸ Trust (`trustSettings.ts`): the machines a parent folder can be
 * trusted on, and the folder picked there. What a grant trusts is
 * `trust/folderTrust.test.ts`'s.
 */

import { aWorkspaceId } from "../../model/ids.testKit.js";
import { anUntrustedFolder } from "../../model/trust.testKit.js";
import type { MachineId } from "../../model/machineId.js";
import { describe, expect, it, vi } from "vitest";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import type { FolderTrust } from "../trust/folderTrust.js";
import type { Runtime } from "../runtime/runtime.js";
import type { SitePermissions } from "../browser/browserFile.js";
import type { UntrustedFolder } from "../../model/trust.js";
import type { WorkspaceSettings } from "../extensionHosts/workspaceSettings.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";

const runtime = fakeOf<Runtime>("Runtime", {
	names: {},
	home: async () => "/home/user",
	realpath: async (path: string) => (path === "/link" ? "/work" : path),
	stat: async (path: string) => (path.endsWith(".txt") ? "file" : "directory"),
	readdir: async () => [
		{ name: "b", directory: true },
		{ name: ".hidden", directory: true },
		{ name: "a", directory: true },
		{ name: "notes.txt", directory: false },
	],
	ptyPlan: undefined,
	deepestExisting: undefined,
	linkAt: () => Promise.resolve(undefined),
});
vi.mock("../runtime/registry.js", async (original) => ({
	...(await original<typeof import("../runtime/registry.js")>()),
	runtimeFor: () => runtime,
}));

const { trustSettings } = await import("./trustSettings.js");

const UNIT = {
	kind: "folder",
	machine: THIS_MACHINE,
	path: "/home/user/app",
	reason: "not-a-repository",
} as const;

function world() {
	const model = scratchModel();
	model.addWorkspace(localWorkspace("/home/user/app"));
	const trusted: unknown[][] = [];
	const trust = fakeOf<FolderTrust>("FolderTrust", {
		grants: () => [],
		trustParent: async (...given: unknown[]) => {
			trusted.push(given);
		},
		trustUnit: (...given: unknown[]) => {
			trusted.push(given);
		},
	});
	const untrusted: UntrustedFolder[] = [
		anUntrustedFolder({
			workspace: aWorkspaceId("w1"),
			folder: "/home/user/app",
			own: true,
			files: [".vscode/settings.json"],
			trust: { unit: UNIT, realFolder: "/home/user/app" },
		}),
	];
	const store = fakeOf<
		Pick<WorkspaceSettings, "untrusted" | "onDidChangeUntrusted">
	>("WorkspaceSettings", { untrusted: () => untrusted });
	const kept = [
		{ site: "https://a.example.com", permission: "camera", allowed: false },
	];
	const sites: SitePermissions = {
		permissions: () => kept,
		forgetPermission: (site, permission) => {
			const at = kept.findIndex(
				(one) => one.site === site && one.permission === permission,
			);
			kept.splice(at, 1);
		},
		onPermissionsChanged: () => () => undefined,
	};
	const did: string[] = [];
	const settings = trustSettings(
		trust,
		store,
		() => model,
		sites,
		{
			list: () => [
				{
					machine: THIS_MACHINE,
					folder: "/home/user/app",
					programs: ["hooks/x"],
				},
			],
			onChanged: () => () => undefined,
			ask: (machine, folder) => {
				did.push(`ask ${machine} ${folder}`);
				return Promise.resolve();
			},
		},
		() => did.push("forward"),
	);
	return { trusted, settings, did };
}

describe("what was said of a site for good", () => {
	it("is listed with the rest, and taken back by its id", () => {
		const { settings } = world();
		const [site] = settings.grants();
		expect(site).toMatchObject({
			kind: "site",
			site: "https://a.example.com",
			permission: "camera",
			allowed: false,
		});
		settings.revoke(site!.id);
		expect(settings.grants()).toEqual([]);
	});
});

describe("where a parent folder can be trusted", () => {
	it("is this machine, once however many Workspaces are open on it", () => {
		const { settings } = world();
		expect(settings.machines().map((one) => one.id)).toEqual(["local"]);
	});

	it("is never a machine DevHub has nothing open on", async () => {
		const { settings } = world();
		await expect(
			settings.browse("ssh:example.com" as MachineId, undefined),
		).rejects.toThrow("DevHub が開いているマシンではない");
	});
});

describe("a Workspace whose settings files are not read", () => {
	it("has what was on the screen trusted, and nothing it has become since", () => {
		const { trusted, settings } = world();
		expect(settings.untrusted().map((one) => one.workspace)).toEqual(["w1"]);
		for (const [workspace, unit] of [
			["w1", { ...UNIT, path: "/home/user" }],
			["w2", UNIT],
		] as const)
			expect(() => {
				settings.trustWaiting(aWorkspaceId(workspace), unit);
			}).toThrow("信頼しませんでした");
		expect(trusted).toEqual([]);
		settings.trustWaiting(aWorkspaceId("w1"), { ...UNIT });
		expect(trusted).toEqual([[UNIT]]);
	});
});

describe("a folder whose own programs git does not use", () => {
	it("is asked about in the shell window, which comes in front of Settings", async () => {
		const { settings, did } = world();
		expect(settings.gitFolders()).toHaveLength(1);
		await settings.askGitFolder(THIS_MACHINE, "/home/user/app");
		expect(did).toEqual(["ask local /home/user/app", "forward"]);
	});
});

describe("the folder picked there", () => {
	it("begins at the home folder and lists the folders in it, by name, without hidden ones", async () => {
		expect(await world().settings.browse(THIS_MACHINE, undefined)).toEqual({
			path: "/home/user",
			parent: "/home",
			folders: ["a", "b"],
		});
	});

	it("is the folder a link leads to, and the top has none above it", async () => {
		const { settings } = world();
		expect((await settings.browse(THIS_MACHINE, "/link")).path).toBe("/work");
		expect((await settings.browse(THIS_MACHINE, "/")).parent).toBeNull();
	});

	it("is refused when it is a file", async () => {
		await expect(
			world().settings.browse(THIS_MACHINE, "/home/user/notes.txt"),
		).rejects.toThrow("フォルダではありません");
	});

	it("is trusted on the machine it is on", async () => {
		const { settings, trusted } = world();
		await settings.trustParent(THIS_MACHINE, "/work");
		expect(trusted).toEqual([[runtime, "local", "/work"]]);
	});
});
