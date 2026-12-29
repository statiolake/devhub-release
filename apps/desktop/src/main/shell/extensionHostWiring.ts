/**
 * Where the extensions' hosts are put together (`ExtensionHosts`,
 * `docs/extensions.md`), and handed over whole: over what runs a `ui`
 * part, what fetches a language server, and the settings and the trust they
 * run by, whose every change they are told.
 */

import { extensionOf } from "../../ipc/extensionBroker.js";
import { join } from "node:path";
import { reasonOf } from "../../model/failure.js";
import { type Reason, Refusal, reasonIn } from "../../model/refusal.js";
import type { FolderTrust } from "../trust/folderTrust.js";
import { electron } from "../electron.js";
import { changed } from "../pageStates.js";
import { EXTENSION_CALLS } from "../../ipc/extensions.js";
import {
	electronChannel,
	electronUiHost,
	appHostScript,
	hostProgramOn,
} from "../extensionHosts/electron.js";
import { ExtensionHosts } from "../extensionHosts/hosts.js";
import { languageServersWire } from "../extensionHosts/servers.js";
import { trustChain } from "../extensionHosts/trustChain.js";
import type { WorkspaceSettings } from "../extensionHosts/workspaceSettings.js";
import type { ExtensionServices } from "../extensions/services.js";
import {
	electronRunnerPage,
	UiRunner,
	uiPartStart,
} from "../extensions/uiRunner.js";
import { npmFromNodeTarball, type NpmProgram } from "../languageServers/npm.js";
import { LanguageServerPackages } from "../languageServers/packages.js";
import { glibcBuild } from "../runtime/nodeBuild.js";
import { localRuntime } from "../runtime/registry.js";
import type { EditorSettings } from "./editorSettings.js";
import type { EnabledExtensions } from "./enabledExtensions.js";
import type { ExtensionWorkspaces } from "./extensionWorkspaces.js";
import { hostToolDelivery } from "./hostToolDelivery.js";
import { runs } from "./lifecycle.js";
import { type Notices } from "./notices.js";
import type { RunningSettings } from "./runningSettings.js";
import { STATE_FOLDERS } from "../storage/recordFiles.js";

/** What the settings tree and the extensions' hosts are both made of. */
export interface ExtensionGround {
	readonly settings: RunningSettings;
	/** What is set for this run, and what sets it: told each settings tree as it is read. */
	readonly editorSettings: EditorSettings;
	readonly extensions: EnabledExtensions;
	readonly extensionWorkspaces: ExtensionWorkspaces;
	readonly folderTrust: FolderTrust;
	readonly notices: Notices;
}

/** What the extensions' hosts are made of. */
export interface ExtensionHostParts extends ExtensionGround {
	/** Where DevHub's state is: `state.json`'s folder. */
	readonly stateFolder: string;
	readonly workspaceSettings: WorkspaceSettings;
	/** What answers an extension that asks something of DevHub. */
	readonly extensionServices: ExtensionServices;
}

/**
 * npm, for a language server package (`languageServers/npm.ts`): the one in
 * the Node DevHub delivers to hosts, run on this machine's DevHub Node.
 */
async function npmProgramHere(root: string): Promise<NpmProgram> {
	const node = await localRuntime().nodeProgram();
	if (node.kind === "unavailable") {
		const { message, shown } = reasonIn(
			node.reason,
			(why) => `npm を動かす DevHub の Node がありません: ${why}`,
		);
		throw new Refusal(message, shown);
	}
	const delivery = hostToolDelivery("node");
	const failures: Reason[] = [];
	for (const architecture of ["x64", "arm64"]) {
		try {
			const tarball = await delivery.tarball(glibcBuild(architecture));
			const cli = await npmFromNodeTarball(
				root,
				`${delivery.version}-${tarball.verifiedSha256.slice(0, 12)}`,
				tarball.bytes,
			);
			return { node, cli };
		} catch (failure: unknown) {
			failures.push(reasonOf(failure));
		}
	}
	throw new Refusal(
		`パッケージを入れる npm がありません: ${failures.map((one) => one.message).join("; ")}`,
		`パッケージを入れる npm を用意できませんでした。${[...new Set(failures.map((one) => one.shown))].join("")}`,
	);
}

