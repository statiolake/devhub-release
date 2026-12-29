/**
 * Main's half of an Editor (`docs/editor.md` "The page"), one region of the
 * window's document per Workspace, each an instance (`regionInstances.ts`):
 * where it starts (the Workspace's folder and its kept session,
 * `session.ts`), its theme (`model/themes/monacoTheme.ts`, told again on
 * every change), and the system clipboard. Each request names its Editor and
 * is answered for it, by its Workspace.
 *
 * Its files (`files.ts`): read, written and followed on the Workspace's
 * `Runtime`, one `EditorFiles` per page, closed with it; and its container
 * files (a `FileRef` with `on: "toolchain"`) on a second one, through
 * the Workspace's container toolchain (`containerFiles`). The page tells
 * which buffers are modified, for a Workspace close's question
 * (`unsaved`).
 *
 * Hot exit (`hotExit.ts`): the page's modified buffers, kept per Workspace
 * beside its session and given back with it, so they survive a restart and
 * a reload of the page (`:restart`). A quit asks nothing about them; it
 * first has every page send what it has not yet (`flushPages`). A
 * Workspace closed (its close asked about them) drops them
 * (`workspaceClosed`).
 */

import { commandTitle } from "../../model/commands.js";
import type { WindowId } from "../../model/editorIds.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { EditorKeybindings } from "../../model/keybindings.js";
import type { MonospaceFont } from "../../model/fontFamily.js";
import { failureStack } from "../../model/failure.js";
import { containerRefName } from "../runtime/container.js";
import type { Workspace } from "../../model/workspace.js";
import { outsideTree } from "./treeActs.js";
import type { ShellOutcome, ShellRequest } from "../../model/shellRequest.js";
import type { SettingGiven } from "../../model/settingLayers.js";
import { Listeners } from "../../model/listeners.js";
import { EDITOR_GIT_CALLS } from "../../ipc/editorGit.js";
import type { FileSaid } from "../storage/fileSaid.js";
import { fileManager } from "../../model/machineName.js";
import type { QuickPickRequestWire } from "../../ipc/quickPick.js";
import type { FileRef } from "../../model/workspaceFile.js";
import {
	EDITOR_FILE_CALLS,
	type EditorTreeDoneWire,
} from "../../ipc/editorFiles.js";
import { posix } from "node:path";
import {
	DROPPED_FILES,
	droppedElsewhere,
	workspaceElsewhere,
} from "../../model/droppedPaths.js";
import { prepareDevhubFolder } from "../shell/devhubFolder.js";
import type { EditorCommandWire } from "../../ipc/extensionBroker.js";
import { isWithin } from "../../model/pathWithin.js";
import {
	EDITOR_CALLS,
	type EditorNoticeWire,
	type EditorOpenWire,
	EDITORS_CALLS,
	type EditorSettingsWire,
	type EditorShowExtensionWire,
	type EditorStartWire,
	type EditorThemeWire,
	type NewEditorWindow,
} from "../../ipc/editor.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import type { BrowserOpener } from "../../model/fileOpeners.js";
import {
	type PublishedTheme,
	themeOfPublished,
} from "../../model/publishedTheme.js";
import { editorTheme } from "../../model/themes/monacoTheme.js";
import type { Runtime, ToolchainRuntime } from "../runtime/runtime.js";
import {
	EditorFiles,
	type FileChange,
	type FilesAct,
	type FilesRuntime,
} from "./files.js";
import { EditorOpens } from "./opens.js";
import { endWait, type PaneWait } from "../pane/paneWaits.js";
import { EditorPanes } from "./panes.js";
import {
	bufferTitle,
	keptWindows,
	type EditorWindow,
} from "../../model/editorSession.js";
import { EditorSearch } from "./search.js";
import { EditorHotExit } from "./hotExit.js";
import type { WorkspaceLocation } from "../../model/location.js";
import { machineIdOf, type MachineFolder } from "../../model/machineId.js";
import { EditorSessions, sessionKey } from "./session.js";
import { ShellJobs } from "./shell.js";
import { resolvePathCandidates } from "../agent/conversation/pathLinks.js";
import {
	embedSignature,
	readEmbedFile,
} from "../agent/conversation/embedFiles.js";
import { isQuitting } from "../shell/lifecycle.js";
import { privacyRefusals } from "../shell/privacyRefusals.js";
import { unfollowedFolders } from "../shell/unfollowedFolders.js";
import { onRuntimeConnected } from "../runtime/connectivity.js";
import type { BoardNotice } from "../shell/noticeBoard.js";
import type { RegionInstance } from "../shell/regionInstances.js";
import { Refusal } from "../../model/refusal.js";
import { failureReason } from "../failureReason.js";
import { WorkspaceNotOpen } from "../../model/notOpen.js";
import { changed } from "../pageStates.js";
import { sshHostOf, isThisMachine } from "../../model/machineId.js";
import type { CheckoutChanges } from "../shell/checkoutChanges.js";
import type { EnabledExtensions } from "../shell/enabledExtensions.js";
import type { Notices } from "../shell/notices.js";
import type { Panes } from "../shell/panes.js";
import type { EditorSettings } from "../shell/editorSettings.js";
import type { ExtensionCommands } from "../shell/extensionCommands.js";
import type { AppModel } from "../../model/appModel.js";

