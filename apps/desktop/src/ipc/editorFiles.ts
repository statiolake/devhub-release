/**
 * An Editor's files, each Editor by its instance: the files its buffers read
 * and write, its Workspace's folders its file tree lists and changes, and
 * the search of them. Main's half is `main/editorHost/files.ts` and
 * `search.ts`.
 */

import type { EditorFileAt } from "../model/editorFileAt.js";
import type { DirectoryEntry } from "../model/directoryEntry.js";
import type { DecodedText } from "../model/textEncoding.js";
import type { Decoding } from "../model/textEncoding.js";
import type { TransferWay } from "../model/fileTreeCommands.js";
import {
	FALLBACK_ENCODINGS,
	isTextEncoding,
	type TextEncoding,
} from "../model/textEncoding.js";
import { isFileRef, type FileRef } from "../model/workspaceFile.js";
import { call, family, nothing, push, send } from "./calls.js";
import type { FileTreeCommandsWire } from "./extensionCommands.js";
import {
	absolutePath,
	by,
	flag,
	kindsOf,
	listOf,
	nullable,
	oneOf,
	optional,
	readBy,
	recordOf,
	such,
	type Take,
	takes,
	text,
	whole,
} from "./takes.js";

/** A directory's entries, as the file tree lists it (`main/editorHost/files.ts`). */
export type EditorListingWire =
	| {
			readonly kind: "entries";
			readonly entries: readonly DirectoryEntry[];
	  }
	| {
			readonly kind: "failed";
			readonly reason: string;
			/**
			 * Nothing was learned of the directory: its machine, or its disk,
			 * did not answer. What was shown of it still stands.
			 */
			readonly unanswered?: true;
	  };

/** A followed directory's entries changed. */
export interface EditorDirectoryChangeWire {
	readonly directory: string;
	readonly listing: EditorListingWire;
}

/** A create, rename or delete (a workspace edit's, `workspaceEdit.ts`): done, or why not. */
export type EditorPathDoneWire =
	| { readonly kind: "done" }
	| { readonly kind: "failed"; readonly reason: string };

/**
 * One file operation of the file tree's (`main/editorHost/files.ts`
 * `treeOp`), confined to `root`, the tree's root: every path it touches
 * resolves (symbolic links followed) under it, and the root itself is never
 * renamed, moved or trashed.
 *
 * - `create`: a directory or an empty file, and the directories on the way;
 * - `rename`: refused when `to` is taken;
 * - `transfer`: `paths` moved or copied into `folder`, each under a free
 *   name (`a copy.txt`), never overwriting; `outside`: files
 *   from the OS (a drop), copied in from outside the root;
 * - `trash`: to the Trash (`shell.trashItem`), never deleted for good: on
 *   another machine, refused.
 */
export type EditorTreeOpWire =
	| {
			readonly kind: "create";
			readonly root: string;
			readonly path: string;
			readonly directory: boolean;
	  }
	| {
			readonly kind: "rename";
			readonly root: string;
			readonly from: string;
			readonly to: string;
	  }
	| {
			readonly kind: "transfer";
			readonly root: string;
			readonly way: TransferWay;
			readonly paths: readonly string[];
			readonly folder: string;
			readonly outside?: true;
	  }
	| {
			readonly kind: "trash";
			readonly root: string;
			readonly paths: readonly string[];
	  };

/** What a tree operation did: each path it made (`from` where it came from), and each it could not, with why. */
export interface EditorTreeDoneWire {
	readonly done: readonly {
		readonly from?: string;
		readonly path: string;
	}[];
	readonly failed: readonly {
		readonly path: string;
		readonly reason: string;
	}[];
}

/** A file as the Editor reads it (`main/editorHost/files.ts`). */
export type EditorFileReadWire =
	| ({
			readonly kind: "text";
			/** sha256 of the file's bytes. */
			readonly hash: string;
			/**
			 * The file's own path, where that is not the path asked: a link was
			 * followed, or the disk ignores case and has another. Left out as well
			 * when the machine could not say.
			 */
			readonly real?: string;
	  } & DecodedText)
	/** Nothing at the path: a new file. */
	| { readonly kind: "absent" }
	/**
	 * Past VS Code's large-file confirmation limit (10 MB on another
	 * machine): read only once the person says so (`readEditorFile`'s `large`).
	 */
	| { readonly kind: "large"; readonly bytes: number }
	/**
	 * Not opened, and why (`binary or not UTF-8, not opened`): the file's
	 * state, which the Editor says as Vim would. `failed` when the read
	 * itself failed (the machine, the connection): DevHub's failure, which
	 * the page hands to main's notices instead.
	 */
	| {
			readonly kind: "refused";
			readonly reason: string;
			readonly failed?: true;
	  };

