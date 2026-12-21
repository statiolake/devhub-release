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

import type {
	EditorDecodingWire,
	EditorFileWriteWire,
	EditorNoticeWire,
	FileRef,
	EditorOpenWire,
	EditorPaneAnswerWire,
	EditorShowExtensionWire,
	EditorWindowWire,
	EditorOpensWire,
	EditorSearchRequestWire,
	QuickPickRequestWire,
	EditorStartWire,
	EditorKeybindingsWire,
	EditorLocalSettingsWire,
	EditorSettingsWire,
	EditorThemeWire,
	EditorFileTreeViewWire,
	EditorViewWire,
	ShellOutcomeWire,
	ShellRequestWire,
	EditorPathDoneWire,
	EditorTreeDoneWire,
	EditorTreeOpWire,
} from "../../ipc/contract.js";
import { posix } from "node:path";
import { DROPPED_FILES, droppedElsewhere } from "../../model/droppedPaths.js";
import { prepareDevhubFolder } from "../shell/devhubFolder.js";
import {
	FALLBACK_ENCODINGS,
	isTextEncoding,
} from "../../model/textEncoding.js";
import { failureText } from "../../model/wire.js";
import type { EditorCommandWire } from "../../ipc/extensionBroker.js";
import type {
	FileTreeCommandContextWire,
	FileTreeCommandsWire,
} from "../../ipc/extensionManifest.js";
import { isWithin } from "../../model/fileTreeCommands.js";
import { CHANNELS } from "../../ipc/contract.js";
import {
	isBrowserOpener,
	type BrowserOpener,
} from "../../model/fileOpeners.js";
import type { PublishedTheme } from "../../model/publishedTheme.js";
import { editorTheme } from "../../model/themes/monacoTheme.js";
import type { Theme } from "../../model/themes/theme.js";
import type { Runtime, ToolchainRuntime } from "../runtime/runtime.js";
import {
	EditorFiles,
	plainReason,
	type FileChange,
	type FilesAct,
	type FilesRuntime,
	type TreeRuntime,
} from "./files.js";
import { EditorOpens } from "./opens.js";
import { EditorPanes } from "./panes.js";
import { keptWindows } from "../../model/editorSession.js";
import { EditorSearch } from "./search.js";
import { EditorHotExit, hotExitBackup } from "./hotExit.js";
import { EditorSessions, sessionKey } from "./session.js";
import { ShellJobs } from "./shell.js";
import { resolvePathCandidates } from "../agent/conversation/pathLinks.js";
import {
	embedSignature,
	readEmbedFile,
} from "../agent/conversation/embedFiles.js";
import { isQuitting } from "../shell/lifecycle.js";
import { privacyRefusals } from "../shell/privacyRefusals.js";
import type { Notice } from "../shell/noticeBoard.js";
import type { RegionInstance } from "../shell/regionInstances.js";

export interface EditorWorkspace {
	readonly root: string;
	/** Which machine (`local`, `ssh:host`): sessions are kept by folder and machine. */
	readonly machine: string;
	/** The machine's runtime, the files' way there. */
	readonly runtime: Runtime;
	/**
	 * The attached container's name, as a buffer's breadcrumb shows it
	 * (`api`); absent when none is attached, and container files are then
	 * refused.
	 */
	readonly container?: string;
}

export interface EditorHostPorts {
	readonly userData: string;
	workspace(workspaceId: string): EditorWorkspace | undefined;
	/** The Workspace's machine, where `:machine` commands run. */
	runtime(workspaceId: string): Runtime | undefined;
	/**
	 * The Workspace's toolchain, where `:!` and its kin run: its container,
	 * else its machine (`toolchainFor`); refused when the container is not
	 * there.
	 */
	toolchain(workspaceId: string): Promise<ToolchainRuntime> | undefined;
	/** The Editor a request named (`regionInstances.ts`); an ended one is refused. */
	instance(id: unknown): EditorPage;
	/** Every Editor there is in the window. */
	editorPages(): readonly EditorPage[];
	/**
	 * Tell the window's document the Editor's theme: every Editor, and every
	 * page host (an extension page's views wear the Editor's).
	 */
	publishTheme(wire: EditorThemeWire): void;
	theme(): PublishedTheme | undefined;
	/** DevHub's monospace font (`[appearance] terminal_font_*`). */
	font(): {
		readonly family: string;
		readonly size: number;
		readonly lineHeight: number;
	};
	readClipboard(): Promise<string>;
	/** The key-binding table's part the Editor resolves, as the settings have it now. */
	keybindings(): EditorKeybindingsWire;
	/** Tell every Editor the table changed. */
	publishKeybindings(wire: EditorKeybindingsWire): void;
	/** Tell every Editor its settings' global layers changed. */
	publishSettings(wire: EditorSettingsWire): void;
	/**
	 * Run a command a key bound in an Editor names (`keyboard.ts`'
	 * `runCommand`, an extension's through the broker), for the Workspace
	 * whose Editor it is; rejects in its own words.
	 */
	runBoundCommand(
		workspaceId: string,
		command: string,
		args: readonly string[],
	): Promise<void>;
	/**
	 * A pane command of the Workspace's (`EditorBridge.runEditorPane`):
	 * settles once the tree has answered.
	 */
	runPane(
		workspaceId: string,
		words: readonly string[],
		byKey: boolean,
	): Promise<void>;
	/** The settings' layers main keeps: the extensions' declarations, the files' values and the run-time ones. */
	settings(): EditorSettingsWire;
	/** `:setglobal`, `:setlanguage` in a page: a run-time value (`null`: dropped), global or that language's, for every page. */
	setRunSetting(
		key: string,
		value: boolean | number | string | null,
		language: string | null,
	): void;
	/** `--persist`: written to the setting's file as the Settings window writes it (its language's section for a language). */
	persistSetting(
		key: string,
		value: boolean | number | string | null,
		language: string | null,
	): Promise<void>;
	/** The enabled Editor extensions' ex commands: a page defines one `:Name` each. */
	extensionCommands(): readonly EditorCommandWire[];
	/** A question in DevHub's quick pick (the file tree's): the row's index, the text, or -1. */
	ask(request: QuickPickRequestWire): Promise<number | string>;
	/**
	 * The tree asks `workspaceId`'s page about its windows: its page is to
	 * live until it has answered (`asking`).
	 */
	pageWanted(workspaceId: string): void;
	/** `workspaceId`'s page said its windows anew: the tree agrees with them. */
	windowsChanged(workspaceId: string): void;
	/** Say it in DevHub's notices (`NoticeBoard.report`). */
	report(notice: Notice): number;
	/** The fact `key` no longer holds (`NoticeBoard.resolve`). */
	resolve(key: string): void;
	/**
	 * A web page a server asked the Editor of `workspaceId` to show: the one
	 * link opener's (`AppController.openLink`), as a link clicked there.
	 */
	openLink(url: string, workspaceId: string): Promise<void>;
	/**
	 * The Editor's HTML file `path` in `workspaceId`'s built-in browser or
	 * the system browser (`AppController.openFileInBrowser`), refused for a
	 * Workspace on another machine.
	 */
	openFileInBrowser(
		workspaceId: string,
		path: string,
		where: BrowserOpener,
	): Promise<void>;
	/** Put a path of this Mac in the Trash (`shell.trashItem`): the file tree's trash. */
	trash(path: string): Promise<void>;
	/** Show a path of this Mac in Finder (`shell.showItemInFolder`). */
	revealInFinder(path: string): void;
	/** The enabled extensions' file tree entries (`command.fileTree`), in the configuration's order. */
	fileTreeEntries(): readonly FileTreeCommandsWire[];
	/**
	 * A file tree entry of `repository` chosen in `workspaceId`'s tree: its
	 * subcommand through the broker with the paths (`AppController`); an
	 * entry no enabled extension has is refused.
	 */
	runFileTreeEntry(
		workspaceId: string,
		repository: string,
		id: string,
		context: FileTreeCommandContextWire,
	): Promise<void>;
}

