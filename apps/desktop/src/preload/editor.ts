/**
 * The Editor page's bridge — `editor.html#<workspace id>` (`docs/editor.md`
 * "The page"). See `EditorBridge`.
 *
 * Which Workspace the page edits is its fragment; main answers by the
 * asking page (`sender`), so the page never names a Workspace it does not
 * edit.
 */

import { contextBridge, ipcRenderer } from "electron";
import {
	CHANNELS,
	type EditorBridge,
	type EditorDirectoryChangeWire,
	type EditorListingWire,
	type EditorPathDoneWire,
	type EditorFileChangeWire,
	type EditorFileReadWire,
	type EditorNoticeActionWire,
	type EditorFileWrittenWire,
	type EditorOpenWire,
	type EditorShowExtensionWire,
	type EditorShowPageWire,
	type EditorOpensWire,
	type EditorSearchEventWire,
	type EditorStartWire,
	type EditorThemeWire,
	type OpenTerminalOutcomeWire,
	type ShellOutcomeWire,
} from "../ipc/contract.js";
import type { EmbedFileWire } from "../ipc/conversation.js";
import type { BrowserOpener } from "../model/fileOpeners.js";
import {
	EXTENSION_HOST_PORT_MESSAGE,
	type ExtensionHostEndWire,
	type ExtensionHostStateWire,
} from "../ipc/extensionHost.js";
import { onCurrent, pageBridge, webFramesBridge } from "./bridge.js";

