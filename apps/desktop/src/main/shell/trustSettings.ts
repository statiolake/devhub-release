/**
 * What Settings ▸ Trust shows and does: the grants remembered
 * (`trust/folderTrust.ts`) and what was said of sites for good
 * (`browser/browserFile.ts`), revoked there, and a folder of an open machine
 * under which everything is trusted from now on. The question an Agent's
 * start asks is `trustSheet.ts`'s.
 */

import { byName } from "../../model/nameOrder.js";
import { namesOfMachine } from "../../model/machineId.js";
import { machineCalled } from "../../model/machineName.js";
import type { MachineId } from "../../model/machineId.js";
import { machineLabel } from "../../model/machineName.js";
import { hostname } from "node:os";
import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Refusal } from "../../model/refusal.js";
import type { SiteDecisionWire } from "../../ipc/trust.js";
import { openMachines } from "./openMachines.js";
import type { Runtime } from "../runtime/runtime.js";
import type { AppModel } from "../../model/appModel.js";
import type { SitePermissions } from "../browser/browserFile.js";
import { mustBeFolder, type FolderTrust } from "../trust/folderTrust.js";
import type { WorkspaceSettings } from "../extensionHosts/workspaceSettings.js";
import type { GitTrusts } from "./gitTrust.js";
import type { SettingsTrustHost } from "./settingsWindow.js";

/** Settings ▸ Trust: what is remembered, and revoking it. */
export function trustSettings(
	trust: FolderTrust,
	settings: Pick<WorkspaceSettings, "untrusted" | "onDidChangeUntrusted">,
	model: () => AppModel,
	sites: SitePermissions,
	git: Pick<GitTrusts, "list" | "onChanged" | "ask">,
	/** The window the question is asked in, in front of Settings. */
	comeForward: () => void,
): SettingsTrustHost {
	const decisions = (): readonly SiteDecisionWire[] =>
		sites.permissions().map((one) => ({
			kind: "site",
			id: `site\0${one.site}\0${one.permission}`,
			...one,
		}));
	return {
		grants: () => [...trust.grants(), ...decisions()],
		revoke: (id) => {
			const site = decisions().find((one) => one.id === id);
			if (site === undefined) trust.revoke(id);
			else sites.forgetPermission(site.site, site.permission);
		},
		onChanged: (listener) => {
			const stops = [
				trust.onChanged(listener),
				sites.onPermissionsChanged(listener),
			];
			return () => {
				for (const stop of stops) stop();
			};
		},
		machines: () =>
			openMachines(model()).map(([id]) => ({
				id,
				label: machineLabel(id, hostname()),
			})),
		browse: async (machine, path) => {
			const runtime = trustMachine(model(), machine);
			const real = await runtime.realpath(path ?? (await runtime.home()));
			await mustBeFolder(runtime, real);
			const folders = (await runtime.readdir(real))
				.filter((entry) => entry.directory && !entry.name.startsWith("."))
				.map((entry) => entry.name)
				.sort(byName);
			const parent = posix.dirname(real);
			return { path: real, parent: parent === real ? null : parent, folders };
		},
		trustParent: (machine, path) =>
			trust.trustParent(trustMachine(model(), machine), machine, path),
		untrusted: () => settings.untrusted(),
		onUntrustedChanged: (listener) => settings.onDidChangeUntrusted(listener),
		trustWaiting: (workspace, unit) => {
			// What is trusted is what was on the screen, nothing else.
			const found = settings
				.untrusted()
				.filter((one) => one.workspace === workspace)
				.flatMap(({ trust: waits }) => ("unit" in waits ? [waits.unit] : []))
				.find((one) => isDeepStrictEqual(one, unit));
			if (found === undefined)
				throw new Refusal(
					"信頼しませんでした。表示したあとで、フォルダかそのリポジトリが変わっています。いまの表示を確かめて、もう一度押してください",
				);
			trust.trustUnit(found);
		},
		gitFolders: () => git.list(),
		onGitFoldersChanged: (listener) => git.onChanged(listener),
		askGitFolder: async (machine, folder) => {
			const asked = git.ask(machine, folder);
			comeForward();
			await asked;
		},
	};
}

function trustMachine(model: AppModel, machine: MachineId): Runtime {
	const found = openMachines(model).find(([id]) => id === machine);
	if (found === undefined)
		throw new Refusal(
			`${machineCalled(namesOfMachine(machine), "は")} DevHub が開いているマシンではないので、ここからそこのものを信頼できません`,
		);
	return found[1];
}
