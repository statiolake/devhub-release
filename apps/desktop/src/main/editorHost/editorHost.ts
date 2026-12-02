/**
 * Main's half of the Editor page (`editor.html#<workspace id>`,
 * `docs/editor.md` "The page"): where it starts (the Workspace's folder and
 * its kept session, `session.ts`), its theme (`model/themes/monacoTheme.ts`,
 * told again on every change), and the system clipboard. Each request is
 * answered for the page that asks, by its Workspace.
 *
 * Its files (`files.ts`): read, written and followed on the Workspace's
 * `Runtime`, one `EditorFiles` per page, closed with it. The page tells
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
	EditorFileWriteWire,
	EditorOpenWire,
	EditorShowExtensionWire,
	EditorOpensWire,
	EditorSearchRequestWire,
	EditorTreeWire,
	QuickPickRequestWire,
	EditorStartWire,
	EditorThemeWire,
	OpenTerminalOutcomeWire,
	ShellOutcomeWire,
	ShellRequestWire,
} from "../../ipc/contract.js";
import type { EditorCommandWire } from "../../ipc/extensionBroker.js";
import { CHANNELS } from "../../ipc/contract.js";
import type { PublishedTheme } from "../../model/publishedTheme.js";
import { editorTheme } from "../../model/themes/monacoTheme.js";
import type { Theme } from "../../model/themes/theme.js";
import type { Runtime, ToolchainRuntime } from "../runtime/runtime.js";
import { EditorFiles } from "./files.js";
import { EditorOpens } from "./opens.js";
import { EditorSearch } from "./search.js";
import { EditorHotExit, hotExitBackup } from "./hotExit.js";
import { EditorSessions, sessionKey } from "./session.js";
import { ShellJobs } from "./shell.js";
import { PortFailure } from "../terminal/ports.js";

export interface EditorWorkspace {
	readonly root: string;
	/** Which machine (`local`, `ssh:host`): sessions are kept by folder and machine. */
	readonly machine: string;
	/** The machine's runtime, the files' way there. */
	readonly runtime: Runtime;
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
	/** Which Workspace's Editor page this is, if it is one. */
	editorOf(contents: Electron.WebContents): string | undefined;
	/** Every Editor page there is, to tell the theme. */
	editorPages(): readonly Electron.WebContents[];
	/** Every right area's page (`side.html`): their extension pages' views wear the Editor's theme. */
	sidePages(): readonly Electron.WebContents[];
	theme(): PublishedTheme | undefined;
	/** DevHub's monospace font (`[appearance] terminal_font_*`). */
	font(): { readonly family: string; readonly size: number };
	readClipboard(): string;
	/** `[editor.options]`, as the settings have it now. */
	options(): Readonly<Record<string, boolean | number | string>>;
	/** The enabled Editor extensions' ex commands (XT5, decision 15): a page defines one `:Name` each. */
	extensionCommands(): readonly EditorCommandWire[];
	/** A question in DevHub's quick pick (the file tree's): the row's index, the text, or -1. */
	ask(request: QuickPickRequestWire): Promise<number | string>;
	/**
	 * `:terminal`: a window of the Workspace's terminal in its container.
	 * Rejects, in the error's own words, when it cannot (no container).
	 */
	openContainerTerminal(workspaceId: string): Promise<void>;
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