/** The theme DevHub publishes, as the `Theme` the role builders take. */
export function themeOfPublished(published: PublishedTheme): Theme {
	const c = published.colors;
	return {
		name: published.name,
		background: c.background,
		foreground: c.foreground,
		cursor: c.cursor,
		cursorText: c.cursorText,
		selectionBackground: c.selectionBackground,
		...(c.selectionForeground === undefined
			? {}
			: { selectionForeground: c.selectionForeground }),
		palette: c.ansi,
	};
}

/** One Editor in the window (`RegionInstance`), as this host keeps it. */
export type EditorPage = Pick<
	RegionInstance,
	"id" | "workspaceId" | "send" | "isDestroyed" | "once"
>;

/** A request of one Editor's: the Editor that asked. */
interface EditorRequest {
	readonly sender: EditorPage;
}

export class EditorHost {
	private readonly sessions: EditorSessions;
	private readonly shells = new ShellJobs();
	private readonly watched = new Set<number>();
	/**
	 * Each Editor's files, by its instance: the machine's, and
	 * its container files, read through the toolchain.
	 */
	private readonly files = new Map<number, PageFiles>();
	/** Each Editor's search (`search.ts`), by its instance. */
	private readonly searches = new Map<number, EditorSearch>();
	/** Each Workspace's modified buffers, as its page last told them. */
	private readonly modified = new Map<string, readonly string[]>();
	/** The pages whose going is followed (`followPage`). */
	private readonly followed = new Set<number>();
	/** Files main opens in a page, and the `--wait`s on them (`opens.ts`). */
	private readonly opens = new EditorOpens();
	/** The tree's asks about the pages' windows, and what each page said of them (`places.ts`). */
	private readonly panes = new EditorPanes((workspaceId, ask) => {
		for (const contents of this.ports.editorPages()) {
			if (contents.isDestroyed() || contents.workspaceId !== workspaceId)
				continue;
			contents.send(CHANNELS.editorPaneAsk, ask);
		}
	});
	/** Each `--wait` marker's machine, kept from its open: its Workspace may be gone by its end. */
	private readonly markerRuntimes = new Map<string, Runtime>();
	private readonly hotExit: EditorHotExit;
	/** Each Workspace's session key, as its page started: a closed Workspace is no longer in the model. */
	private readonly keys = new Map<string, string>();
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
	private readonly notices = new Map<string, Map<number, Notice>>();
	/** Each window's view as a discarded page went, by session key, for the page made again. */
	private readonly views = new Map<string, Kept>();

	constructor(private readonly ports: EditorHostPorts) {
		this.sessions = new EditorSessions(ports.userData);
		this.hotExit = new EditorHotExit(ports.userData);
	}

	/** Why `editor-sessions.json` or hot exit's files could not be read, said once at startup. */
	get refused(): string | undefined {
		const said = [this.sessions.refused, this.hotExit.refused].filter(
			(one) => one !== undefined,
		);
		return said.length === 0 ? undefined : said.join(" ");
	}