export interface EditorHostPorts {
	readonly userData: string;
	readonly workspace: AppModel["workspace"];
	/** The Workspace's machine, where `:machine` commands run. */
	runtime(workspaceId: WorkspaceId): Runtime | undefined;
	/**
	 * The Workspace's toolchain, where `:!` and its kin run: its container,
	 * else its machine (`toolchainFor`); refused when the container is not
	 * there.
	 */
	toolchain(workspaceId: WorkspaceId): Promise<ToolchainRuntime> | undefined;
	/** What a Workspace's Editor holds unsaved changed (`unsaved`). */
	unsavedChanged(): void;
	/** The Editor a request named (`regionInstances.ts`); an ended one is refused. */
	instance(id: unknown): RegionInstance;
	/** Every Editor there is in the window. */
	editorPages(): readonly RegionInstance[];
	theme(): PublishedTheme | undefined;
	/** DevHub's monospace font (`[appearance] terminal_font_*`). */
	font(): MonospaceFont;
	/** The key-binding table's part the Editor resolves, as the settings have it now. */
	keybindings(): EditorKeybindings;
	/**
	 * Run a command a key bound in an Editor names (`keyboard.ts`'
	 * `runCommand`, an extension's through the broker), for the Workspace
	 * whose Editor it is; rejects in its own words.
	 */
	readonly runBoundCommand: ExtensionCommands["runCommandFromEditor"];
	/**
	 * A pane command of the Workspace's (`EditorBridge.runEditorPane`):
	 * settles once the tree has answered.
	 */
	runPane(
		workspaceId: WorkspaceId,
		words: readonly string[],
		byKey: boolean,
	): Promise<void>;
	/** Put to the person whether `workspaceId`'s folder, or another its servers wait for, is trusted (`EditorBridge.askFolderTrust`). */
	askFolderTrust(
		workspaceId: WorkspaceId,
		folder: string | null,
	): Promise<void>;
	/** What is changed in `workspaceId`'s checkout (`checkoutChanges.ts`). */
	readonly git: Pick<
		CheckoutChanges,
		"follow" | "touched" | "arrived" | "base"
	>;
	/** Show the person Settings, at the language server to add for `language` (`EditorBridge.addLanguageServer`). */
	addLanguageServer(language: string): void;
	/** The settings' layers main keeps: the extensions' declarations, the files' values and the run-time ones. */
	settings(): EditorSettingsWire;
	/** `:setglobal`, `:setlanguage` in a page: a run-time value (`null`: dropped), global or that language's, for every page; the `runRevision` that has it, or throws why not. */
	setRunSetting(...setting: SettingGiven): number;
	/** `--persist`: written to the setting's file as the Settings window writes it (its language's section for a language). */
	readonly persistSetting: EditorSettings["persist"];
	/** The enabled Editor extensions' ex commands: a page defines one `:Name` each. */
	extensionCommands(): readonly EditorCommandWire[];
	/** A question in DevHub's quick pick (the file tree's): the row's index, the text, or -1. */
	ask(request: QuickPickRequestWire): Promise<number | string>;
	/**
	 * The tree asks `workspaceId`'s page about its windows: its page is to
	 * live until it has answered (`asking`).
	 */
	pageWanted(workspaceId: WorkspaceId): void;
	/** `workspaceId`'s page said its windows anew: the tree agrees with them. */
	readonly windowsChanged: Panes["editorWindowsChanged"];
	/** Say it in DevHub's notices (`NoticeBoard.report`). */
	readonly report: Notices["report"];
	/** The fact `key` no longer holds (`NoticeBoard.resolve`). */
	resolve(key: string): void;
	/**
	 * A web page a server asked the Editor of `workspaceId` to show: the one
	 * link opener's (`PagesShown.openLink`), as a link clicked there.
	 */
	openLink(url: string, workspaceId: WorkspaceId): Promise<void>;
	/**
	 * The Editor's HTML file `path` in `workspaceId`'s built-in browser or
	 * the system browser (`PagesShown.openFileInBrowser`), refused for a
	 * Workspace on another machine.
	 */
	openFileInBrowser(
		workspaceId: WorkspaceId,
		path: string,
		where: BrowserOpener,
	): Promise<void>;
	/** Put a path of this Mac in the Trash (`shell.trashItem`): the file tree's trash. */
	trash(path: string): Promise<void>;
	/** Show a path of this Mac in Finder (`shell.showItemInFolder`). */
	revealInFinder(path: string): void;
	/** The enabled extensions' file tree entries (`command.fileTree`), in the configuration's order. */
	readonly fileTreeEntries: EnabledExtensions["fileTreeCommands"];
	/**
	 * A file tree entry of `repository` chosen in `workspaceId`'s tree: its
	 * subcommand through the broker with the paths
	 * (`ExtensionCommands.runFileTreeCommand`); an entry no enabled extension
	 * has is refused.
	 */
	readonly runFileTreeEntry: ExtensionCommands["runFileTreeCommand"];
}

export class EditorHost {
	private readonly sessions: EditorSessions;
	private readonly shells = new ShellJobs();
	private readonly watched = new Set<number>();
	/**
	 * Each Editor's files, by its instance: the machine's, and
	 * its container files, read through the toolchain.
	 */
	private readonly files = new Map<number, PageMachine>();
	/** Each Editor's search (`search.ts`), by its instance. */
	private readonly searches = new Map<number, EditorSearch>();
	/** Each Workspace's modified buffers, as its page last told them; none: no page has. */
	private readonly modified = new Map<WorkspaceId, readonly string[]>();
	/** The pages whose going is followed (`followPage`). */
	private readonly followed = new Set<number>();
	/** The Editors that show what git says of their Workspace, each with what ends it. */
	private readonly gitFollowed = new Map<number, () => void>();
	/** Files main opens in a page, and the `--wait`s on them (`opens.ts`). */
	private readonly opens = new EditorOpens();
	/** The tree's asks about the pages' windows, and what each page said of them (`places.ts`). */
	private readonly panes = new EditorPanes((workspaceId, ask) => {
		for (const page of this.pagesOf(workspaceId))
			page.tell(EDITOR_CALLS.onEditorPaneAsk, ask);
	});
	private readonly hotExit: EditorHotExit;
	/** Each Workspace's session key, as it was last read: a closed Workspace is no longer in the model. */
	private readonly keys = new Map<WorkspaceId, string>();
	/** The pages asked to flush (`flushPages`, `retire`), by their instance: who waits. */
	private readonly flushing = new Map<number, (() => void)[]>();
	/** Pages flushed to be discarded (`retire`): their going is not their Workspace's. */
	private readonly retired = new Set<number>();
	/** Each window's view as a page last flushed, by its instance. */
	private readonly flushedViews = new Map<number, Kept>();
	/**
	 * Each open notice the pages said, by its key on the board (`noticeKey`):
	 * what each page that holds it said, by its instance — every page that
	 * says it, since a keyed fact is the document's, the same in every
	 * Editor. It is resolved when its last holder resolves it or goes.
	 */
	private readonly notices = new Map<string, Map<number, BoardNotice>>();
	/** Each window's view as a discarded page went, by session key, for the page made again. */
	private readonly views = new Map<string, Kept>();