export function wireExtensionHosts(parts: ExtensionHostParts): ExtensionHosts {
	const {
		stateFolder,
		settings,
		workspaceSettings,
		editorSettings,
		folderTrust,
		extensions,
		extensionWorkspaces,
		extensionServices,
		notices,
	} = parts;
	const uiRunner = new UiRunner({
		open: () => electronRunnerPage(),
		now: () => Date.now(),
		log: (line) => console.warn(`[ui part runner] ${line}`),
	});
	// Its page goes once the hosts have, whose parts it runs.
	runs({
		stopped: [
			{ name: "end the ui parts' runner", run: () => uiRunner.dispose() },
		],
	});
	const root = join(stateFolder, STATE_FOLDERS.languageServers);
	const languageServerPackages = new LanguageServerPackages({
		root,
		fetcher: (url, init) =>
			electron.net.fetch(
				url,
				init === undefined ? undefined : { headers: { ...init.headers } },
			),
		npm: () => npmProgramHere(root),
		now: () => new Date(),
		log: (line) => console.warn(`[language servers] ${line}`),
	});
	// mason-registry's latest release is asked for at start only when the
	// settings name a package; otherwise at the first need.
	if (
		Object.values(settings.config.editor.language_servers).some(
			(server) => server.package !== undefined,
		)
	)
		languageServerPackages.feed.startNow();
	const hosts = new ExtensionHosts({
		channel: electronChannel,
		launchUiHost: electronUiHost,
		extensions: {
			config: () => extensions.running.config(),
			deliver: (repository, place) =>
				extensions.running.deliver(repository, place),
			runUi: async (repository, port) => {
				const extension = extensionOf(extensions.running.config(), repository);
				if (extension === undefined) {
					throw new Refusal(`${repository} は動かせる拡張ではありません`);
				}
				await uiRunner.run(await uiPartStart(extension), port);
			},
			service: (params, place) => extensionServices.call(params, place),
			files: (workspace, role, files, to) =>
				extensionServices.files(workspace, role, files, to),
			uiHostGone: (reason) => uiRunner.endAll(reason),
		},
		places: (workspaceId) => extensionWorkspaces.places(workspaceId),
		agents: (workspaceId) => extensionWorkspaces.agentsReading(workspaceId),
		hostProgram: hostProgramOn(localRuntime().id),
		hostDigest: () => appHostScript().then((script) => script.sha256),
		uiNode: () => localRuntime().nodeProgram(),
		packages: languageServerPackages,
		workspaceSettings: (workspaceId) => workspaceSettings.state(workspaceId),
		personSettings: () => workspaceSettings.personState(),
		runSettings: () => editorSettings.runValues(),
		setRunSetting: (key, value, language) => {
			editorSettings.setForRun(key, value, language);
		},
		partsChanged: () => changed(EXTENSION_CALLS.onExtensions),
		programsCovered: (workspaceId, targets, where, delivered) =>
			workspaceSettings.programsCovered(workspaceId, targets, where, delivered),
		whyUntrusted: (workspaceId, asked) =>
			workspaceSettings.whyUntrusted(workspaceId, asked),
		waitsForTrust: (workspaceId, waiting) =>
			workspaceSettings.waitsForTrust(workspaceId, waiting),
		serverProblems: (workspaceId, source, problems) =>
			workspaceSettings.serverProblems(workspaceId, source, problems),
		devhubVersion: electron.app.getVersion(),
		languageServers: (_workspace, roles, place, installed) =>
			languageServersWire(
				settings.config.editor,
				roles,
				place,
				languageServerPackages,
				installed,
			),
		// Said beside every server while it stands: the servers are those
		// of what DevHub runs on instead.
		settingsRefusal: () => settings.refusal,
		now: () => Date.now(),
		log: (line) => console.warn(`[extension hosts] ${line}`),
		failed: (_workspace, message) =>
			notices.sayFailure("拡張機能の処理")(new Error(message)),
		// A standing notice per Workspace, not an error folded into another's.
		settingsUnread: (workspace, unread) => {
			notices.stands(`settings-unread:${workspace ?? ""}`, unread?.line, {
				kind: "settings-unread",
				summary: `${workspace === undefined ? "" : "ワークスペースの"}設定を読み取れなかったため、言語サーバーは${unread?.standsOnLast === true ? "前の設定のまま" : "設定なしで"}動いています。`,
				detail: "設定ファイルを直すと、読み直します。",
			});
		},
	});
	workspaceSettings.onDidChange((workspaceId, tree, restart) =>
		hosts.workspaceSettingsChanged(workspaceId, tree, restart),
	);
	workspaceSettings.onDidChangePerson((tree) =>
		hosts.personSettingsChanged(tree),
	);
	// What a Workspace's own files may set, and which programs its
	// servers may run, follow trust (`trustChain`).
	folderTrust.onChanged(
		trustChain({
			hosts,
			settings: workspaceSettings,
			failed: (line) => console.error(`[folder trust] ${line}`),
		}),
	);
	return hosts;
}
