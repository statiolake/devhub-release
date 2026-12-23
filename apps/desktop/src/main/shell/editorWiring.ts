/**
 * Where the window's Editors are put together (`docs/editor.md`,
 * `EditorHost`), and handed over whole: over the Workspaces and where each
 * runs, the settings and the keys, what the enabled extensions add to them,
 * and the panes, the pages and the links they open.
 */

import type { CheckoutChanges } from "./checkoutChanges.js";
import { openSettingsWindow } from "./settingsWindow.js";
import type { AppCoordinator } from "../../model/coordinator.js";
import { isDevhubLink } from "../../model/devhubLink.js";
import { workspaceId as parseWorkspaceId } from "../../model/ids.js";
import { editorKeybindingsWire } from "../../model/keybindings.js";
import { PANE_COMMAND } from "../../model/paneCommands.js";
import { Refusal } from "../../model/refusal.js";
import { EditorHost } from "../editorHost/editorHost.js";
import { electron } from "../electron.js";
import { askForPage, type Questions } from "../questions/questions.js";
import { runtimeFor, toolchainFor } from "../runtime/registry.js";
import type { EditorSettings } from "./editorSettings.js";
import type { EnabledExtensions } from "./enabledExtensions.js";
import type { ExtensionCommands } from "./extensionCommands.js";
import type { Notices } from "./notices.js";
import type { PagePublication } from "./pagePublication.js";
import type { PagesShown } from "./pagesShown.js";
import { type Panes, PERSON_OWN } from "./panes.js";
import type { RunningKeymap } from "./runningKeymap.js";
import type { SettingsReader } from "./runningSettings.js";
import { shellWindow } from "./shellWindow.js";
import { themePublicationIfInstalled } from "./themePublication.js";
import type { WindowLook } from "./windowLook.js";

/** What the Editors are made of. */
export interface EditorParts {
	/** Where DevHub's state is: `state.json`'s folder. */
	readonly stateFolder: string;
	readonly settings: SettingsReader;
	/** The settings an Editor resolves with, and what sets one. */
	readonly editorSettings: EditorSettings;
	/** DevHub's own keys, as the settings bind them. */
	readonly keymap: RunningKeymap;
	readonly coordinator: AppCoordinator;
	readonly extensions: EnabledExtensions;
	readonly extensionCommands: ExtensionCommands;
	readonly panes: Panes;
	readonly pages: PagePublication;
	readonly pagesShown: PagesShown;
	readonly windowLook: WindowLook;
	/** The one register of what the person is asked. */
	readonly questions: Questions;
	readonly notices: Notices;
	readonly askFolderTrust: (
		workspaceId: string,
		folder: string | null,
	) => Promise<void>;
	/** What is changed in each Workspace's checkout. */
	readonly git: CheckoutChanges;
	/** What a Workspace's Editor holds unsaved changed (`EditorHost.unsaved`). */
	readonly unsavedChanged: () => void;
}

export function wireEditors(parts: EditorParts): EditorHost {
	const {
		stateFolder,
		settings,
		editorSettings,
		keymap,
		coordinator,
		extensions,
		extensionCommands,
		panes,
		pages,
		pagesShown,
		windowLook,
		questions,
		notices,
		askFolderTrust,
		git,
		unsavedChanged,
	} = parts;
	const editors = new EditorHost({
		userData: stateFolder,
		workspace: (workspaceId) =>
			coordinator.model.workspace(parseWorkspaceId(workspaceId)),
		runtime: (workspaceId) => {
			const workspace = coordinator.model.workspace(
				parseWorkspaceId(workspaceId),
			);
			return workspace === undefined
				? undefined
				: runtimeFor(workspace.location);
		},
		toolchain: (workspaceId) => {
			const workspace = coordinator.model.workspace(
				parseWorkspaceId(workspaceId),
			);
			return workspace === undefined ? undefined : toolchainFor(workspace);
		},
		instance: (id) => shellWindow().regions.get(id, "editor"),
		editorPages: () => shellWindow().regions.list("editor"),
		keybindings: () =>
			editorKeybindingsWire(settings.config.keybindings, keymap.main),
		runBoundCommand: (workspaceId, command, args) =>
			extensionCommands.runCommandFromEditor(workspaceId, command, args),
		askFolderTrust,
		git,
		unsavedChanged,
		addLanguageServer: (language) => {
			openSettingsWindow("Editor", language);
		},
		// The Editor's window commands (`editor/session/windows.ts`): the
		// person's, in its own Workspace.
		runPane: async (workspaceId, words, byKey) => {
			await panes.lockMarked(
				byKey,
				panes
					.service()
					.runWords(
						PANE_COMMAND,
						[...words, "--workspace", workspaceId],
						PERSON_OWN,
					),
			);
		},
		theme: () => themePublicationIfInstalled()?.current(),
		font: () => windowLook.editorFont(),
		extensionCommands: () => extensions.editorCommands(),
		settings: () => editorSettings.wire(),
		setRunSetting: (key, value, language) =>
			editorSettings.setForRun(key, value, language),
		persistSetting: (key, value, language) =>
			editorSettings.persist(key, value, language),
		ask: (request) => askForPage(questions, request),
		pageWanted: () => {
			pages.followPages();
		},
		windowsChanged: (workspaceId) => {
			panes.editorWindowsChanged(workspaceId);
		},
		report: (notice) => notices.report(notice),
		resolve: (key) => {
			notices.resolve(key);
		},
		openLink: async (url, workspaceId) => {
			// A `devhub:` link is a place inside DevHub, never the
			// system's to open (`model/devhubLink.ts`).
			if (isDevhubLink(url))
				throw new Refusal(`${url} は DevHub の外で開くリンクではありません`);
			await pagesShown.openLink(url, { workspaceId, page: workspaceId });
		},
		openFileInBrowser: (workspaceId, path, where) =>
			pagesShown.openFileInBrowser(path, where, { workspaceId }),
		trash: (path) => electron.shell.trashItem(path),
		revealInFinder: (path) => {
			electron.shell.showItemInFolder(path);
		},
		fileTreeEntries: () => extensions.fileTreeCommands(),
		runFileTreeEntry: (workspaceId, repository, id, context) =>
			extensionCommands.runFileTreeCommand(
				workspaceId,
				repository,
				id,
				context,
			),
	});
	for (const said of editors.refused) notices.fileSaid(said);
	return editors;
}