	/** Who hears that a file of a Workspace's machine was saved or seen changed (`onFileChanged`). */
	private readonly fileListeners = new Listeners<
		(workspaceId: WorkspaceId, path: string) => void
	>();

	/** Hear each file on its Workspace's machine an Editor saves, or sees changed while it has it open. */
	onFileChanged(
		listener: (workspaceId: WorkspaceId, path: string) => void,
	): void {
		this.fileListeners.add(listener);
	}

	private fileChanged(workspaceId: WorkspaceId, path: string): void {
		this.ports.git.touched(workspaceId);
		this.fileListeners.tell(workspaceId, path);
	}

	constructor(private readonly ports: EditorHostPorts) {
		this.sessions = new EditorSessions(ports.userData);
		this.hotExit = new EditorHotExit(ports.userData);
	}

	/** Why `editor-sessions.json` or hot exit's files could not be read, said once at startup. */
	get refused(): readonly FileSaid[] {
		const { refused } = this.sessions;
		return [
			...(refused === undefined ? [] : [refused]),
			...this.hotExit.refused,
		];
	}

	/** Answer the Editors, and `document`, the window's, for what they all draw with. */
	install(
		ipc: PageAnswers,
		document: () => Electron.WebContents | undefined,
	): void {
		answerCalls(
			ipc,
			EDITORS_CALLS,
			{
				onEditorTheme: () => this.themeWire(),
				onEditorSettings: () => this.ports.settings(),
				onEditorKeybindings: () => this.ports.keybindings(),
			},
			document,
		);
		/** The Editor a request names first (`regionInstances.ts`). */
		const editor = (id: unknown) => this.ports.instance(id);
		answerCalls(
			ipc,
			EDITOR_CALLS,
			{
				getEditorStart: (page) => this.start(page),
				runBoundCommand: (page, command, args) =>
					this.ports.runBoundCommand(page.workspaceId, command, args),
				askFolderTrust: (page, folder) =>
					this.ports.askFolderTrust(page.workspaceId, folder),
				addLanguageServer: (_page, language) => {
					this.ports.addLanguageServer(language);
				},
				runEditorPane: (page, words, byKey) =>
					this.ports.runPane(page.workspaceId, words, byKey),
				setEditorSetting: (_page, ...setting) =>
					this.ports.setRunSetting(...setting),
				persistEditorSetting: (_page, ...setting) =>
					this.ports.persistSetting(...setting),
				saveEditorSession: (page, session) => {
					this.sessions.set(this.keyOf(page), session);
				},
				runShell: (page, id, requests) => this.runShell(page, id, requests),
				cancelShell: (page, id) => {
					this.shells.cancel(page.id, id);
				},
				openEditorLink: (page, url) =>
					this.ports.openLink(url, page.workspaceId),
				// `open_in_builtin_browser` / `open_in_system_browser`: the page's
				// current file, which it found to be HTML.
				openEditorFileInBrowser: (page, path, where) =>
					this.ports.openFileInBrowser(page.workspaceId, path, where),
				// The Markdown preview's links and pictures, on the Workspace's
				// machine, through the conversation's own readers.
				resolveEditorPaths: (page, cwd, paths) =>
					resolvePathCandidates(this.runtimeOf(page), cwd, paths),
				readEditorEmbed: (page, path) =>
					readEmbedFile(this.runtimeOf(page), path),
				editorEmbedSignature: (page, path) =>
					embedSignature(this.runtimeOf(page), path),
				reportEditorNotice: (page, notice) => {
					this.notice(page, notice);
				},
				resolveEditorNotice: (page, key) => {
					this.letGo(page.id, noticeKey(key));
				},
				tellEditorModified: (page, names) => {
					this.followPage(page);
					this.modified.set(page.workspaceId, names);
					this.ports.unsavedChanged();
				},
				takeEditorOpens: (page) => {
					this.followPage(page);
					return this.opens.take(page.workspaceId);
				},
				tellEditorClosed: (page, path) => {
					this.removeMarkers(this.opens.closed(page.workspaceId, path));
				},
				tellEditorWindows: (page, windows) => {
					this.followPage(page);
					this.panes.report(page.workspaceId, windows);
					this.ports.windowsChanged(page.workspaceId);
				},
				takeEditorPaneAsks: (page) => {
					this.followPage(page);
					return this.panes.take(page.workspaceId);
				},
				answerEditorPane: (page, id, answer) => {
					this.panes.answer(page.workspaceId, id, answer);
				},
				backupEditorBuffer: (page, backup) => {
					this.hotExit.backup(this.keyOf(page), backup);
				},
				discardEditorBackup: (page, number) => {
					this.hotExit.discard(this.keyOf(page), number);
				},
				editorFlushed: (page, views, settings, fileTree) => {
					this.flushedViews.set(page.id, { views, settings, fileTree });
					const waiting = this.flushing.get(page.id) ?? [];
					this.flushing.delete(page.id);
					for (const done of waiting) done();
				},
				askEditor: (page, request) => {
					this.workspaceOf(page);
					return this.ports.ask(request);
				},
			},
			editor,
		);
		answerCalls(
			ipc,
			EDITOR_FILE_CALLS,
			{
				readEditorFile: (page, file, decoding, large, atMost) =>
					this.sideOf(page, file).read(file.path, decoding, large, atMost),
				getEditorContainer: (page) => {
					const { container } = this.workspaceOf(page);
					return container === undefined
						? null
						: containerRefName(container.ref);
				},
				writeEditorFile: async (page, { file, ...write }) => {
					const { workspaceId } = page;
					const written = await this.sideOf(page, file).write({
						...write,
						path: file.path,
					});
					if (written.kind === "written" && file.on === "machine")
						this.fileChanged(workspaceId, file.path);
					return written;
				},
				watchEditorFiles: (page, files) => {
					const { machine, toolchain } = this.filesOf(page);
					const on = (side: FileRef["on"]) =>
						files.filter((file) => file.on === side).map((file) => file.path);
					machine.watch(on("machine"));
					toolchain.watch(on("toolchain"));
				},
				searchEditorFiles: (page, request) => {
					this.searchOf(page).start(request);
				},
				cancelEditorSearch: (page, id) => {
					this.searches.get(page.id)?.cancel(id);
				},
				// The file tree: listings, create, rename, copy, delete, the open
				// directories followed.
				listEditorDirectory: (page, path) =>
					this.filesOf(page).machine.list(path),
				createEditorPath: (page, path, directory) =>
					this.filesOf(page).machine.create(path, directory),
				renameEditorPath: (page, from, to) =>
					this.filesOf(page).machine.rename(from, to),
				deleteEditorPath: (page, path) =>
					this.filesOf(page).machine.remove(path),
				editorTreeOp: (page, op) => this.filesOf(page).machine.treeOp(op),
				revealEditorPath: (page, path) => {
					const host = sshHostOf(this.workspaceOf(page).machine);
					if (host !== undefined)
						return {
							kind: "failed",
							reason: workspaceElsewhere(
								host,
								`${fileManager("では表示")}できません`,
							),
						};
					this.ports.revealInFinder(path);
					return { kind: "done" };
				},
				editorFileTreeEntries: (page) => {
					this.workspaceOf(page);
					return this.ports.fileTreeEntries();
				},
				runEditorFileTreeEntry: async (page, repository, id, root, paths) => {
					const away = paths.find((one) => !isWithin(one, root));
					if (away !== undefined) throw new Refusal(outsideTree(root, away));
					this.workspaceOf(page);
					await this.ports.runFileTreeEntry(page.workspaceId, repository, id, {
						fileTree: { root, paths },
					});
				},
				watchEditorDirectories: (page, paths) => {
					this.filesOf(page).machine.watchDirectories(paths);
				},
			},
			editor,
		);
		answerCalls(
			ipc,
			EDITOR_GIT_CALLS,
			{
				followEditorGit: (page, follow) => {
					this.followGit(page, follow);
				},
				readEditorGitBase: (page, path, decoding) =>
					this.ports.git.base(page.workspaceId, path, decoding),
			},
			editor,
		);
	}