	install(
		handleAny: (
			channel: string,
			listener: (event: unknown, ...args: never[]) => unknown,
		) => void,
		listenAny: (
			channel: string,
			listener: (event: unknown, ...args: never[]) => void,
		) => void,
	): void {
		// Every request but the two every region shares names its Editor
		// first (`regionInstances.ts`): what was the asking page is it.
		const handle = (
			channel: string,
			listener: (event: EditorRequest, ...args: never[]) => unknown,
		): void => {
			handleAny(channel, (_event, id: unknown, ...args: never[]) =>
				listener({ sender: this.ports.instance(id) }, ...args),
			);
		};
		const listen = (
			channel: string,
			listener: (event: EditorRequest, ...args: never[]) => void,
		): void => {
			listenAny(channel, (_event, id: unknown, ...args: never[]) => {
				listener({ sender: this.ports.instance(id) }, ...args);
			});
		};
		handleAny(CHANNELS.getEditorTheme, () => this.themeWire() ?? null);
		handleAny(CHANNELS.getEditorKeybindings, () => this.ports.keybindings());
		handleAny(CHANNELS.getEditorSettings, () => this.ports.settings());
		listen(
			CHANNELS.setEditorSetting,
			(_event, key: unknown, value: unknown, language: unknown) => {
				this.ports.setRunSetting(
					settingKey(key),
					settingValue(value),
					settingLanguage(language),
				);
			},
		);
		handle(
			CHANNELS.persistEditorSetting,
			(_event, key: unknown, value: unknown, language: unknown) =>
				this.ports.persistSetting(
					settingKey(key),
					settingValue(value),
					settingLanguage(language),
				),
		);
		handle(
			CHANNELS.runBoundCommand,
			async (event, command: unknown, args: unknown) => {
				if (
					typeof command !== "string" ||
					!Array.isArray(args) ||
					!args.every((a) => typeof a === "string")
				)
					throw new Error("the Editor's command request is malformed");
				await this.ports.runBoundCommand(
					event.sender.workspaceId,
					command,
					args as string[],
				);
			},
		);
		handle(
			CHANNELS.runEditorPane,
			async (event, words: unknown, byKey: unknown) => {
				if (
					!Array.isArray(words) ||
					!words.every((word) => typeof word === "string") ||
					typeof byKey !== "boolean"
				)
					throw new Error("the Editor's pane command is malformed");
				await this.ports.runPane(
					event.sender.workspaceId,
					words as string[],
					byKey,
				);
			},
		);
		handleAny(CHANNELS.readClipboard, () => this.ports.readClipboard());
		handle(CHANNELS.getEditorStart, async (event): Promise<EditorStartWire> => {
			const workspace = this.workspaceOf(event.sender);
			const key = this.keyOf(event.sender);
			const session = this.sessions.get(key);
			const hotExit = this.hotExit.get(key);
			const kept = this.views.get(key);
			this.views.delete(key);
			return {
				workspace: event.sender.workspaceId,
				root: workspace.root,
				home: await workspace.runtime.home(),
				...(workspace.machine === "local"
					? {}
					: { remote: workspace.runtime.where.replace(/^ on /u, "") }),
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
		});
		handle(
			CHANNELS.runShell,
			async (
				event,
				id: unknown,
				requests: unknown,
			): Promise<ShellOutcomeWire> => {
				if (typeof id !== "number" || !Array.isArray(requests))
					throw new Error("the Editor's shell request is malformed");
				const wire = requests as ShellRequestWire[];
				for (const r of wire) {
					if (
						typeof r?.command !== "string" ||
						(r.stdin !== undefined && typeof r.stdin !== "string") ||
						(r.machine !== undefined && r.machine !== true) ||
						(r.paths !== undefined &&
							!(
								Array.isArray(r.paths) &&
								r.paths.every(
									(p) =>
										Number.isInteger(p?.start) &&
										Number.isInteger(p?.end) &&
										p.start >= 0 &&
										p.start <= p.end &&
										p.end <= r.command.length,
								)
							))
					)
						throw new Error("the Editor's shell request is malformed");
				}
				const workspace = this.workspaceOf(event.sender);
				const workspaceId = event.sender.workspaceId;
				const machine = this.ports.runtime(workspaceId);
				const toolchain = () =>
					this.ports.toolchain(workspaceId) ??
					Promise.reject(new Error("the Workspace is gone"));
				if (machine === undefined)
					return { error: "E: the Workspace's machine is not available" };
				const page = event.sender.id;
				if (!this.watched.has(page)) {
					this.watched.add(page);
					event.sender.once("destroyed", () => {
						this.watched.delete(page);
						this.shells.cancelPage(page);
					});
				}
				return this.shells.run(
					page,
					id,
					{ machine, toolchain },
					workspace.root,
					wire,
				);
			},
		);
		handle(CHANNELS.openEditorLink, async (event, url: unknown) => {
			if (typeof url !== "string")
				throw new Error("the Editor's link is not text");
			const workspaceId = event.sender.workspaceId;
			await this.ports.openLink(url, workspaceId);
		});
		// `open_in_builtin_browser` / `open_in_system_browser`: the page's
		// current file, which it found to be HTML.
		handle(
			CHANNELS.openEditorFileInBrowser,
			async (event, path: unknown, where: unknown) => {
				if (typeof path !== "string" || !isBrowserOpener(where))
					throw new Error(
						`${JSON.stringify([path, where])} is not a file and a browser to open it in`,
					);
				const workspaceId = event.sender.workspaceId;
				await this.ports.openFileInBrowser(workspaceId, path, where);
			},
		);
		// The Markdown preview's links and pictures, on the Workspace's
		// machine, through the conversation's own readers.
		handle(
			CHANNELS.resolveEditorPaths,
			(event, cwd: unknown, paths: unknown) => {
				if (
					!Array.isArray(paths) ||
					!paths.every((path): path is string => typeof path === "string")
				)
					throw new Error(`${JSON.stringify(paths)} is not a list of paths`);
				return resolvePathCandidates(
					this.workspaceOf(event.sender).runtime,
					absolute(cwd),
					paths,
				);
			},
		);
		handle(CHANNELS.readEditorEmbed, (event, path: unknown) =>
			readEmbedFile(this.workspaceOf(event.sender).runtime, path),
		);
		handle(CHANNELS.editorEmbedSignature, (event, path: unknown) =>
			embedSignature(this.workspaceOf(event.sender).runtime, path),
		);
		listen(CHANNELS.cancelShell, (event, id: unknown) => {
			if (typeof id === "number") this.shells.cancel(event.sender.id, id);
		});
		listen(CHANNELS.saveEditorSession, (event, session: unknown) => {
			if (typeof session !== "string")
				throw new Error("the Editor's session is not text");
			this.sessions.set(this.keyOf(event.sender), session);
		});
		listen(CHANNELS.backupEditorBuffer, (event, backup: unknown) => {
			this.hotExit.backup(this.keyOf(event.sender), hotExitBackup(backup));
		});
		listen(CHANNELS.discardEditorBackup, (event, number: unknown) => {
			if (typeof number !== "number" || !Number.isInteger(number))
				throw new Error("the Editor's buffer to discard is not a number");
			this.hotExit.discard(this.keyOf(event.sender), number);
		});
		listen(
			CHANNELS.editorFlushed,
			(event, views: unknown, settings: unknown, fileTree: unknown) => {
				if (!Array.isArray(views))
					throw new Error("the Editor's views are not a list");
				if (
					typeof settings !== "object" ||
					settings === null ||
					!Array.isArray((settings as { buffers?: unknown }).buffers) ||
					!Array.isArray((settings as { windows?: unknown }).windows)
				)
					throw new Error("the Editor's settings are not buffers and windows");
				this.flushedViews.set(event.sender.id, {
					views: views as EditorViewWire[],
					settings: settings as EditorLocalSettingsWire,
					fileTree: fileTreeView(fileTree),
				});
				const waiting = this.flushing.get(event.sender.id) ?? [];
				this.flushing.delete(event.sender.id);
				for (const done of waiting) done();
			},
		);
		handle(
			CHANNELS.readEditorFile,
			(
				event,
				file: unknown,
				decoding: unknown,
				large: unknown,
				atMost: unknown,
			) => {
				const ref = fileRef(file);
				return this.sideOf(event.sender, ref).read(
					ref.path,
					decodingOf(decoding),
					large === true,
					typeof atMost === "number" ? atMost : undefined,
				);
			},
		);
		handle(CHANNELS.writeEditorFile, (event, request: unknown) => {
			const { file, ...write } = writeRequest(request);
			return this.sideOf(event.sender, file).write({
				...write,
				path: file.path,
			});
		});
		handle(
			CHANNELS.getEditorContainer,
			(event) => this.workspaceOf(event.sender).container ?? null,
		);
		listen(CHANNELS.watchEditorFiles, (event, files: unknown) => {
			if (!Array.isArray(files))
				throw new Error("the Editor's followed files are not a list");
			const refs = files.map(fileRef);
			const page = this.filesOf(event.sender);
			page.machine.watch(
				refs.filter((ref) => ref.on === "machine").map((ref) => ref.path),
			);
			page.toolchain.watch(
				refs.filter((ref) => ref.on === "toolchain").map((ref) => ref.path),
			);
		});
		// The file tree (FT1): listings, create, rename, copy, delete, the open
		// directories followed, its questions and its place.
		handle(CHANNELS.listEditorDirectory, (event, path: unknown) =>
			this.filesOf(event.sender).machine.list(absolute(path)),
		);
		handle(
			CHANNELS.createEditorPath,
			(event, path: unknown, directory: unknown) => {
				if (typeof directory !== "boolean")
					throw new Error("the Editor's create does not say what it makes");
				return this.filesOf(event.sender).machine.create(
					absolute(path),
					directory,
				);
			},
		);
		handle(CHANNELS.renameEditorPath, (event, from: unknown, to: unknown) =>
			this.filesOf(event.sender).machine.rename(absolute(from), absolute(to)),
		);
		handle(CHANNELS.deleteEditorPath, (event, path: unknown) =>
			this.filesOf(event.sender).machine.remove(absolute(path)),
		);
		handle(CHANNELS.editorTreeOp, (event, op: unknown) =>
			this.filesOf(event.sender).machine.treeOp(treeOpRequest(op)),
		);
		handle(CHANNELS.revealEditorPath, (event, path: unknown) => {
			const workspace = this.workspaceOf(event.sender);
			if (workspace.machine !== "local")
				return {
					kind: "failed",
					reason: `このワークスペースは ${workspace.machine.replace(/^ssh:/u, "")} にあるため、Finder では表示できません`,
				} satisfies EditorPathDoneWire;
			this.ports.revealInFinder(absolute(path));
			return { kind: "done" } satisfies EditorPathDoneWire;
		});
		handle(CHANNELS.editorFileTreeEntries, (event) => {
			this.workspaceOf(event.sender);
			return this.ports.fileTreeEntries();
		});
		handle(
			CHANNELS.runEditorFileTreeEntry,
			async (
				event,
				repository: unknown,
				id: unknown,
				root: unknown,
				paths: unknown,
			) => {
				if (typeof repository !== "string" || typeof id !== "string")
					throw new Error("the file tree's entry names no extension command");
				if (!Array.isArray(paths) || paths.length === 0)
					throw new Error("the file tree's entry has no paths");
				const under = absolute(root);
				const chosen = paths.map(absolute);
				const away = chosen.find((one) => !isWithin(one, under));
				if (away !== undefined)
					throw new Error(`${away} はツリーのルート (${under}) の外にあります`);
				this.workspaceOf(event.sender);
				await this.ports.runFileTreeEntry(
					event.sender.workspaceId,
					repository,
					id,
					{ fileTree: { root: under, paths: chosen } },
				);
				return null;
			},
		);
		listen(CHANNELS.watchEditorDirectories, (event, paths: unknown) => {
			if (!Array.isArray(paths))
				throw new Error("the Editor's followed directories are not a list");
			this.filesOf(event.sender).machine.watchDirectories(paths.map(absolute));
		});
		handle(CHANNELS.askEditor, (event, request: unknown) => {
			this.workspaceOf(event.sender);
			return this.ports.ask(askRequest(request));
		});
		listen(CHANNELS.searchEditorFiles, (event, request: unknown) => {
			this.searchOf(event.sender).start(searchRequest(request));
		});
		listen(CHANNELS.cancelEditorSearch, (event, id: unknown) => {
			if (typeof id === "number")
				this.searches.get(event.sender.id)?.cancel(id);
		});
		// The page's errors and warnings that are not one page's: DevHub's
		// notices, the document's facts under one key for every page
		// (`noticeKey`), their buttons run back in a page that said them.
		listen(CHANNELS.editorNotice, (event, notice: unknown) => {
			const said = editorNotice(notice);
			const contents = event.sender;
			this.workspaceOf(contents);
			this.followPage(contents);
			const key = said.key;
			const handle = said.handle;
			const actions =
				handle === undefined
					? []
					: (said.actions ?? []).map((label, index) => ({
							label,
							run: () => {
								if (contents.isDestroyed())
									throw new Error("the Editor page is gone");
								contents.send(CHANNELS.editorNoticeAction, {
									handle,
									index,
								});
							},
						}));
			const told: Notice = {
				summary: said.summary,
				...(said.detail === undefined ? {} : { detail: said.detail }),
				...(said.technical === undefined ? {} : { technical: said.technical }),
				...(said.level === undefined ? {} : { level: said.level }),
				...(actions.length === 0 ? {} : { actions }),
			};
			if (key === undefined) {
				this.ports.report(told);
				return;
			}
			const onBoard = noticeKey(key);
			const holders = this.notices.get(onBoard) ?? new Map<number, Notice>();
			this.notices.set(onBoard, holders);
			holders.set(contents.id, { key: onBoard, ...told });
			this.ports.report({ key: onBoard, ...told });
		});
		listen(CHANNELS.resolveEditorNotice, (event, key: unknown) => {
			if (typeof key !== "string")
				throw new Error("the Editor's resolved notice has no key");
			this.letGo(event.sender.id, noticeKey(key));
		});
		listen(CHANNELS.editorModified, (event, names: unknown) => {
			if (
				!Array.isArray(names) ||
				names.some((name) => typeof name !== "string")
			)
				throw new Error("the Editor's modified buffers are not names");
			const workspaceId = event.sender.workspaceId;
			this.followPage(event.sender);
			if (names.length === 0) this.modified.delete(workspaceId);
			else this.modified.set(workspaceId, names as string[]);
		});
		handle(CHANNELS.takeEditorOpens, (event): EditorOpensWire => {
			const workspaceId = event.sender.workspaceId;
			this.followPage(event.sender);
			return this.opens.take(workspaceId);
		});
		listen(CHANNELS.editorWindows, (event, windows: unknown) => {
			const workspaceId = event.sender.workspaceId;
			this.followPage(event.sender);
			this.panes.report(workspaceId, windowsWire(windows));
			this.ports.windowsChanged(workspaceId);
		});
		handle(CHANNELS.takeEditorPaneAsks, (event) => {
			this.followPage(event.sender);
			return this.panes.take(event.sender.workspaceId);
		});
		listen(CHANNELS.answerEditorPane, (event, id: unknown, answer: unknown) => {
			if (typeof id !== "number")
				throw new Error("the Editor's place answer names no ask");
			this.panes.answer(event.sender.workspaceId, id, paneAnswer(answer));
		});
		listen(CHANNELS.editorClosed, (event, path: unknown) => {
			const workspaceId = event.sender.workspaceId;
			this.removeMarkers(this.opens.closed(workspaceId, absolute(path)));
		});
	}

	/**
	 * Open `open.path` in `workspaceId`'s Editor (`opens.ts`): sent to its
	 * page if it is ready, else held for it. Whoever asks shows the page's
	 * tab; this only hands the file over. `waitMarkerPath`: removed on the
	 * Workspace's machine once the page says the file is closed.
	 */
	open(
		workspaceId: string,
		open: EditorOpenWire,
		waitMarkerPath?: string,
	): void {
		if (waitMarkerPath !== undefined) {
			const workspace = this.ports.workspace(workspaceId);
			if (workspace === undefined)
				throw new Error(`the workspace ${workspaceId} is no longer open`);
			this.markerRuntimes.set(waitMarkerPath, workspace.runtime);
		}
		if (!this.opens.open(workspaceId, open, waitMarkerPath)) return;
		for (const contents of this.ports.editorPages()) {
			if (contents.isDestroyed()) continue;
			if (contents.workspaceId !== workspaceId) continue;
			contents.send(CHANNELS.editorOpen, open);
		}
	}

	/**
	 * The Workspace's Editor windows (`main/pane/editorPages.ts`): as
	 * its page last said them, else as its kept session has them, before
	 * any page of this run has started.
	 */
	windows(workspaceId: string): readonly EditorWindowWire[] {
		const said = this.panes.windows(workspaceId);
		if (said !== undefined) return said;
		const workspace = this.ports.workspace(workspaceId);
		if (workspace === undefined) return [];
		const key = sessionKey(workspace.machine, workspace.root);
		return keptWindows(
			this.sessions.get(key),
			workspace.root,
			new Set(this.hotExit.get(key).map((one) => one.number)),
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
		workspaceId: string,
		paths: readonly string[],
	): Promise<EditorTreeDoneWire> {
		const workspace = this.ports.workspace(workspaceId);
		if (workspace === undefined)
			throw new Error(`the workspace ${workspaceId} is no longer open`);
		const refused = (reason: string): EditorTreeDoneWire => ({
			done: [],
			failed: paths.map((path) => ({ path, reason })),
		});
		if (workspace.machine !== "local")
			return refused(
				droppedElsewhere(workspace.runtime.where.replace(/^ on /u, "")),
			);
		const folder = posix.join(workspace.root, DROPPED_FILES);
		try {
			prepareDevhubFolder(workspace.root);
			await workspace.runtime.makeDirectory(folder);
		} catch (error: unknown) {
			privacyRefusals.saw("drop", error, folder);
			return refused(
				`${DROPPED_FILES} を作れません: ${plainReason(failureText(error))}`,
			);
		}
		const files = new EditorFiles<TreeRuntime>(
			() => Promise.resolve(workspace.runtime),
			{
				local: true,
				pollMs: workspace.runtime.cadence.repositoryPollMs,
				onChange: () => undefined,
				accessFailed: (_act, failure, path) => {
					privacyRefusals.saw("drop", failure, path);
				},
			},
		);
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
	asking(workspaceId: string): boolean {
		return this.panes.asking(workspaceId);
	}

	/**
	 * A window for a new place of the tree (`MakeRequest.editor`): made by
	 * the Workspace's page, made for it if it has none. Its subject id.
	 */
	async openWindow(
		workspaceId: string,
		request: {
			readonly buffer?: number | "new" | "files";
			readonly from?: string;
			readonly file?: {
				readonly path: string;
				readonly line?: number;
				readonly column?: number;
			};
		},
	): Promise<string> {
		const answered = this.panes.ask(workspaceId, {
			kind: "open",
			...request,
		});
		this.ports.pageWanted(workspaceId);
		const answer = await answered;
		if ("error" in answer) throw new Error(answer.error);
		if (!("window" in answer))
			throw new Error("the Editor answered an open with no window");
		return answer.window;
	}

	/** Windows whose places the tree closed: the page lets them go. */
	async closeWindows(
		workspaceId: string,
		windows: readonly string[],
		force: boolean,
	): Promise<void> {
		const answered = this.panes.ask(workspaceId, {
			kind: "close",
			windows,
			force,
		});
		this.ports.pageWanted(workspaceId);
		const answer = await answered;
		if ("error" in answer) throw new Error(answer.error);
	}

	/**
	 * An extension's info or log (the command line) in `workspaceId`'s
	 * Editor pages, once ready.
	 */
	showExtension(
		workspaceId: string,
		extension: string,
		what: EditorShowExtensionWire["what"],
	): void {
		let sent = false;
		for (const contents of this.ports.editorPages()) {
			if (contents.isDestroyed()) continue;
			if (contents.workspaceId !== workspaceId) continue;
			contents.send(CHANNELS.editorShowExtension, { extension, what });
			sent = true;
		}
		if (!sent) {
			throw new Error(
				`the Editor of this Workspace is not ready to show ${extension}'s ${what}; try again`,
			);
		}
	}

	/**
	 * `toggle_markdown_preview` in `workspaceId`'s Editor pages, once
	 * ready: the page opens or closes its preview window.
	 */
	toggleMarkdownPreview(workspaceId: string): void {
		let sent = false;
		for (const contents of this.ports.editorPages()) {
			if (contents.isDestroyed()) continue;
			if (contents.workspaceId !== workspaceId) continue;
			contents.send(CHANNELS.editorToggleMarkdownPreview);
			sent = true;
		}
		if (!sent) {
			throw new Error(
				"the Editor of this Workspace is not ready to show the Markdown preview; try again",
			);
		}
	}

	/**
	 * `open_in_builtin_browser` / `open_in_system_browser` in
	 * `workspaceId`'s Editor pages: each opens its current file, an HTML
	 * one, through `openEditorFileInBrowser`, or says why not.
	 */
	openInBrowser(workspaceId: string, where: BrowserOpener): void {
		let sent = false;
		for (const contents of this.ports.editorPages()) {
			if (contents.isDestroyed()) continue;
			if (contents.workspaceId !== workspaceId) continue;
			contents.send(CHANNELS.editorOpenInBrowser, where);
			sent = true;
		}
		if (!sent) {
			throw new Error(
				"このワークスペースのエディタが開いていないため、開くファイルがありません。",
			);
		}
	}

	private removeMarkers(markers: readonly string[]): void {
		for (const marker of markers) {
			const runtime = this.markerRuntimes.get(marker);
			this.markerRuntimes.delete(marker);
			runtime?.removeTree(marker).catch((error: unknown) => {
				console.error(
					`[devhub] the --wait marker ${marker} could not be removed`,
					error,
				);
			});
		}
	}

	/**
	 * The theme or the font changed: tell every Editor page, and every right
	 * area (an extension page's views wear the Editor's).
	 */
	/** The key-binding table changed: every Editor is told. */
	publishKeybindings(): void {
		this.ports.publishKeybindings(this.ports.keybindings());
	}

	/** The settings' global layers changed (the file, a `:setglobal`): every Editor is told. */
	publishSettings(): void {
		this.ports.publishSettings(this.ports.settings());
	}

	publishTheme(): void {
		const wire = this.themeWire();
		if (wire === undefined) return;
		this.ports.publishTheme(wire);
	}

	/**
	 * The Workspace's modified buffers, by name (`docs/editor.md` "Closing
	 * with unsaved buffers"): what its close asks about.
	 */
	unsaved(workspaceId: string): readonly string[] {
		return this.modified.get(workspaceId) ?? [];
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
	private flushPage(contents: EditorPage, ms: number): Promise<boolean> {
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
			contents.send(CHANNELS.flushEditor);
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
	async retire(workspaceId: string, ms = RETIRE_FLUSH_MS): Promise<boolean> {
		const contents = this.ports
			.editorPages()
			.find((one) => !one.isDestroyed() && one.workspaceId === workspaceId);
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
	discarding(workspaceId: string): void {
		for (const one of this.ports.editorPages()) {
			if (one.isDestroyed() || one.workspaceId !== workspaceId) continue;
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
	 * The Workspace was closed, its modified buffers asked about in its
	 * close's question (`docs/editor.md` "Closing with unsaved buffers"):
	 * hot exit keeps nothing of them.
	 */
	workspaceClosed(workspaceId: string): void {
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

	/** The asking page's Workspace's session key, kept for `workspaceClosed`. */
	private keyOf(contents: EditorPage): string {
		const workspaceId = contents.workspaceId;
		const workspace = this.workspaceOf(contents);
		const key = sessionKey(workspace.machine, workspace.root);
		this.keys.set(workspaceId, key);
		return key;
	}

	private themeWire(): EditorThemeWire | undefined {
		const published = this.ports.theme();
		if (published === undefined) return undefined;
		const font = this.ports.font();
		return {
			theme: editorTheme(themeOfPublished(published)),
			fontFamily: font.family,
			fontSize: font.size,
			lineHeight: font.lineHeight,
		};
	}

	/** The side of the page's files `file` is on. */
	private sideOf(
		contents: EditorPage,
		file: FileRef,
	): EditorFiles<FilesRuntime> {
		const page = this.filesOf(contents);
		return file.on === "machine" ? page.machine : page.toolchain;
	}

	/**
	 * The page's files, made at its first ask and closed when it goes. Its
	 * container files are read, written and polled through the Workspace's
	 * toolchain (`containerFiles`).
	 */
	private filesOf(contents: EditorPage): PageFiles {
		const kept = this.files.get(contents.id);
		if (kept !== undefined) return kept;
		const workspace = this.workspaceOf(contents);
		const workspaceId = contents.workspaceId;
		this.followPage(contents);
		const changed = (on: FileRef["on"]) => (change: FileChange) => {
			if (!contents.isDestroyed())
				contents.send(CHANNELS.editorFileChanged, {
					file: { on, path: change.path },
					read: change.read,
				});
		};
		const pollMs = workspace.runtime.cadence.repositoryPollMs;
		const machine = workspace.runtime;
		const files: PageFiles = {
			machine: new EditorFiles<TreeRuntime>(() => Promise.resolve(machine), {
				local: workspace.machine === "local",
				pollMs,
				onChange: changed("machine"),
				onListing: (change) => {
					if (!contents.isDestroyed())
						contents.send(CHANNELS.editorDirectoryChanged, change);
				},
				// The Trash is this Mac's: a Workspace elsewhere has none to offer.
				// So are macOS's privacy settings (`privacyRefusals.ts`).
				...(workspace.machine === "local"
					? {
							trash: (path: string) => this.ports.trash(path),
							accessFailed: (act: FilesAct, failure: unknown, path: string) => {
								privacyRefusals.saw(
									act === "file" ? "editor" : "file_tree",
									failure,
									path,
								);
							},
						}
					: {}),
			}),
			toolchain: new EditorFiles<FilesRuntime>(
				() => containerFiles(this.ports, workspaceId),
				{ local: false, pollMs, onChange: changed("toolchain") },
			),
		};
		this.files.set(contents.id, files);
		return files;
	}

	/** The page's search, made at its first ask and closed when it goes. */
	private searchOf(contents: EditorPage): EditorSearch {
		const kept = this.searches.get(contents.id);
		if (kept !== undefined) return kept;
		const workspace = this.workspaceOf(contents);
		this.followPage(contents);
		const search = new EditorSearch(
			workspace.runtime,
			workspace.root,
			(search) => {
				if (!contents.isDestroyed())
					contents.send(CHANNELS.editorSearchEvent, search);
			},
		);
		this.searches.set(contents.id, search);
		return search;
	}

	/**
	 * When the page goes (its Workspace closed, its view ended), its files
	 * are closed and its modified buffers forgotten: once, for whichever ask
	 * came first.
	 */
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

	private followPage(contents: EditorPage): void {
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

	private workspaceOf(contents: EditorPage): EditorWorkspace {
		const workspaceId = contents.workspaceId;
		const workspace = this.ports.workspace(workspaceId);
		if (workspace === undefined)
			throw new Error(`the workspace ${workspaceId} is no longer open`);
		return workspace;
	}
}

/** A page's windows as it said them; a malformed list is the page's fault, said. */
function windowsWire(windows: unknown): readonly EditorWindowWire[] {
	if (
		!Array.isArray(windows) ||
		!windows.every(
			(one: unknown) =>
				typeof one === "object" &&
				one !== null &&
				typeof (one as EditorWindowWire).id === "string" &&
				typeof (one as EditorWindowWire).label === "string" &&
				Number.isInteger((one as EditorWindowWire).buffer) &&
				((one as EditorWindowWire).modified === undefined ||
					(one as EditorWindowWire).modified === true) &&
				contextWire((one as EditorWindowWire).context) &&
				((one as EditorWindowWire).files === undefined ||
					(one as EditorWindowWire).files === true),
		)
	)
		throw new Error("the Editor's windows are not windows");
	return windows as EditorWindowWire[];
}

/** A window's context as the page may say it: absent, or a folder and whether it is the container's. */
function contextWire(context: unknown): boolean {
	if (context === undefined) return true;
	if (typeof context !== "object" || context === null) return false;
	const { container, cwd } = context as { container?: unknown; cwd?: unknown };
	return (
		typeof cwd === "string" &&
		cwd.startsWith("/") &&
		(container === undefined || container === true)
	);
}

function paneAnswer(answer: unknown): EditorPaneAnswerWire {
	if (typeof answer === "object" && answer !== null) {
		const one = answer as Record<string, unknown>;
		if (typeof one["window"] === "string") return { window: one["window"] };
		if (one["done"] === true) return { done: true };
		if (typeof one["error"] === "string") return { error: one["error"] };
	}
	throw new Error("the Editor's place answer is malformed");
}

/** How long a page about to be discarded has to send its buffers. */
export const RETIRE_FLUSH_MS = 5_000;

/** What a container file is refused with when no container is attached. */
export const NO_CONTAINER = "this Workspace has no container";

/**
 * The Workspace's container's toolchain, where its container files are
 * read: asked for at each look, since a rebuilt container is another
 * toolchain, or why there is none. Without a container the toolchain is
 * the machine, and `container:/etc/hosts` is not the machine's
 * `/etc/hosts`: refused.
 */
export async function containerFiles(
	ports: Pick<EditorHostPorts, "workspace" | "toolchain">,
	workspaceId: string | undefined,
): Promise<FilesRuntime> {
	const workspace =
		workspaceId === undefined ? undefined : ports.workspace(workspaceId);
	if (workspaceId === undefined || workspace === undefined)
		throw new Error("the Workspace is gone");
	if (workspace.container === undefined) throw new Error(NO_CONTAINER);
	const toolchain = ports.toolchain(workspaceId);
	if (toolchain === undefined) throw new Error("the Workspace is gone");
	return toolchain;
}

/** Both sides of an Editor page's files. */
interface PageFiles {
	readonly machine: EditorFiles<TreeRuntime>;
	readonly toolchain: EditorFiles<FilesRuntime>;
}

/** A file the page named: a side and an absolute path on it. */
function fileRef(file: unknown): FileRef {
	const f = file as Partial<FileRef> | null;
	if (
		typeof f !== "object" ||
		f === null ||
		(f.on !== "machine" && f.on !== "toolchain")
	)
		throw new Error(`${JSON.stringify(file)} is not a file of the Workspace`);
	return { on: f.on, path: absolute(f.path) };
}

/** A path the page sent: absolute (on the machine, or in the container for a container file). */
function absolute(path: unknown): string {
	if (typeof path !== "string" || !path.startsWith("/"))
		throw new Error(`${JSON.stringify(path)} is not an absolute path`);
	return path;
}

/** A list of absolute paths the page sent. */
function absolutes(paths: unknown): string[] {
	if (!Array.isArray(paths)) throw new Error("the paths are not a list");
	return paths.map(absolute);
}

/** The file tree's operation, as the page sent it; anything else is refused. */
export function treeOpRequest(op: unknown): EditorTreeOpWire {
	const r = op as Record<string, unknown> | null;
	if (typeof r !== "object" || r === null)
		throw new Error("the file tree's operation is not one");
	const root = absolute(r["root"]);
	switch (r["kind"]) {
		case "create":
			if (typeof r["directory"] !== "boolean")
				throw new Error("the file tree's create does not say what it makes");
			return {
				kind: "create",
				root,
				path: absolute(r["path"]),
				directory: r["directory"],
			};
		case "rename":
			return {
				kind: "rename",
				root,
				from: absolute(r["from"]),
				to: absolute(r["to"]),
			};
		case "transfer": {
			const way = r["way"];
			if (way !== "move" && way !== "copy")
				throw new Error(
					"the file tree's transfer is neither a move nor a copy",
				);
			const outside = r["outside"] === true;
			if (outside && way !== "copy")
				throw new Error("files from outside the tree are only copied in");
			return {
				kind: "transfer",
				root,
				way,
				paths: absolutes(r["paths"]),
				folder: absolute(r["folder"]),
				...(outside ? { outside: true as const } : {}),
			};
		}
		case "trash":
			return { kind: "trash", root, paths: absolutes(r["paths"]) };
		default:
			throw new Error("the file tree's operation is not one");
	}
}

function searchRequest(request: unknown): EditorSearchRequestWire {
	const r = request as Partial<EditorSearchRequestWire> | null;
	if (typeof r !== "object" || r === null || typeof r.id !== "number")
		throw new Error("the Editor's search is not a search");
	if (r.kind === "files") return { id: r.id, kind: "files" };
	if (
		r.kind === "grep" &&
		typeof r.pattern === "string" &&
		(r.glob === undefined || typeof r.glob === "string")
	)
		return {
			id: r.id,
			kind: "grep",
			pattern: r.pattern,
			...(r.glob === undefined ? {} : { glob: r.glob }),
		};
	throw new Error("the Editor's search is not a search");
}

function decodingOf(decoding: unknown): EditorDecodingWire {
	const d = decoding as Partial<EditorDecodingWire> | null;
	if (
		typeof d !== "object" ||
		d === null ||
		!(FALLBACK_ENCODINGS as readonly unknown[]).includes(d.fallback) ||
		(d.encoding !== undefined && !isTextEncoding(d.encoding))
	)
		throw new Error("the Editor's read does not say how to decode it");
	return {
		fallback: d.fallback!,
		...(d.encoding === undefined ? {} : { encoding: d.encoding }),
	};
}

function writeRequest(request: unknown): EditorFileWriteWire {
	const r = request as Partial<EditorFileWriteWire> | null;
	if (
		typeof r !== "object" ||
		r === null ||
		typeof r.text !== "string" ||
		typeof r.bom !== "boolean" ||
		!isTextEncoding(r.encoding) ||
		typeof r.force !== "boolean" ||
		(r.hash !== null && typeof r.hash !== "string")
	)
		throw new Error("the Editor's write is not a write");
	return {
		file: fileRef(r.file),
		text: r.text,
		encoding: r.encoding,
		bom: r.bom,
		hash: r.hash,
		force: r.force,
	};
}

/** The file tree's question, as the quick pick takes it; anything else is refused. */
export function askRequest(request: unknown): QuickPickRequestWire {
	const r = request as Partial<QuickPickRequestWire> | null;
	const text = (value: unknown): value is string => typeof value === "string";
	if (
		typeof r !== "object" ||
		r === null ||
		!text(r.title) ||
		!text(r.question) ||
		!Array.isArray(r.rows) ||
		r.rows.some(
			(row) =>
				typeof row !== "object" ||
				row === null ||
				!text(row.label) ||
				(row.detail !== undefined && !text(row.detail)) ||
				(row.english !== undefined && !text(row.english)) ||
				(row.unavailable !== undefined && !text(row.unavailable)),
		) ||
		(r.input !== undefined &&
			(typeof r.input !== "object" ||
				r.input === null ||
				!text(r.input.default) ||
				(r.input.problem !== undefined && !text(r.input.problem))))
	)
		throw new Error("the Editor's question is not a quick pick");
	return {
		title: r.title,
		question: r.question,
		rows: r.rows.map((row) => ({
			label: row.label,
			...(row.detail === undefined ? {} : { detail: row.detail }),
			...(row.english === undefined ? {} : { english: row.english }),
			...(row.unavailable === undefined
				? {}
				: { unavailable: row.unavailable }),
		})),
		...(r.input === undefined
			? {}
			: {
					input: {
						default: r.input.default,
						...(r.input.problem === undefined
							? {}
							: { problem: r.input.problem }),
					},
				}),
	};
}

/**
 * A notice key as the board keeps it: the document's fact
 * (`EditorNoticeWire.key`), under the Editor alone. A page's own facts are
 * its page notices, never the board's.
 */
function noticeKey(key: string): string {
	return `editor:${key}`;
}

/** What the page sent as a notice, checked. */
export function editorNotice(value: unknown): EditorNoticeWire {
	const v = value as Partial<Record<keyof EditorNoticeWire, unknown>> | null;
	if (
		typeof v !== "object" ||
		v === null ||
		typeof v.summary !== "string" ||
		(v.key !== undefined && typeof v.key !== "string") ||
		(v.detail !== undefined && typeof v.detail !== "string") ||
		(v.technical !== undefined && typeof v.technical !== "string") ||
		(v.handle !== undefined && typeof v.handle !== "string") ||
		(v.level !== undefined && v.level !== "info") ||
		(v.actions !== undefined &&
			(!Array.isArray(v.actions) ||
				v.actions.some((one) => typeof one !== "string")))
	)
		throw new Error("the Editor's notice is not one");
	if (v.actions !== undefined && v.actions.length > 0 && v.handle === undefined)
		throw new Error("an Editor notice with buttons has no handle");
	return {
		summary: v.summary,
		...(v.key === undefined ? {} : { key: v.key }),
		...(v.detail === undefined ? {} : { detail: v.detail }),
		...(v.technical === undefined ? {} : { technical: v.technical }),
		...(v.actions === undefined
			? {}
			: { actions: v.actions as readonly string[] }),
		...(v.handle === undefined ? {} : { handle: v.handle }),
		...(v.level === undefined ? {} : { level: v.level }),
	};
}

/** What a discarded page keeps for the page made again: each window's view, the buffers' and windows' settings. */
interface Kept {
	readonly views: readonly EditorViewWire[];
	readonly settings: EditorLocalSettingsWire;
	readonly fileTree: EditorFileTreeViewWire;
}

/** The file tree a page sent with its flush (`editorFlushed`), read. */
export function fileTreeView(value: unknown): EditorFileTreeViewWire {
	const one = value as Partial<Record<keyof EditorFileTreeViewWire, unknown>>;
	if (
		typeof value !== "object" ||
		value === null ||
		typeof one.root !== "string" ||
		!Array.isArray(one.expanded) ||
		!one.expanded.every((path) => typeof path === "string") ||
		(one.cursor !== undefined && typeof one.cursor !== "string") ||
		typeof one.scrollTop !== "number" ||
		!Number.isFinite(one.scrollTop)
	)
		throw new Error(
			"the Editor's file tree is not a root, folders and a scroll",
		);
	return {
		root: one.root,
		expanded: one.expanded as string[],
		...(one.cursor === undefined ? {} : { cursor: one.cursor }),
		scrollTop: one.scrollTop,
	};
}

function settingKey(key: unknown): string {
	if (typeof key !== "string")
		throw new Error("a setting's key is not a string");
	return key;
}

function settingLanguage(language: unknown): string | null {
	if (language !== null && typeof language !== "string")
		throw new Error("a setting's language is not a string");
	return language;
}

function settingValue(value: unknown): boolean | number | string | null {
	if (
		value === null ||
		typeof value === "boolean" ||
		typeof value === "number" ||
		typeof value === "string"
	)
		return value;
	throw new Error(
		`a setting's value is not a scalar: ${JSON.stringify(value)}`,
	);
}
