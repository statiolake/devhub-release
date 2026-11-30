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
	type EditorFileWrittenWire,
	type EditorOpenWire,
	type EditorOpensWire,
	type EditorSearchEventWire,
	type EditorStartWire,
	type EditorThemeWire,
	type ShellOutcomeWire,
} from "../ipc/contract.js";
import { onCurrent, pageBridge } from "./bridge.js";

const api: EditorBridge = {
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
	runShell: (id, requests) =>
		ipcRenderer.invoke(
			CHANNELS.runShell,
			id,
			requests,
		) as Promise<ShellOutcomeWire>,
	cancelShell: (id) => {
		ipcRenderer.send(CHANNELS.cancelShell, id);
	},
	readEditorFile: (path, large, atMost) =>
		ipcRenderer.invoke(
			CHANNELS.readEditorFile,
			path,
			large === true,
			atMost,
		) as Promise<EditorFileReadWire>,
	writeEditorFile: (request) =>
		ipcRenderer.invoke(
			CHANNELS.writeEditorFile,
			request,
		) as Promise<EditorFileWrittenWire>,
	watchEditorFiles: (paths) => {
		ipcRenderer.send(CHANNELS.watchEditorFiles, paths);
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
	editorFlushed: () => {
		ipcRenderer.send(CHANNELS.editorFlushed);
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
};

contextBridge.exposeInMainWorld("devhub", api);