	/** `page` begins or ends showing what git says of its Workspace. */
	private followGit(page: RegionInstance, follow: boolean): void {
		if (!follow) {
			this.gitFollowed.get(page.id)?.();
			this.gitFollowed.delete(page.id);
			return;
		}
		if (this.gitFollowed.has(page.id)) return;
		this.followPage(page);
		this.gitFollowed.set(
			page.id,
			this.ports.git.follow(page.workspaceId, (reading) => {
				if (!page.isDestroyed())
					page.tell(EDITOR_GIT_CALLS.onEditorGit, reading);
			}),
		);
		page.once("destroyed", () => {
			this.followGit(page, false);
		});
	}

	/** What an Editor starts from: its Workspace, and what main kept of it. */
	private async start(page: RegionInstance): Promise<EditorStartWire> {
		const runtime = this.runtimeOf(page);
		const { host } = runtime.names;
		// Before what is kept is read, and the views taken: a machine that does
		// not answer loses none of it.
		const home = await runtime.home();
		const workspace = this.workspaceOf(page);
		const key = this.keyOf(page);
		const session = this.sessions.get(key);
		const hotExit = this.hotExit.get(key);
		const kept = this.views.get(key);
		this.views.delete(key);
		return {
			workspace: page.workspaceId,
			root: workspace.root,
			home,
			...(host === undefined ? {} : { remote: host }),
			commands: this.ports.extensionCommands(),
			...(session === undefined ? {} : { session }),
			...(hotExit.length === 0 ? {} : { hotExit }),
			...(kept === undefined
				? {}
				: {
						views: kept.views,
						settings: kept.settings,
						fileTree: kept.fileTree,
					}),
		};
	}

	/** `:!` and its kin, on the page's Workspace's machine or in its toolchain. */
	private runShell(
		page: RegionInstance,
		id: number,
		requests: readonly ShellRequest[],
	): ShellOutcome | Promise<ShellOutcome> {
		const workspace = this.workspaceOf(page);
		const machine = this.ports.runtime(page.workspaceId);
		const toolchain = () =>
			this.ports.toolchain(page.workspaceId) ??
			Promise.reject(new WorkspaceNotOpen(page.workspaceId));
		if (machine === undefined)
			return {
				error:
					"ワークスペースのマシンに接続していないため、実行しませんでした。接続してから、もう一度実行してください",
			};
		if (!this.watched.has(page.id)) {
			this.watched.add(page.id);
			page.once("destroyed", () => {
				this.watched.delete(page.id);
				this.shells.cancelPage(page.id);
			});
		}
		return this.shells.run(
			page.id,
			id,
			{ machine, toolchain },
			workspace.root,
			requests,
		);
	}

