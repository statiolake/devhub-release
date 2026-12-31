/**
 * Main's half of an Editor (`docs/editor.md` "The page"): each request names
 * its Editor (`regionInstances.ts`) and is answered for that one's Workspace.
 */

import type { ExtensionKey } from "../../model/extensionKey.js";
import { refused } from "../../model/result.js";
import { commandTitle } from "../../model/commands.js";
import type { PageId, WorkspaceId } from "../../model/ids.js";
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
import type { PickAnswer, QuickPickRequestWire } from "../../ipc/quickPick.js";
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
import { endWait, type PageWait } from "../pane/pageWaits.js";
import { EditorPanes } from "./panes.js";
import {
	bufferTitle,
	keptWindows,
	type EditorWindow,
} from "../../model/editorSession.js";
import { EditorSearch } from "./search.js";
import { EditorHotExit } from "./hotExit.js";
import type { WorkspaceLocation } from "../../model/location.js";
import {
	machineIdOf,
	type MachineFolder,
	sshHostOf,
	isThisMachine,
} from "../../model/machineId.js";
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
	runtime(workspaceId: WorkspaceId): Runtime | undefined;
	toolchain(workspaceId: WorkspaceId): Promise<ToolchainRuntime> | undefined;
	unsavedChanged(): void;
	instance(id: unknown): RegionInstance;
	editorPages(): readonly RegionInstance[];
	theme(): PublishedTheme | undefined;
	font(): MonospaceFont;
	keybindings(): EditorKeybindings;
	readonly runBoundCommand: ExtensionCommands["runCommandFromEditor"];
	runPane(
		workspaceId: WorkspaceId,
		words: readonly string[],
		byKey: boolean,
	): Promise<void>;
	askFolderTrust(
		workspaceId: WorkspaceId,
		folder: string | null,
	): Promise<void>;
	readonly git: Pick<
		CheckoutChanges,
		"follow" | "touched" | "arrived" | "base"
	>;
	addLanguageServer(language: string): void;
	settings(): EditorSettingsWire;
	/** The `runRevision` that has it, or thrown why not. */
	setRunSetting(...setting: SettingGiven): number;
	readonly persistSetting: EditorSettings["persist"];
	extensionCommands(): readonly EditorCommandWire[];
	ask(request: QuickPickRequestWire): Promise<PickAnswer>;
	/** The page is to live until it has answered (`asking`). */
	pageWanted(workspaceId: WorkspaceId): void;
	readonly windowsChanged: Panes["editorWindowsChanged"];
	readonly report: Notices["report"];
	resolve(key: string): void;
	openLink(url: string, workspaceId: WorkspaceId): Promise<void>;
	openFileInBrowser(
		workspaceId: WorkspaceId,
		path: string,
		where: BrowserOpener,
	): Promise<void>;
	trash(path: string): Promise<void>;
	revealInFinder(path: string): void;
	readonly fileTreeEntries: EnabledExtensions["fileTreeCommands"];
	readonly runFileTreeEntry: ExtensionCommands["runFileTreeCommand"];
}

export class EditorHost {
	private readonly sessions: EditorSessions;
	private readonly shells = new ShellJobs();
	private readonly files = new Map<number, PageMachine>();
	private readonly searches = new Map<number, EditorSearch>();
	/** As its page last told them; none: no page has. */
	private readonly modified = new Map<WorkspaceId, readonly string[]>();
	private readonly followed = new Set<number>();
	/** What ends each. */
	private readonly gitFollowed = new Map<number, () => void>();
	private readonly opens = new EditorOpens();
	private readonly panes = new EditorPanes((workspaceId, ask) => {
		for (const page of this.pagesOf(workspaceId))
			page.tell(EDITOR_CALLS.onEditorPaneAsk, ask);
	});
	private readonly hotExit: EditorHotExit;
	/** Each Workspace's session key, as it was last read: a closed Workspace is no longer in the model. */
	private readonly keys = new Map<WorkspaceId, string>();
	/** Who waits for each page asked to flush. */
	private readonly flushing = new Map<number, (() => void)[]>();
	/**
	 * Flushed to be discarded (`retire`): their going is not their Workspace's.
	 */
	private readonly retired = new Set<number>();
	private readonly flushedViews = new Map<number, Kept>();
	/**
	 * What each page that says a notice said, by the notice's key on the board
	 * (`noticeKey`).
	 */
	private readonly notices = new Map<string, Map<number, BoardNotice>>();
	/** By session key: a discarded page's, for the page made again. */
	private readonly views = new Map<string, Kept>();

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