/** `:w`: the text, and the hash the buffer was read at (`null`: the file was not there). */
export interface EditorFileWriteWire {
	readonly file: FileRef;
	/** Without the BOM; its line ends are written as they are. */
	readonly text: string;
	/** What it is written in: a character the encoding has not refuses the write. */
	readonly encoding: TextEncoding;
	readonly bom: boolean;
	readonly hash: string | null;
	/** `:w!`: write whatever is on disk now. */
	readonly force: boolean;
}

export type EditorFileWrittenWire =
	| {
			readonly kind: "written";
			readonly hash: string;
			/** The bytes written, BOM included. */
			readonly bytes: number;
			/** The file was not there before. */
			readonly created: boolean;
	  }
	/** The file is not what the buffer was read at (`E949`). */
	| { readonly kind: "changed" }
	| {
			readonly kind: "failed";
			readonly reason: string;
			/** The machine cannot tell one version of a file from another: only a write over any does. */
			readonly unversioned?: true;
	  };

/** A watched file changed on disk: what it reads now (`absent`: deleted). */
export interface EditorFileChangeWire {
	readonly file: FileRef;
	readonly read: EditorFileReadWire;
}

/**
 * A search of the Workspace's folder on its machine (`main/editorHost/search.ts`):
 * its files, or the lines matching a pattern. `id` is the page's; a newer
 * request cancels the older one, whatever its id.
 */
export type EditorSearchRequestWire =
	| { readonly id: number; readonly kind: "files" }
	| {
			readonly id: number;
			readonly kind: "grep";
			/** A regex (ripgrep's), smart case. */
			readonly pattern: string;
			/** Only the files matching this glob (`rg -g`). */
			readonly glob?: string;
			/** The files that `.gitignore` and its like leave out too. */
			readonly ignored: boolean;
	  };

/** One match of a grep: `path` relative to the Workspace's folder, 1-based line and column. */
export interface EditorGrepMatchWire
	extends Required<Pick<EditorFileAt, "path" | "line" | "column">> {
	readonly text: string;
}

/**
 * What a search says, in order: `batch`es as results come, then one `done`
 * or `error`. Nothing follows a cancelled search.
 */
export type EditorSearchEventWire =
	| {
			readonly id: number;
			readonly kind: "files";
			/** Paths relative to the Workspace's folder. */
			readonly paths: readonly string[];
	  }
	| {
			readonly id: number;
			readonly kind: "matches";
			readonly matches: readonly EditorGrepMatchWire[];
	  }
	| {
			readonly id: number;
			readonly kind: "done";
			/** How many results were sent. */
			readonly count: number;
			/** The search was stopped at `count` results: there are more. */
			readonly capped: boolean;
			/** Results came, but the search met trouble on the way (an unreadable folder). */
			readonly warning?: string;
	  }
	| {
			readonly id: number;
			readonly kind: "error";
			/** Why there are no results: no `rg`, a pattern it refuses, the machine. */
			readonly message: string;
	  };

/** A file of the Workspace, as a page names one. */
export const workspaceFile: Take<FileRef> = readBy(
	(given) =>
		isFileRef(given) ? { on: given.on, path: given.path } : undefined,
	"a file of the Workspace",
);
const encoding = by(isTextEncoding, "an encoding");
const decoding = recordOf<Decoding>({
	fallback: oneOf(...FALLBACK_ENCODINGS),
	encoding: optional(encoding),
});
const write = recordOf<EditorFileWriteWire>({
	file: workspaceFile,
	text,
	encoding,
	bom: flag,
	hash: nullable(text),
	force: flag,
});
const search = kindsOf<EditorSearchRequestWire, "kind">("kind", {
	files: { id: whole },
	grep: { id: whole, pattern: text, glob: optional(text), ignored: flag },
});
const treeOp = such(
	kindsOf<EditorTreeOpWire, "kind">("kind", {
		create: { root: absolutePath, path: absolutePath, directory: flag },
		rename: { root: absolutePath, from: absolutePath, to: absolutePath },
		transfer: {
			root: absolutePath,
			way: oneOf("move", "copy"),
			paths: listOf(absolutePath),
			folder: absolutePath,
			outside: optional(oneOf(true)),
		},
		trash: { root: absolutePath, paths: listOf(absolutePath) },
	}),
	(op) => op.kind !== "transfer" || op.outside !== true || op.way === "copy",
	"a copy, which alone brings in what is outside the tree",
);