export class EditorHost {
	private readonly sessions: EditorSessions;
	private readonly shells = new ShellJobs();
	private readonly watched = new Set<number>();
	/** Each Editor page's files, by its web contents' id. */
	private readonly files = new Map<number, EditorFiles>();
	/** Each Editor page's search (`search.ts`), by its web contents' id. */
	private readonly searches = new Map<number, EditorSearch>();
	/** Each Workspace's modified buffers, as its page last told them. */
	private readonly modified = new Map<string, readonly string[]>();
	/** The pages whose going is followed (`followPage`). */
	private readonly followed = new Set<number>();
	/** Files main opens in a page, and the `--wait`s on them (`opens.ts`). */
	private readonly opens = new EditorOpens();
	/** Each `--wait` marker's machine, kept from its open: its Workspace may be gone by its end. */
	private readonly markerRuntimes = new Map<string, Runtime>();
	private readonly hotExit: EditorHotExit;
	/** Each Workspace's session key, as its page started: a closed Workspace is no longer in the model. */
	private readonly keys = new Map<string, string>();
	/** The pages asked to flush (`flushPages`), by their web contents' id. */
	private readonly flushing = new Map<number, () => void>();
	/** Quitting (`flushPages`): nothing is dropped any more. */
	private quitting = false;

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
		handle: (
			channel: string,
			listener: (
				event: Electron.IpcMainInvokeEvent,
				...args: never[]
			) => unknown,
		) => void,
		listen: (
			channel: string,
			listener: (event: Electron.IpcMainEvent, ...args: never[]) => void,
		) => void,
	): void {
		handle(CHANNELS.getEditorStart, async (event): Promise<EditorStartWire> => {
			const workspace = this.workspaceOf(event.sender);
			const key = this.keyOf(event.sender);
			const session = this.sessions.get(key);
			const hotExit = this.hotExit.get(key);
			const tree = this.sessions.tree(key);
			return {
				root: workspace.root,
				home: await workspace.runtime.home(),
				options: this.ports.options(),
				commands: this.ports.extensionCommands(),
				...(session === undefined ? {} : { session }),
				...(hotExit.length === 0 ? {} : { hotExit }),
				...(tree === undefined ? {} : { tree }),
			};
		});
		handle(CHANNELS.getEditorTheme, () => this.themeWire() ?? null);
		handle(CHANNELS.readClipboard, () => this.ports.readClipboard());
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
				const workspaceId = this.ports.editorOf(event.sender);
				const machine =
					workspaceId === undefined
						? undefined
						: this.ports.runtime(workspaceId);
				const toolchain =
					workspaceId === undefined
						? undefined
						: () =>
								this.ports.toolchain(workspaceId) ??
								Promise.reject(new Error("the Workspace is gone"));
				if (machine === undefined || toolchain === undefined)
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
		handle(
			CHANNELS.openContainerTerminal,
			async (event): Promise<OpenTerminalOutcomeWire> => {
				const workspaceId = this.ports.editorOf(event.sender);
				if (workspaceId === undefined)
					return { error: "the Workspace is gone" };
				try {
					await this.ports.openContainerTerminal(workspaceId);
					return { opened: true };
				} catch (failure: unknown) {
					return {
						error:
							failure instanceof PortFailure && failure.detail !== undefined
								? failure.detail
								: failure instanceof Error
									? failure.message
									: String(failure),
					};
				}
			},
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
		listen(CHANNELS.editorFlushed, (event) => {
			this.flushing.get(event.sender.id)?.();
		});
		handle(
			CHANNELS.readEditorFile,
			(event, path: unknown, large: unknown, atMost: unknown) =>
				this.filesOf(event.sender).read(
					absolute(path),
					large === true,
					typeof atMost === "number" ? atMost : undefined,
				),
		);
		handle(CHANNELS.writeEditorFile, (event, request: unknown) =>
			this.filesOf(event.sender).write(writeRequest(request)),
		);
		listen(CHANNELS.watchEditorFiles, (event, paths: unknown) => {
			if (!Array.isArray(paths))
				throw new Error("the Editor's followed files are not a list");
			this.filesOf(event.sender).watch(paths.map(absolute));
		});
		// The file tree (FT1): listings, create, rename, delete, the open
		// directories followed, its questions and its place.
		handle(CHANNELS.listEditorDirectory, (event, path: unknown) =>
			this.filesOf(event.sender).list(absolute(path)),
		);
		handle(
			CHANNELS.createEditorPath,
			(event, path: unknown, directory: unknown) => {
				if (typeof directory !== "boolean")
					throw new Error("the Editor's create does not say what it makes");
				return this.filesOf(event.sender).create(absolute(path), directory);
			},
		);
		handle(CHANNELS.renameEditorPath, (event, from: unknown, to: unknown) =>
			this.filesOf(event.sender).rename(absolute(from), absolute(to)),
		);
		handle(CHANNELS.deleteEditorPath, (event, path: unknown) =>
			this.filesOf(event.sender).remove(absolute(path)),
		);
		listen(CHANNELS.watchEditorDirectories, (event, paths: unknown) => {
			if (!Array.isArray(paths))
				throw new Error("the Editor's followed directories are not a list");
			this.filesOf(event.sender).watchDirectories(paths.map(absolute));
		});
		handle(CHANNELS.askEditor, (event, request: unknown) => {
			this.workspaceOf(event.sender);
			return this.ports.ask(askRequest(request));
		});
		listen(CHANNELS.saveEditorTree, (event, tree: unknown) => {
			this.sessions.setTree(this.keyOf(event.sender), treeOf(tree));
		});
		listen(CHANNELS.searchEditorFiles, (event, request: unknown) => {
			this.searchOf(event.sender).start(searchRequest(request));
		});
		listen(CHANNELS.cancelEditorSearch, (event, id: unknown) => {
			if (typeof id === "number")
				this.searches.get(event.sender.id)?.cancel(id);
		});
		listen(CHANNELS.editorModified, (event, names: unknown) => {
			if (
				!Array.isArray(names) ||
				names.some((name) => typeof name !== "string")
			)
				throw new Error("the Editor's modified buffers are not names");
			const workspaceId = this.ports.editorOf(event.sender);
			if (workspaceId === undefined)
				throw new Error("this page is not an Editor page");
			this.followPage(event.sender);
			if (names.length === 0) this.modified.delete(workspaceId);
			else this.modified.set(workspaceId, names as string[]);
		});
		handle(CHANNELS.takeEditorOpens, (event): EditorOpensWire => {
			const workspaceId = this.ports.editorOf(event.sender);
			if (workspaceId === undefined)
				throw new Error("this page is not an Editor page");
			this.followPage(event.sender);
			return this.opens.take(workspaceId);
		});
		listen(CHANNELS.editorClosed, (event, path: unknown) => {
			const workspaceId = this.ports.editorOf(event.sender);
			if (workspaceId === undefined)
				throw new Error("this page is not an Editor page");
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
			if (this.ports.editorOf(contents) !== workspaceId) continue;
			contents.send(CHANNELS.editorOpen, open);
		}
	}

	/**
	 * `show_page` of an Editor extension (decision 13) to `workspaceId`'s
	 * Editor pages, once ready. A page not loaded yet is said: the tab was
	 * just shown, and the chord can be pressed again.
	 */
	showPage(workspaceId: string, extension: string, title: string): void {
		let sent = false;
		for (const contents of this.ports.editorPages()) {
			if (contents.isDestroyed()) continue;
			if (this.ports.editorOf(contents) !== workspaceId) continue;
			contents.send(CHANNELS.editorShowPage, { extension, title });
			sent = true;
		}
		if (!sent) {
			throw new Error(
				`the Editor of this Workspace is not ready to show ${extension}'s page; try again`,
			);
		}
	}

	/**
	 * An extension's info or log (the palette, decision 15) in `workspaceId`'s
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
			if (this.ports.editorOf(contents) !== workspaceId) continue;
			contents.send(CHANNELS.editorShowExtension, { extension, what });
			sent = true;
		}
		if (!sent) {
			throw new Error(
				`the Editor of this Workspace is not ready to show ${extension}'s ${what}; try again`,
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
	 * area (an extension page's views wear the Editor's, XT9).
	 */
	publishTheme(): void {
		const wire = this.themeWire();
		if (wire === undefined) return;
		for (const contents of [
			...this.ports.editorPages(),
			...this.ports.sidePages(),
		]) {
			if (!contents.isDestroyed())
				contents.send(CHANNELS.editorThemeChanged, wire);
		}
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
		// From here a Workspace leaving the model is DevHub going, not a close.
		this.quitting = true;
		await Promise.all(
			this.ports
				.editorPages()
				.filter((contents) => !contents.isDestroyed())
				.map(
					(contents) =>
						new Promise<void>((resolve) => {
							const done = () => {
								clearTimeout(timer);
								this.flushing.delete(contents.id);
								resolve();
							};
							const timer = setTimeout(done, ms);
							this.flushing.set(contents.id, done);
							contents.send(CHANNELS.flushEditor);
						}),
				),
		);
	}

	/**
	 * The Workspace was closed, its modified buffers asked about in its
	 * close's question (`docs/editor.md` "Closing with unsaved buffers"):
	 * hot exit keeps nothing of them.
	 */
	workspaceClosed(workspaceId: string): void {
		if (this.quitting) return;
		const key = this.keys.get(workspaceId);
		if (key === undefined) return;
		this.keys.delete(workspaceId);
		this.hotExit.drop(key);
	}

	/** Write the sessions now (quitting); hot exit's backups are written as they come. */
	flush(): void {
		this.sessions.flush();
	}

	/** The asking page's Workspace's session key, kept for `workspaceClosed`. */
	private keyOf(contents: Electron.WebContents): string {
		const workspaceId = this.ports.editorOf(contents);
		const workspace = this.workspaceOf(contents);
		const key = sessionKey(workspace.machine, workspace.root);
		if (workspaceId !== undefined) this.keys.set(workspaceId, key);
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
		};
	}

	/** The page's files, made at its first ask and closed when it goes. */
	private filesOf(contents: Electron.WebContents): EditorFiles {
		const kept = this.files.get(contents.id);
		if (kept !== undefined) return kept;
		const workspace = this.workspaceOf(contents);
		this.followPage(contents);
		const files = new EditorFiles(workspace.runtime, {
			local: workspace.machine === "local",
			onChange: (change) => {
				if (!contents.isDestroyed())
					contents.send(CHANNELS.editorFileChanged, change);
			},
			onListing: (change) => {
				if (!contents.isDestroyed())
					contents.send(CHANNELS.editorDirectoryChanged, change);
			},
		});
		this.files.set(contents.id, files);
		return files;
	}

	/** The page's search, made at its first ask and closed when it goes. */
	private searchOf(contents: Electron.WebContents): EditorSearch {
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
	private followPage(contents: Electron.WebContents): void {
		if (this.followed.has(contents.id)) return;
		this.followed.add(contents.id);
		const workspaceId = this.ports.editorOf(contents);
		const id = contents.id;
		contents.once("destroyed", () => {
			this.followed.delete(id);
			this.files.get(id)?.close();
			this.files.delete(id);
			this.searches.get(id)?.close();
			this.searches.delete(id);
			if (workspaceId !== undefined) {
				this.modified.delete(workspaceId);
				this.removeMarkers(this.opens.pageGone(workspaceId));
			}
		});
	}

	private workspaceOf(contents: Electron.WebContents): EditorWorkspace {
		const workspaceId = this.ports.editorOf(contents);
		if (workspaceId === undefined)
			throw new Error("this page is not an Editor page");
		const workspace = this.ports.workspace(workspaceId);
		if (workspace === undefined)
			throw new Error(`the workspace ${workspaceId} is no longer open`);
		return workspace;
	}
}

/** A path the page sent: absolute on the Workspace's machine. */
function absolute(path: unknown): string {
	if (typeof path !== "string" || !path.startsWith("/"))
		throw new Error(`${JSON.stringify(path)} is not an absolute path`);
	return path;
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

function writeRequest(request: unknown): EditorFileWriteWire {
	const r = request as Partial<EditorFileWriteWire> | null;
	if (
		typeof r !== "object" ||
		r === null ||
		typeof r.text !== "string" ||
		typeof r.bom !== "boolean" ||
		typeof r.force !== "boolean" ||
		(r.hash !== null && typeof r.hash !== "string")
	)
		throw new Error("the Editor's write is not a write");
	return {
		path: absolute(r.path),
		text: r.text,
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
				(row.unavailable !== undefined && !text(row.unavailable)),
		) ||
		(r.input !== undefined &&
			(typeof r.input !== "object" ||
				r.input === null ||
				!text(r.input.default)))
	)
		throw new Error("the Editor's question is not a quick pick");
	return {
		title: r.title,
		question: r.question,
		rows: r.rows.map((row) => ({
			label: row.label,
			...(row.detail === undefined ? {} : { detail: row.detail }),
			...(row.unavailable === undefined
				? {}
				: { unavailable: row.unavailable }),
		})),
		...(r.input === undefined ? {} : { input: { default: r.input.default } }),
	};
}

function treeOf(tree: unknown): EditorTreeWire {
	const t = tree as Partial<EditorTreeWire> | null;
	if (
		typeof t !== "object" ||
		t === null ||
		typeof t.open !== "boolean" ||
		typeof t.width !== "number" ||
		!Number.isFinite(t.width)
	)
		throw new Error("the Editor's file tree is not a place");
	return { open: t.open, width: Math.round(t.width) };
}