	/**
	 * A page's error or warning that is not one page's: DevHub's notice, the
	 * document's facts under one key for every page (`noticeKey`), its buttons
	 * run back in a page that said it.
	 */
	private notice(page: RegionInstance, said: EditorNoticeWire): void {
		this.workspaceOf(page);
		this.followPage(page);
		const { key, handle, actions: buttons = [], ...words } = said;
		const actions =
			handle === undefined
				? []
				: buttons.map((button, index) => ({
						...button,
						run: () => {
							if (page.isDestroyed())
								throw new Error("the Editor page is gone");
							page.tell(EDITOR_CALLS.onEditorNoticeAction, { handle, index });
						},
					}));
		const told: BoardNotice = {
			...words,
			...(actions.length === 0 ? {} : { actions }),
		};
		if (key === undefined) {
			this.ports.report(told);
			return;
		}
		const onBoard = noticeKey(key);
		const holders = this.notices.get(onBoard) ?? new Map<number, BoardNotice>();
		this.notices.set(onBoard, holders);
		holders.set(page.id, { key: onBoard, kind: "editor", ...told });
		this.ports.report({ key: onBoard, kind: "editor", ...told });
	}

	/** `workspaceId`'s Editor pages that are there. */
	private pagesOf(workspaceId: WorkspaceId): readonly RegionInstance[] {
		return this.ports
			.editorPages()
			.filter((one) => !one.isDestroyed() && one.workspaceId === workspaceId);
	}

	/** `pagesOf`, to show `what` in: refused while there is none. */
	private readyPages(
		workspaceId: WorkspaceId,
		what: string,
	): readonly RegionInstance[] {
		const pages = this.pagesOf(workspaceId);
		if (pages.length > 0) return pages;
		throw new Refusal(
			`the Editor of this Workspace is not ready to show ${what}; try again`,
			"このワークスペースのエディタの準備がまだできていません。少し待ってから、もう一度試してください。",
		);
	}

	/**
	 * Open `open.path` in `workspaceId`'s Editor (`opens.ts`): sent to its
	 * page if it is ready, else held for it. Whoever asks shows the page's
	 * tab; this only hands the file over. `wait`: who
	 * waits, told once the page says the file is closed.
	 */
	open(workspaceId: WorkspaceId, open: EditorOpenWire, wait?: PaneWait): void {
		if (wait !== undefined && this.ports.workspace(workspaceId) === undefined)
			throw new WorkspaceNotOpen(workspaceId);
		if (!this.opens.open(workspaceId, open, wait)) return;
		for (const page of this.pagesOf(workspaceId))
			page.tell(EDITOR_CALLS.onEditorOpen, open);
	}

	/**
	 * The Workspace's Editor windows (`main/pane/editorPages.ts`): as
	 * its page last said them, else as its kept session has them, before
	 * any page of this run has started.
	 */
	windows(workspaceId: WorkspaceId): readonly EditorWindow[] {
		const said = this.panes.windows(workspaceId);
		if (said !== undefined) return said;
		const workspace = this.ports.workspace(workspaceId);
		if (workspace === undefined) return [];
		const key = sessionKey(workspace);
		return keptWindows(
			this.sessions.get(key),
			workspace.root,
			new Set(this.hotExit.records(key).map((one) => one.number)),
		);
	}

	/**
	 * Files from this Mac copied into `workspaceId`'s folder, under
	 * `DROPPED_FILES` (an Agent's 「ワークツリーにコピーして挿入」,
	 * `docs/page-drops.md`): the file tree's own copy from outside
	 * (`EditorFiles.treeOp`, `transfer`), each under a free name, never over
	 * a file, in the Workspace's `.devhub/` kept out of git
	 * (`prepareDevhubFolder`). A Workspace on another machine cannot take
	 * this Mac's files: each is refused, with why.
	 */
	async copyDropped(
		workspaceId: WorkspaceId,
		paths: readonly string[],
	): Promise<EditorTreeDoneWire> {
		const workspace = this.ports.workspace(workspaceId);
		const runtime = this.ports.runtime(workspaceId);
		if (workspace === undefined || runtime === undefined)
			throw new WorkspaceNotOpen(workspaceId);
		const refused = (reason: string): EditorTreeDoneWire => ({
			done: [],
			failed: paths.map((path) => ({ path, reason })),
		});
		const { host } = runtime.names;
		if (host !== undefined) return refused(droppedElsewhere(host));
		const folder = posix.join(workspace.root, DROPPED_FILES);
		try {
			prepareDevhubFolder(workspace.root, DROPPED_FILES);
		} catch (error: unknown) {
			privacyRefusals.saw("drop", error, folder);
			return refused(
				`${DROPPED_FILES} を作れません: ${failureReason(error, `${DROPPED_FILES} was not made`)}`,
			);
		}
		const files = new EditorFiles(() => Promise.resolve(runtime), {
			local: true,
			pollMs: runtime.cadence.repositoryPollMs,
			onChange: () => undefined,
			accessFailed: (_act, failure, path) => {
				privacyRefusals.saw("drop", failure, path);
			},
		});
		return files.treeOp({
			kind: "transfer",
			root: workspace.root,
			way: "copy",
			paths,
			folder,
			outside: true,
		});
	}

	/** Whether the tree waits on `workspaceId`'s page about its windows: its page lives. */
	asking(workspaceId: WorkspaceId): boolean {
		return this.panes.asking(workspaceId);
	}

	/** What the Workspace's page answers, made for it if it has none; refused in its words. */
	private async asked(
		workspaceId: WorkspaceId,
		request: Parameters<typeof this.panes.ask>[1],
	): Promise<
		Exclude<
			Awaited<ReturnType<typeof this.panes.ask>>,
			{ readonly error: string }
		>
	> {
		const answered = this.panes.ask(workspaceId, request);
		this.ports.pageWanted(workspaceId);
		const answer = await answered;
		if ("error" in answer) throw new Refusal(answer.error);
		return answer;
	}