const api: EditorBridge = {
	frames: webFramesBridge(),
	...pageBridge(),
	getEditorStart: () =>
		ipcRenderer.invoke(CHANNELS.getEditorStart) as Promise<EditorStartWire>,
	saveEditorSession: (session) => {
		ipcRenderer.send(CHANNELS.saveEditorSession, session);
	},
	// Main has no theme to tell before its first publication: the ask then
	// answers nothing, and the push brings it.
	onEditorTheme: (listener) =>
		onCurrent<EditorThemeWire | null>(
			CHANNELS.getEditorTheme,
			CHANNELS.editorThemeChanged,
			(theme) => {
				if (theme !== null) listener(theme);
			},
		),
	readClipboard: () =>
		ipcRenderer.invoke(CHANNELS.readClipboard) as Promise<string>,
	writeClipboard: (text) =>
		ipcRenderer.invoke(CHANNELS.writeClipboard, text) as Promise<void>,
	showContextMenu: (request) =>
		ipcRenderer.invoke(CHANNELS.showContextMenu, request) as Promise<
			string | undefined
		>,
	runShell: (id, requests) =>
		ipcRenderer.invoke(
			CHANNELS.runShell,
			id,
			requests,
		) as Promise<ShellOutcomeWire>,
	cancelShell: (id) => {
		ipcRenderer.send(CHANNELS.cancelShell, id);
	},
	openEditorLink: (url) =>
		ipcRenderer.invoke(CHANNELS.openEditorLink, url) as Promise<void>,
	openContainerTerminal: () =>
		ipcRenderer.invoke(
			CHANNELS.openContainerTerminal,
		) as Promise<OpenTerminalOutcomeWire>,
	readEditorFile: (file, large, atMost) =>
		ipcRenderer.invoke(
			CHANNELS.readEditorFile,
			file,
			large === true,
			atMost,
		) as Promise<EditorFileReadWire>,
	getEditorContainer: () =>
		ipcRenderer.invoke(CHANNELS.getEditorContainer) as Promise<string | null>,
	writeEditorFile: (request) =>
		ipcRenderer.invoke(
			CHANNELS.writeEditorFile,
			request,
		) as Promise<EditorFileWrittenWire>,
	watchEditorFiles: (files) => {
		ipcRenderer.send(CHANNELS.watchEditorFiles, files);
	},
	onEditorFileChanged: (listener) => {
		const handler = (_event: unknown, change: EditorFileChangeWire) => {
			listener(change);
		};
		ipcRenderer.on(CHANNELS.editorFileChanged, handler);
		return () => {
			ipcRenderer.removeListener(CHANNELS.editorFileChanged, handler);
		};
	},
	searchEditorFiles: (request) => {
		ipcRenderer.send(CHANNELS.searchEditorFiles, request);
	},
	cancelEditorSearch: (id) => {
		ipcRenderer.send(CHANNELS.cancelEditorSearch, id);
	},
	onEditorSearch: (listener) => {
		const handler = (_event: unknown, search: EditorSearchEventWire) => {
			listener(search);
		};
		ipcRenderer.on(CHANNELS.editorSearchEvent, handler);
		return () => {
			ipcRenderer.removeListener(CHANNELS.editorSearchEvent, handler);
		};
	},
	reportEditorNotice: (notice) => {
		ipcRenderer.send(CHANNELS.editorNotice, notice);
	},
	resolveEditorNotice: (key) => {
		ipcRenderer.send(CHANNELS.resolveEditorNotice, key);
	},
	onEditorNoticeAction: (listener) => {
		const handler = (_event: unknown, action: EditorNoticeActionWire) => {
			listener(action);
		};
		ipcRenderer.on(CHANNELS.editorNoticeAction, handler);
		return () => {
			ipcRenderer.removeListener(CHANNELS.editorNoticeAction, handler);
		};
	},
	tellEditorModified: (names) => {
		ipcRenderer.send(CHANNELS.editorModified, names);
	},
	// Heard before the held opens are taken: main sends to a page only once
	// it has taken them, so none falls between.
	onEditorOpen: async (listener) => {
		ipcRenderer.on(CHANNELS.editorOpen, (_event, open: EditorOpenWire) => {
			listener(open);
		});
		const taken = (await ipcRenderer.invoke(
			CHANNELS.takeEditorOpens,
		)) as EditorOpensWire;
		for (const open of taken.opens) listener(open);
		return taken.waited;
	},
	tellEditorClosed: (path) => {
		ipcRenderer.send(CHANNELS.editorClosed, path);
	},
	backupEditorBuffer: (backup) => {
		ipcRenderer.send(CHANNELS.backupEditorBuffer, backup);
	},
	discardEditorBackup: (number) => {
		ipcRenderer.send(CHANNELS.discardEditorBackup, number);
	},
	onEditorFlush: (listener) => {
		const handler = () => {
			listener();
		};
		ipcRenderer.on(CHANNELS.flushEditor, handler);
		return () => {
			ipcRenderer.removeListener(CHANNELS.flushEditor, handler);
		};
	},
	onEditorShowPage: (listener) => {
		ipcRenderer.on(
			CHANNELS.editorShowPage,
			(_event, toggle: EditorShowPageWire) => {
				listener(toggle);
			},
		);
	},
	onEditorShowExtension: (listener) => {
		ipcRenderer.on(
			CHANNELS.editorShowExtension,
			(_event, show: EditorShowExtensionWire) => {
				listener(show);
			},
		);
	},
	onEditorToggleMarkdownPreview: (listener) => {
		ipcRenderer.on(CHANNELS.editorToggleMarkdownPreview, () => {
			listener();
		});
	},
	onEditorOpenInBrowser: (listener) => {
		ipcRenderer.on(
			CHANNELS.editorOpenInBrowser,
			(_event, where: BrowserOpener) => {
				listener(where);
			},
		);
	},
	openEditorFileInBrowser: (path, where) =>
		ipcRenderer.invoke(
			CHANNELS.openEditorFileInBrowser,
			path,
			where,
		) as Promise<void>,
	resolveEditorPaths: (cwd, paths) =>
		ipcRenderer.invoke(CHANNELS.resolveEditorPaths, cwd, paths) as Promise<
			readonly (string | null)[]
		>,
	readEditorEmbed: (path) =>
		ipcRenderer.invoke(
			CHANNELS.readEditorEmbed,
			path,
		) as Promise<EmbedFileWire | null>,
	editorEmbedSignature: (path) =>
		ipcRenderer.invoke(CHANNELS.editorEmbedSignature, path) as Promise<
			string | null
		>,
	editorFlushed: (views) => {
		ipcRenderer.send(CHANNELS.editorFlushed, views);
	},
	listEditorDirectory: (path) =>
		ipcRenderer.invoke(
			CHANNELS.listEditorDirectory,
			path,
		) as Promise<EditorListingWire>,
	createEditorPath: (path, directory) =>
		ipcRenderer.invoke(
			CHANNELS.createEditorPath,
			path,
			directory,
		) as Promise<EditorPathDoneWire>,
	renameEditorPath: (from, to) =>
		ipcRenderer.invoke(
			CHANNELS.renameEditorPath,
			from,
			to,
		) as Promise<EditorPathDoneWire>,
	deleteEditorPath: (path) =>
		ipcRenderer.invoke(
			CHANNELS.deleteEditorPath,
			path,
		) as Promise<EditorPathDoneWire>,
	watchEditorDirectories: (paths) => {
		ipcRenderer.send(CHANNELS.watchEditorDirectories, paths);
	},
	onEditorDirectoryChanged: (listener) => {
		const handler = (_event: unknown, change: EditorDirectoryChangeWire) => {
			listener(change);
		};
		ipcRenderer.on(CHANNELS.editorDirectoryChanged, handler);
		return () => {
			ipcRenderer.removeListener(CHANNELS.editorDirectoryChanged, handler);
		};
	},
	askEditor: (request) =>
		ipcRenderer.invoke(CHANNELS.askEditor, request) as Promise<number | string>,
	saveEditorTree: (tree) => {
		ipcRenderer.send(CHANNELS.saveEditorTree, tree);
	},
	startExtensionHosts: () => {
		ipcRenderer.send(CHANNELS.startExtensionHosts);
	},
	reconnectExtensionHosts: () => {
		ipcRenderer.send(CHANNELS.reconnectExtensionHosts);
	},
	onExtensionHostState: (listener) => {
		const handler = (_event: unknown, state: ExtensionHostStateWire) => {
			listener(state);
		};
		ipcRenderer.on(CHANNELS.extensionHostState, handler);
		return () => {
			ipcRenderer.removeListener(CHANNELS.extensionHostState, handler);
		};
	},
};

// A port cannot cross the context bridge: each of the page's ends of the
// extension hosts' mesh is posted into the page's own world as it comes,
// with its `ExtensionHostEndWire`.
ipcRenderer.on(
	CHANNELS.extensionHostPort,
	(event, end: ExtensionHostEndWire) => {
		const port = event.ports[0];
		if (port === undefined) return;
		window.postMessage({ type: EXTENSION_HOST_PORT_MESSAGE, end }, "*", [port]);
	},
);

contextBridge.exposeInMainWorld("devhub", api);