export const EDITOR_FILE_CALLS = family(
	"editorFiles",
	{
		/**
		 * A file of the Workspace (`docs/editor.md` "Files"): on its machine, or
		 * a container file through its toolchain (refused without a
		 * container). `large`: read it even past the large-file confirmation
		 * limit (the person said so). `atMost`: a file of more bytes is said to
		 * be large, not read (the picker's preview). `decoding`: how its bytes
		 * are taken as text.
		 */
		readEditorFile: call<
			(
				file: FileRef,
				decoding: Decoding,
				large?: boolean,
				atMost?: number,
			) => EditorFileReadWire
		>({
			heard: takes(
				["file", workspaceFile],
				["decoding", decoding],
				["large", optional(flag)],
				["atMost", optional(whole)],
			),
		}),
		/**
		 * The attached container's name (`api`), for a container file's
		 * breadcrumb; `null` with none attached.
		 */
		getEditorContainer: call<() => string | null>({ heard: nothing }),
		/** Write a buffer, checked against the hash it was read at unless `force`. */
		writeEditorFile: call<
			(request: EditorFileWriteWire) => EditorFileWrittenWire
		>({
			heard: takes(["request", write]),
		}),
		/** Follow exactly these files (the loaded file buffers) for changes on disk. */
		watchEditorFiles: send<(files: readonly FileRef[]) => void>({
			heard: takes(["files", listOf(workspaceFile)]),
		}),
		/** Every change on disk to a followed file. */
		onEditorFileChanged: push<EditorFileChangeWire>(),
		/**
		 * List the Workspace's files or grep them, on its machine, streamed
		 * through `onEditorSearch`. A newer request cancels the older.
		 */
		searchEditorFiles: send<(request: EditorSearchRequestWire) => void>({
			heard: takes(["request", search]),
		}),
		/** Stop the search `id` (nothing more is said for it). */
		cancelEditorSearch: send<(id: number) => void>({
			heard: takes(["id", whole]),
		}),
		onEditorSearch: push<EditorSearchEventWire>(),
		/** The file tree: a directory's entries, on the Workspace's machine. */
		listEditorDirectory: call<(path: string) => EditorListingWire>({
			heard: takes(["path", absolutePath]),
		}),
		/** Make a directory or an empty file (and the directories on the way). */
		createEditorPath: call<
			(path: string, directory: boolean) => EditorPathDoneWire
		>({
			heard: takes(["path", absolutePath], ["directory", flag]),
		}),
		renameEditorPath: call<(from: string, to: string) => EditorPathDoneWire>({
			heard: takes(["from", absolutePath], ["to", absolutePath]),
		}),
		/** Delete a file or a directory and everything in it (a workspace edit's: the tree trashes). */
		deleteEditorPath: call<(path: string) => EditorPathDoneWire>({
			heard: takes(["path", absolutePath]),
		}),
		/** One of the file tree's file operations, confined to its root (`EditorTreeOpWire`). */
		editorTreeOp: call<(op: EditorTreeOpWire) => EditorTreeDoneWire>({
			heard: takes(["op", treeOp]),
		}),
		/** Show `path` in Finder (this Mac's Workspace only; elsewhere refused). */
		revealEditorPath: call<(path: string) => EditorPathDoneWire>({
			heard: takes(["path", absolutePath]),
		}),
		/** The enabled extensions' file tree entries (`command.fileTree`), in the configuration's order. */
		editorFileTreeEntries: call<() => readonly FileTreeCommandsWire[]>({
			heard: nothing,
		}),
		/**
		 * A file tree entry of `repository` chosen on `paths` (under `root`, the
		 * tree's): its subcommand run with them (`FileTreeCommandContext`).
		 */
		runEditorFileTreeEntry: call<
			(
				repository: string,
				id: string,
				root: string,
				paths: readonly string[],
			) => void
		>({
			heard: takes(
				["repository", text],
				["id", text],
				["root", absolutePath],
				[
					"paths",
					such(
						listOf(absolutePath),
						(paths) => paths.length > 0,
						"one path at least",
					),
				],
			),
		}),
		/** Follow exactly these directories' entries (the tree's open ones). */
		watchEditorDirectories: send<(paths: readonly string[]) => void>({
			heard: takes(["paths", listOf(absolutePath)]),
		}),
		onEditorDirectoryChanged: push<EditorDirectoryChangeWire>(),
	},
	"editor",
);