	/**
	 * A window for a new place of the tree (`MakeRequest.editor`): made by
	 * the Workspace's page, made for it if it has none. Its subject id.
	 */
	async openWindow(
		workspaceId: WorkspaceId,
		request: NewEditorWindow,
	): Promise<WindowId> {
		const answer = await this.asked(workspaceId, { kind: "open", ...request });
		if (!("window" in answer))
			throw new Error("the Editor answered an open with no window");
		return answer.window;
	}

	/** Write the files of these windows (`:w`); rejects, with which, when one was not. */
	saveWindows(
		workspaceId: WorkspaceId,
		windows: readonly WindowId[],
	): Promise<void> {
		return this.save(workspaceId, { windows });
	}

	/** The same of every modified buffer (`unsaved`), shown in a window or not. */
	saveUnsaved(workspaceId: WorkspaceId): Promise<void> {
		return this.save(workspaceId, {});
	}

	private async save(
		workspaceId: WorkspaceId,
		what: { readonly windows?: readonly WindowId[] },
	): Promise<void> {
		await this.asked(workspaceId, { kind: "save", ...what });
	}

	/** Windows whose places the tree closed: the page lets them go. */
	async closeWindows(
		workspaceId: WorkspaceId,
		windows: readonly WindowId[],
		force: boolean,
	): Promise<void> {
		await this.asked(workspaceId, { kind: "close", windows, force });
	}

	/**
	 * An extension's info or log (the command line) in `workspaceId`'s
	 * Editor pages, once ready.
	 */
	showExtension(
		workspaceId: WorkspaceId,
		repository: string,
		what: EditorShowExtensionWire["what"],
	): void {
		for (const page of this.readyPages(workspaceId, `${repository}'s ${what}`))
			page.tell(EDITOR_CALLS.onEditorShowExtension, { repository, what });
	}

	/**
	 * `toggle_markdown_preview` in `workspaceId`'s Editor pages, once
	 * ready: the page opens or closes its preview window.
	 */
	toggleMarkdownPreview(workspaceId: WorkspaceId): void {
		for (const page of this.readyPages(workspaceId, "the Markdown preview"))
			page.tell(EDITOR_CALLS.onEditorToggleMarkdownPreview, undefined);
	}

	/**
	 * `open_in_builtin_browser` / `open_in_system_browser` in
	 * `workspaceId`'s Editor pages: each opens its current file, an HTML
	 * one, through `openEditorFileInBrowser`, or says why not.
	 */
	openInBrowser(workspaceId: WorkspaceId, where: BrowserOpener): void {
		const pages = this.pagesOf(workspaceId);
		if (pages.length === 0)
			throw new Refusal(
				"このワークスペースのエディタが開いていないため、開くファイルがありません。ファイルをエディタで開いてから、もう一度実行してください。",
			);
		for (const page of pages)
			page.tell(EDITOR_CALLS.onEditorOpenInBrowser, where);
	}

	private removeMarkers(waits: readonly PaneWait[]): void {
		for (const wait of waits)
			endWait(wait).catch((error: unknown) => {
				console.error(
					`[devhub] the --wait marker ${wait.marker} on ${wait.machine} could not be removed`,
					failureStack(error),
				);
			});
	}

	/** The key-binding table changed: every Editor is told. */
	publishKeybindings(): void {
		changed(EDITORS_CALLS.onEditorKeybindings);
	}

	/** The settings' global layers changed (the file, a `:setglobal`): every Editor is told. */
	publishSettings(): void {
		changed(EDITORS_CALLS.onEditorSettings);
	}

	/**
	 * The theme or the font changed: tell every Editor page, and every right
	 * area (an extension page's views wear the Editor's).
	 */
	publishTheme(): void {
		changed(EDITORS_CALLS.onEditorTheme);
	}

	/**
	 * The Workspace's modified buffers, by name (`docs/editor.md` "Closing
	 * with unsaved buffers"): what its close asks about. As its page says
	 * them, else as hot exit keeps them, before any page of this run has
	 * started.
	 */
	unsaved(workspaceId: WorkspaceId): readonly string[] {
		const said = this.modified.get(workspaceId);
		if (said !== undefined) return said;
		const workspace = this.ports.workspace(workspaceId);
		if (workspace === undefined) return [];
		return this.hotExit
			.records(this.keyIn(workspaceId, workspace))
			.map((record) => bufferTitle(record, workspace.root));
	}

	/**
	 * Quitting: every Editor page sends what it has not sent yet (its
	 * session, its modified buffers), at most `ms` each; then `flush`.
	 */
	async flushPages(ms = 1_000): Promise<void> {
		await Promise.all(
			this.ports
				.editorPages()
				.filter((contents) => !contents.isDestroyed())
				.map((contents) => this.flushPage(contents, ms)),
		);
	}

	/** Ask one page to send what it has not: whether it said it did within `ms`. */
	private flushPage(contents: RegionInstance, ms: number): Promise<boolean> {
		return new Promise<boolean>((resolve) => {
			const done = (): void => {
				clearTimeout(timer);
				resolve(true);
			};
			const timer = setTimeout(() => {
				const waiting = this.flushing.get(contents.id) ?? [];
				const left = waiting.filter((one) => one !== done);
				if (left.length > 0) this.flushing.set(contents.id, left);
				else this.flushing.delete(contents.id);
				resolve(false);
			}, ms);
			this.flushing.set(contents.id, [
				...(this.flushing.get(contents.id) ?? []),
				done,
			]);
			contents.tell(EDITOR_CALLS.onEditorFlush, undefined);
		});
	}