	get refused(): readonly FileSaid[] {
		const { refused } = this.sessions;
		return [
			...(refused === undefined ? [] : [refused]),
			...this.hotExit.refused,
		];
	}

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
				openEditorFileInBrowser: (page, path, where) =>
					this.ports.openFileInBrowser(page.workspaceId, path, where),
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
	}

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
			workspaceId: page.workspaceId,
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
			return refused(
				"ワークスペースのマシンに接続していないため、実行しませんでした。接続してから、もう一度実行してください",
			);
		this.followPage(page);
		return this.shells.run(
			page.id,
			id,
			{ machine, toolchain },
			workspace.root,
			requests,
		);
	}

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
		const shown: BoardNotice = { key: onBoard, kind: "editor", ...told };
		holders.set(page.id, shown);
		this.ports.report(shown);
	}

	private pagesOf(workspaceId: WorkspaceId): readonly RegionInstance[] {
		return this.ports
			.editorPages()
			.filter((one) => !one.isDestroyed() && one.workspaceId === workspaceId);
	}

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

	/** Whoever asks shows the Editor; this only hands the file over. */
	open(workspaceId: WorkspaceId, open: EditorOpenWire, wait?: PageWait): void {
		if (wait !== undefined && this.ports.workspace(workspaceId) === undefined)
			throw new WorkspaceNotOpen(workspaceId);
		if (!this.opens.open(workspaceId, open, wait)) return;
		for (const page of this.pagesOf(workspaceId))
			page.tell(EDITOR_CALLS.onEditorOpen, open);
	}

	/**
	 * As its page last said them, else as its kept session has them, before any
	 * page of this run has started.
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

	/** Whether the tree waits for its page's answer about its windows. */
	asking(workspaceId: WorkspaceId): boolean {
		return this.panes.asking(workspaceId);
	}

	/** The page is made for it if it has none. */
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
		if (answer.kind === "refused") throw new Refusal(answer.message);
		return answer;
	}

	async openWindow(
		workspaceId: WorkspaceId,
		windowId: PageId,
		request: NewEditorWindow,
	): Promise<void> {
		await this.asked(workspaceId, { kind: "open", windowId, ...request });
	}

	saveWindows(
		workspaceId: WorkspaceId,
		windowIds: readonly PageId[],
	): Promise<void> {
		return this.save(workspaceId, { windowIds });
	}

	saveUnsaved(workspaceId: WorkspaceId): Promise<void> {
		return this.save(workspaceId, {});
	}

	private async save(
		workspaceId: WorkspaceId,
		what: { readonly windowIds?: readonly PageId[] },
	): Promise<void> {
		await this.asked(workspaceId, { kind: "save", ...what });
	}

	async closeWindows(
		workspaceId: WorkspaceId,
		windowIds: readonly PageId[],
		force: boolean,
	): Promise<void> {
		await this.asked(workspaceId, { kind: "close", windowIds, force });
	}

	showExtension(
		workspaceId: WorkspaceId,
		repository: ExtensionKey,
		what: EditorShowExtensionWire["what"],
	): void {
		for (const page of this.readyPages(workspaceId, `${repository}'s ${what}`))
			page.tell(EDITOR_CALLS.onEditorShowExtension, { repository, what });
	}

	toggleMarkdownPreview(workspaceId: WorkspaceId): void {
		for (const page of this.readyPages(workspaceId, "the Markdown preview"))
			page.tell(EDITOR_CALLS.onEditorToggleMarkdownPreview, undefined);
	}

	openInBrowser(workspaceId: WorkspaceId, where: BrowserOpener): void {
		const pages = this.pagesOf(workspaceId);
		if (pages.length === 0)
			throw new Refusal(
				"このワークスペースのエディタが開いていないため、開くファイルがありません。ファイルをエディタで開いてから、もう一度実行してください。",
			);
		for (const page of pages)
			page.tell(EDITOR_CALLS.onEditorOpenInBrowser, where);
	}

	private removeMarkers(waits: readonly PageWait[]): void {
		for (const wait of waits)
			endWait(wait).catch((error: unknown) => {
				console.error(
					`[devhub] the --wait marker ${wait.marker} on ${wait.machine} could not be removed`,
					failureStack(error),
				);
			});
	}

	publishKeybindings(): void {
		changed(EDITORS_CALLS.onEditorKeybindings);
	}

	publishSettings(): void {
		changed(EDITORS_CALLS.onEditorSettings);
	}

	publishTheme(): void {
		changed(EDITORS_CALLS.onEditorTheme);
	}

	/**
	 * Their names, as its close's question has them (`docs/editor.md`, "Closing
	 * with unsaved buffers").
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

	/** Before a quit, and before `flush`: each page has at most `ms`. */
	async flushPages(ms = 1_000): Promise<void> {
		await Promise.all(
			this.ports
				.editorPages()
				.filter((contents) => !contents.isDestroyed())
				.map((contents) => this.flushPage(contents, ms)),
		);
	}

	/** Whether it said within `ms` that it sent everything. */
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
	 * Whether its page has sent everything and may be discarded (`docs/editor.md`
	 * "Pages kept"): then `discarding`.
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

	/** Its page, flushed (`retire`), goes now. */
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
	 * The person said that the folder at `from` went to `to`: what is kept by it
	 * goes along.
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

	flush(): void {
		this.sessions.flush();
	}

	private keyOf(contents: RegionInstance): string {
		return this.keyIn(contents.workspaceId, this.workspaceOf(contents));
	}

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

	private sideOf(contents: RegionInstance, file: FileRef): EditorFiles {
		const page = this.filesOf(contents);
		return file.on === "machine" ? page.machine : page.toolchain;
	}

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
				// The Trash is this Mac's, and so are macOS's privacy settings.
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

	/** The window came to the front, or the keyboard to a region of it. */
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

	private followPage(contents: RegionInstance): void {
		if (this.followed.has(contents.id)) return;
		this.followed.add(contents.id);
		const workspaceId = contents.workspaceId;
		const id = contents.id;
		contents.once("destroyed", () => {
			this.followed.delete(id);
			const retired = this.retired.delete(id);
			this.flushedViews.delete(id);
			this.followGit(contents, false);
			this.shells.cancelPage(id);
			void this.files.get(id)?.machine.close();
			void this.files.get(id)?.toolchain.close();
			this.files.delete(id);
			this.searches.get(id)?.close();
			this.searches.delete(id);
			// Its facts went with it; a page made again says again what holds.
			for (const key of [...this.notices.keys()]) this.letGo(id, key);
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

	private runtimeOf(contents: RegionInstance): Runtime {
		const runtime = this.ports.runtime(contents.workspaceId);
		if (runtime === undefined) throw new WorkspaceNotOpen(contents.workspaceId);
		return runtime;
	}
}

export const RETIRE_FLUSH_MS = 5_000;

export const CHOOSE_A_CONTAINER = `「${commandTitle("attach_container")}」で実行中のコンテナを選んでください。`;

export const NO_CONTAINER = `このワークスペースにはコンテナがありません。先に${CHOOSE_A_CONTAINER}`;

/**
 * Without a container the toolchain is the machine, whose `/etc/hosts` is not
 * `container:/etc/hosts`: refused.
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

interface PageMachine {
	readonly machine: EditorFiles;
	readonly toolchain: EditorFiles;
}

function noticeKey(key: string): string {
	return `editor:${key}`;
}

type Kept = Required<Pick<EditorStartWire, "views" | "settings" | "fileTree">>;