	/**
	 * Make `workspaceId`'s Editor page ready to be discarded
	 * (`main/shell/livePages.ts`): it sends its session, every modified
	 * buffer and its windows' views, and says so. True when it has (then
	 * `discarding`, and the view ended); false when it
	 * runs a command (`:!`) or did not answer within `ms` (said in the log):
	 * it is kept, and nothing is lost.
	 */
	async retire(
		workspaceId: WorkspaceId,
		ms = RETIRE_FLUSH_MS,
	): Promise<boolean> {
		const [contents] = this.pagesOf(workspaceId);
		if (contents === undefined) return true;
		if (this.shells.busy(contents.id)) return false;
		if (!(await this.flushPage(contents, ms))) {
			console.warn(
				`[devhub] the Editor page of ${workspaceId} did not send its buffers within ${String(ms)} ms: it is kept`,
			);
			return false;
		}
		return true;
	}

	/**
	 * `workspaceId`'s page, flushed (`retire`), is being discarded now: its
	 * going keeps what the page made again needs.
	 */
	discarding(workspaceId: WorkspaceId): void {
		for (const one of this.pagesOf(workspaceId)) {
			this.retired.add(one.id);
			const views = this.flushedViews.get(one.id);
			if (views !== undefined) this.views.set(this.keyOf(one), views);
		}
		// From now on an open is held for the page made again, not sent to
		// the one going (its `destroyed` may come after the new one listens).
		this.opens.pageRetired(workspaceId);
		this.panes.pageRetired(workspaceId);
	}

	/**
	 * A Workspace's folder is `to` now, where it was `from` (the person said
	 * where it went): what is kept of its Editor by its folder goes along, its
	 * unsaved text above all.
	 */
	workspaceMoved(from: WorkspaceLocation, to: WorkspaceLocation): void {
		const folder = (one: WorkspaceLocation): MachineFolder => ({
			machine: machineIdOf(one),
			root: one.path,
		});
		const was = folder(from);
		const is = folder(to);
		this.sessions.move(was, is);
		this.hotExit.move(was, is);
		const key = sessionKey(was);
		for (const [id, one] of this.keys)
			if (one === key) this.keys.set(id, sessionKey(is));
	}

	/**
	 * The Workspace was closed, its modified buffers asked about in its
	 * close's question (`docs/editor.md` "Closing with unsaved buffers"):
	 * hot exit keeps nothing of them.
	 */
	workspaceClosed(workspaceId: WorkspaceId): void {
		// DevHub going (`shell/lifecycle.ts`) is not the Workspace's close:
		// what hot exit keeps is kept.
		if (isQuitting()) return;
		this.panes.pageGone(workspaceId);
		const key = this.keys.get(workspaceId);
		if (key === undefined) return;
		this.keys.delete(workspaceId);
		this.hotExit.drop(key);
		this.views.delete(key);
	}

	/** Write the sessions now (quitting); hot exit's backups are written as they come. */
	flush(): void {
		this.sessions.flush();
	}

	/** The asking page's Workspace's session key. */
	private keyOf(contents: RegionInstance): string {
		return this.keyIn(contents.workspaceId, this.workspaceOf(contents));
	}

	/** `workspaceId`'s session key, kept for `workspaceClosed`. */
	private keyIn(workspaceId: WorkspaceId, workspace: Workspace): string {
		const key = sessionKey(workspace);
		this.keys.set(workspaceId, key);
		return key;
	}

	private themeWire(): EditorThemeWire | undefined {
		const published = this.ports.theme();
		if (published === undefined) return undefined;
		return {
			theme: editorTheme(themeOfPublished(published)),
			font: this.ports.font(),
		};
	}

	/** The side of the page's files `file` is on. */
	private sideOf(contents: RegionInstance, file: FileRef): EditorFiles {
		const page = this.filesOf(contents);
		return file.on === "machine" ? page.machine : page.toolchain;
	}

	/**
	 * The page's files, made at its first ask and closed when it goes. Its
	 * container files are read, written and polled through the Workspace's
	 * toolchain (`containerFiles`).
	 */
	private filesOf(contents: RegionInstance): PageMachine {
		const kept = this.files.get(contents.id);
		if (kept !== undefined) return kept;
		const workspace = this.workspaceOf(contents);
		const workspaceId = contents.workspaceId;
		const host = sshHostOf(workspace.machine);
		this.followPage(contents);
		const changed = (on: FileRef["on"]) => (change: FileChange) => {
			if (on === "machine") this.fileChanged(workspaceId, change.path);
			if (!contents.isDestroyed())
				contents.tell(EDITOR_FILE_CALLS.onEditorFileChanged, {
					file: { on, path: change.path },
					read: change.read,
				});
		};
		const machine = this.runtimeOf(contents);
		const pollMs = machine.cadence.repositoryPollMs;
		const files: PageMachine = {
			machine: new EditorFiles(() => Promise.resolve(machine), {
				local: isThisMachine(workspace.machine),
				pollMs,
				onChange: changed("machine"),
				onListing: (change) => {
					this.ports.git.touched(workspaceId);
					if (!contents.isDestroyed())
						contents.tell(EDITOR_FILE_CALLS.onEditorDirectoryChanged, change);
				},
				// The Trash is this Mac's: a Workspace elsewhere is told it has none.
				// So are macOS's privacy settings (`privacyRefusals.ts`).
				...(host === undefined
					? {
							trash: (path: string) => this.ports.trash(path),
							unfollowed: (act: FilesAct, folder: string) =>
								unfollowedFolders.of(act, folder),
							accessFailed: (act: FilesAct, failure: unknown, path: string) => {
								privacyRefusals.saw(
									act === "file" ? "editor" : "file_tree",
									failure,
									path,
								);
							},
						}
					: {
							trash: workspaceElsewhere(
								host,
								"ゴミ箱に入れられません（完全には削除しません）",
							),
						}),
			}),
			toolchain: new EditorFiles(
				() => containerFiles(this.ports, workspaceId),
				{ local: false, pollMs, onChange: changed("toolchain") },
			),
		};
		this.files.set(contents.id, files);
		contents.once(
			"destroyed",
			onRuntimeConnected((connected) => {
				if (connected !== machine.id) return;
				files.machine.lookAgain();
				files.toolchain.lookAgain();
			}),
		);
		return files;
	}

	/**
	 * The person came to `workspaceId`: the window to the front, the keyboard
	 * to a region of it. Files that are polled are looked at then, no sooner
	 * than the machine's cadence has it for the repositories' look.
	 */
	arrived(workspaceId: WorkspaceId): void {
		this.ports.git.arrived(workspaceId);
		const runtime = this.ports.runtime(workspaceId);
		// One that is not answering is looked at once it is back.
		if (runtime === undefined || runtime.silence() !== undefined) return;
		const minMs = runtime.cadence.repositoryFocusRefreshMinIntervalMs;
		for (const page of this.pagesOf(workspaceId)) {
			const files = this.files.get(page.id);
			files?.machine.arrived(minMs);
			files?.toolchain.arrived(minMs);
		}
	}

	/** The page's search, made at its first ask and closed when it goes. */
	private searchOf(contents: RegionInstance): EditorSearch {
		const kept = this.searches.get(contents.id);
		if (kept !== undefined) return kept;
		const workspace = this.workspaceOf(contents);
		this.followPage(contents);
		const search = new EditorSearch(
			this.runtimeOf(contents),
			workspace.root,
			(search) => {
				if (!contents.isDestroyed())
					contents.tell(EDITOR_FILE_CALLS.onEditorSearch, search);
			},
		);
		this.searches.set(contents.id, search);
		return search;
	}

	/**
	 * `page` no longer holds the notice `onBoard`: resolved once no page
	 * does; otherwise said again as a page that still holds it says it, so
	 * its buttons run in a page that is there.
	 */
	private letGo(page: number, onBoard: string): void {
		const holders = this.notices.get(onBoard);
		if (holders?.delete(page) !== true) return;
		const still = [...holders.values()].at(-1);
		if (still !== undefined) {
			this.ports.report(still);
			return;
		}
		this.notices.delete(onBoard);
		this.ports.resolve(onBoard);
	}

	/**
	 * When the page goes (its Workspace closed, its view ended), its files
	 * are closed and its modified buffers forgotten: once, for whichever ask
	 * came first.
	 */
	private followPage(contents: RegionInstance): void {
		if (this.followed.has(contents.id)) return;
		this.followed.add(contents.id);
		const workspaceId = contents.workspaceId;
		const id = contents.id;
		contents.once("destroyed", () => {
			this.followed.delete(id);
			const retired = this.retired.delete(id);
			this.flushedViews.delete(id);
			void this.files.get(id)?.machine.close();
			void this.files.get(id)?.toolchain.close();
			this.files.delete(id);
			this.searches.get(id)?.close();
			this.searches.delete(id);
			// Its facts went with it; a page made again says again what holds.
			for (const key of [...this.notices.keys()]) this.letGo(id, key);
			// Discarded to be made again (`discarding`): its modified buffers
			// are still its Workspace's (hot exit keeps them, a close asks
			// about them), and its waits go on.
			if (retired) return;
			this.modified.delete(workspaceId);
			this.removeMarkers(this.opens.pageGone(workspaceId));
			this.panes.pageGone(workspaceId);
		});
	}

	private workspaceOf(contents: RegionInstance): Workspace {
		const workspaceId = contents.workspaceId;
		const workspace = this.ports.workspace(workspaceId);
		if (workspace === undefined) throw new WorkspaceNotOpen(workspaceId);
		return workspace;
	}

	/** The asking page's Workspace's machine, the files' way there. */
	private runtimeOf(contents: RegionInstance): Runtime {
		const runtime = this.ports.runtime(contents.workspaceId);
		if (runtime === undefined) throw new WorkspaceNotOpen(contents.workspaceId);
		return runtime;
	}
}

/** How long a page about to be discarded has to send its buffers. */
export const RETIRE_FLUSH_MS = 5_000;

/** How a Workspace gets a container that runs already. */
export const CHOOSE_A_CONTAINER = `「${commandTitle("attach_container")}」で実行中のコンテナを選んでください。`;

/** What needs the Workspace's container is refused with when none is attached. */
export const NO_CONTAINER = `このワークスペースにはコンテナがありません。先に${CHOOSE_A_CONTAINER}`;

/**
 * The Workspace's container's toolchain, where its container files are
 * read: asked for at each look, since a rebuilt container is another
 * toolchain, or why there is none. Without a container the toolchain is
 * the machine, and `container:/etc/hosts` is not the machine's
 * `/etc/hosts`: refused.
 */
export async function containerFiles(
	ports: Pick<EditorHostPorts, "workspace" | "toolchain">,
	workspaceId: WorkspaceId | undefined,
): Promise<FilesRuntime> {
	const workspace =
		workspaceId === undefined ? undefined : ports.workspace(workspaceId);
	if (workspaceId === undefined || workspace === undefined)
		throw new WorkspaceNotOpen(workspaceId);
	if (workspace.container === undefined) throw new Refusal(NO_CONTAINER);
	const toolchain = ports.toolchain(workspaceId);
	if (toolchain === undefined) throw new WorkspaceNotOpen(workspaceId);
	return toolchain;
}

/** Both sides of an Editor page's files. */
interface PageMachine {
	readonly machine: EditorFiles;
	readonly toolchain: EditorFiles;
}

/**
 * A notice key as the board keeps it: the document's fact
 * (`EditorNoticeWire.key`), under the Editor alone. A page's own facts are
 * its page notices, never the board's.
 */
function noticeKey(key: string): string {
	return `editor:${key}`;
}

/** What a discarded page keeps for the page made again: each window's view, the buffers' and windows' settings. */
type Kept = Required<Pick<EditorStartWire, "views" | "settings" | "fileTree">>;
