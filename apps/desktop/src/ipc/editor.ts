/**
 * What an Editor and main say to each other (`docs/editor.md` "The page"):
 * each Editor of the window's document, by its instance (`EDITOR_CALLS`; its
 * files are `editorFiles.ts`'s), and what all of them draw with, which the
 * document keeps once for them all, its command line and its code views too
 * (`EDITORS_CALLS`).
 */

import type { ShellOutcome, ShellRequest } from "../model/shellRequest.js";
import type { FileRef } from "../model/workspaceFile.js";
import type { EditorFileAt } from "../model/editorFileAt.js";
import { type BrowserOpener, isBrowserOpener } from "../model/fileOpeners.js";
import type { Binding, EditorBinding } from "../model/keybindings.js";
import type { PagePlaceName } from "../model/pagePlaces.js";
import type {
	GlobalLayers,
	LocalValues,
	LayerValues,
	SettingValue,
} from "../model/settingLayers.js";
import type { Notice, NoticeButton } from "../model/notice.js";
import type { EditorTheme } from "../model/themes/monacoTheme.js";
import { call, family, nothing, push, send, state } from "./calls.js";
import { embedCalls } from "./embeds.js";
import { workspaceFile } from "./editorFiles.js";
import {
	type EditorBackupWire,
	type EditorHotExitBufferWire,
	hotExitBackup,
} from "./editorHotExit.js";
import type { EditorCommandWire } from "./extensionBroker.js";
import {
	absolutePath,
	anything,
	by,
	either,
	finite,
	flag,
	listOf,
	mapOf,
	noticeButton,
	noticeWith,
	nullable,
	oneOf,
	optional,
	record,
	recordOf,
	scalar,
	such,
	type Take,
	type Taken,
	takes,
	text,
	whole,
} from "./takes.js";
import { quickPickRequest, type QuickPickRequestWire } from "./quickPick.js";

/** The Editor's settings' global layers (`OptionStore.setLayers`): by key. */
export interface EditorSettingsWire extends Required<GlobalLayers> {
	/**
	 * The extensions' settings from each Workspace's settings tree (its own
	 * files over the person's, as trust lets them), by Workspace id: a
	 * Workspace's page reads these in place of the person's.
	 */
	readonly workspaces: Readonly<Record<string, LayerValues>>;
	/** What a Workspace goes without for want of its folder's trust (language servers, its own settings files), and why, in words: by Workspace id. */
	readonly untrusted: Readonly<Record<string, string>>;
}

/**
 * What the Editor resolves of the key-binding table (`model/keybindings.ts`,
 * `editorKeybindingsWire`): the person's bindings in its modes, and the
 * keys main's layer takes before the Editor sees them.
 */
export interface EditorKeybindingsWire {
	readonly bindings: readonly EditorBinding[];
	/** The `global` and the `editor` region's bindings, as main takes them. */
	readonly taken: readonly Binding[];
	/** Each page place's table (`model/pagePlaces.ts`): DevHub's defaults after the person's word. */
	readonly places: Readonly<Record<PagePlaceName, readonly Binding[]>>;
}

/** The Editor's theme (`model/themes/monacoTheme.ts`) and DevHub's monospace font. */
export interface EditorThemeWire {
	readonly theme: EditorTheme;
	readonly fontFamily: string;
	readonly fontSize: number;
	/** `[appearance] terminal_line_height`: the row, as the terminal panes take it. */
	readonly lineHeight: number;
}

export const EDITORS_CALLS = family(
	"editors",
	{
		/**
		 * The Editor's theme and font: the document wears it
		 * (`wearEditorTheme`), so every Monaco it draws, the Editors and the
		 * command line included, is drawn as the Editor is. None before main has
		 * published one.
		 */
		onEditorTheme: state<EditorThemeWire>(),
		/**
		 * The settings' global layers: an Editor's, and those of the command line
		 * the document opens itself (`<D-q>:`).
		 */
		onEditorSettings: state<EditorSettingsWire>(),
		/**
		 * The key-binding table's part the Editor's engine resolves
		 * (`model/keybindings.ts`), every Editor's and every code view's.
		 */
		onEditorKeybindings: state<EditorKeybindingsWire>(),
	},
	"window",
);

/**
 * What the Editor page starts from (`editor.html#<workspace id>`): the
 * Workspace's folder (Vim's cwd) and the session main kept for it
 * (`main/editorHost/session.ts`), as `serializeSession` wrote it.
 */
export interface EditorStartWire {
	/** The Workspace's id (`EditorSettingsWire.workspaces`). */
	readonly workspace: string;
	readonly root: string;
	/** The Workspace machine's home directory (`~` in file names). */
	readonly home: string;
	/**
	 * The Workspace's machine when it is not this Mac (an SSH or Tailscale
	 * host), as a sentence names it: a file dropped from this Mac's Finder
	 * cannot be opened there (`editor/page/drops.ts`). Absent: this Mac.
	 */
	readonly remote?: string;
	readonly session?: string;
	/**
	 * The values this Workspace's buffers and windows had when its page was
	 * last discarded (`OptionStore.locals`): kept in memory for this run.
	 */
	readonly settings?: LocalValues;
	/** The enabled Editor extensions' ex commands: one `:Name` each, defined at start. */
	readonly commands: readonly EditorCommandWire[];
	/** Hot exit (`main/editorHost/hotExit.ts`): the modified buffers kept for this Workspace. */
	readonly hotExit?: readonly EditorHotExitBufferWire[];
	/**
	 * Where each window was scrolled when this Workspace's page was last
	 * discarded (`main/shell/livePages.ts`): kept in memory for this run.
	 */
	readonly views?: readonly EditorViewWire[];
	/**
	 * The file tree as this Workspace's page was last discarded
	 * (`FileTree.kept`): its folders open, its cursor and its scroll.
	 */
	readonly fileTree?: EditorFileTreeViewWire;
}

/**
 * The file tree as its page went (`FileTree.kept`): what the page made
 * again shows it from, the folders listed again.
 */
export interface EditorFileTreeViewWire {
	readonly root: string;
	/** The folders open, each an absolute path under `root`. */
	readonly expanded: readonly string[];
	/** The cursor's row's path. */
	readonly cursor?: string;
	/** How far its rows were scrolled, in pixels. */
	readonly scrollTop: number;
}

/** A window's view (Monaco's `ICodeEditorViewState`) as its page went, with the buffer it showed. */
export interface EditorViewWire {
	readonly window: number;
	readonly buffer: number;
	readonly state: unknown;
}

/** An extension's `info` or `log` for the Editor to show (the command line). */
export interface EditorShowExtensionWire {
	/** Its `owner/repo`. */
	readonly extension: string;
	readonly what: "info" | "log";
}

/** The new window a file is opened in: what `:sp`, `:vs` and `:tabe` make. */
export type OpenSplit = "horizontal" | "vertical" | "tab";

/**
 * A file main opens in the Editor (`docs/editor.md` "Opening a file from
 * outside"). `wait`: a `devhub --wait` follows it, so the page says when
 * it is closed (`tellEditorClosed`).
 */
export interface EditorOpenWire extends EditorFileAt {
	readonly wait: boolean;
	/** An extension's `editor.open`: a new window as `:sp`, `:vs` or `:tabe` makes it. */
	readonly split?: OpenSplit;
	/**
	 * `false`: an Agent's open (`devhub <file>` run in its pane), which never
	 * takes the person's keyboard. Absent: a person's, which does.
	 */
	readonly focus?: false;
}

/**
 * One window of an Editor page, as the page says its windows
 * (`tellEditorWindows`): the subject of its place in the Workspace's tree
 * (`main/pane/editorPages.ts`), what the place is called (its buffer's
 * name), and its buffer, by number, with whether it is modified: closing
 * the last windows on a modified buffer is refused.
 */
export interface EditorWindowWire {
	/** The window's number, as the subject id its place shows. */
	readonly id: string;
	readonly label: string;
	readonly buffer: number;
	readonly modified?: true;
	/** Its buffer's file, on the machine or in the container; absent for a buffer of no file. */
	readonly file?: FileRef;
	/** It shows the file tree (`session/ownBuffers.ts`). */
	readonly files?: true;
}

/**
 * What the tree asks of an Editor page about its windows
 * (`onEditorPaneAsk`): a window for a new place (`open`: showing
 * `buffer` (`"new"`: a new empty one; `"files"`: the file tree's), else `from`'s, else a new empty
 * buffer; with `from`'s cursors),
 * windows whose files are to be written (`save`, without `windows` every
 * modified buffer: answered once every one is, or with what was not),
 * or windows whose places closed (`close`; `force`: a modified buffer no
 * window shows any more is dropped). Answered by `answerEditorPane`.
 */
export type PlaceAsk =
	| {
			readonly kind: "open";
			readonly buffer?: number | "new" | "files";
			readonly from?: string;
			readonly file?: EditorFileAt;
	  }
	| {
			readonly kind: "save";
			readonly windows?: readonly string[];
	  }
	| {
			readonly kind: "close";
			readonly windows: readonly string[];
			readonly force: boolean;
	  };
/** An ask as it is sent: the answer names its `id`. */
export type EditorPaneAskWire = PlaceAsk & { readonly id: number };

/** An Editor page's answer to a place ask: the window made, done, or why not. */
const paneAnswer = either(
	"an answer to a place's ask",
	record({ window: text }),
	record({ done: oneOf(true) }),
	record({ error: text }),
);
export type EditorPaneAnswerWire = Taken<typeof paneAnswer>;

/** What the page takes once it is ready: the opens held for it, and the files still waited on. */
export interface EditorOpensWire {
	readonly opens: readonly EditorOpenWire[];
	readonly waited: readonly string[];
}

/** One command of `:!` and its kin (`runShell`). */
const shellRequest = record({
	command: text,
	stdin: optional(text),
	/** `:machine`: on the Workspace's machine; otherwise in its toolchain. */
	machine: optional(oneOf(true)),
	/** The names `%` stands for in `command` (`model/shellPaths.ts`); an absolute one is the machine's, for the toolchain to rename. */
	paths: optional(listOf(such(text, (path) => !path.includes("\0"), "a path"))),
});

/**
 * Something the Editor page tells the person (`docs/editor.md` "The
 * chrome"): an error or a warning, raised in DevHub's notices as every
 * other (`main/shell/noticeBoard.ts`). Main keeps it under the page.
 */
export interface EditorNoticeWire extends Notice<NoticeButton> {
	/**
	 * A fact of the document's, the same in every Editor (the person's
	 * bindings against the Editor's commands): one notice for all of them,
	 * held while any page says it, until `resolveEditorNotice(key)`; absent,
	 * an event (a search that found nothing). A fact of one page's (a
	 * buffer whose file changed on disk) is never one: it is that page's
	 * notice (`docs/page-notices.md`).
	 */
	readonly key?: string;
	/**
	 * The buttons: pressing one is told back to the page
	 * (`onEditorNoticeAction`) by the notice's `handle` and the button's
	 * index, and the page runs it.
	 */
	readonly actions?: readonly NoticeButton[];
	/** Which notice's buttons these are, to the page: with `actions`. */
	readonly handle?: string;
}

/** A notice's button pressed (`EditorNoticeWire.actions`). */
export interface EditorNoticeActionWire {
	readonly handle: string;
	readonly index: number;
}

const editorNotice: Take<EditorNoticeWire> = such(
	noticeWith({
		key: optional(text),
		actions: optional(listOf(noticeButton)),
		handle: optional(text),
	}),
	({ actions = [], handle }) => actions.length === 0 || handle !== undefined,
	"a notice whose buttons have a handle",
);

const editorWindow = recordOf<EditorWindowWire>({
	id: text,
	label: text,
	buffer: whole,
	modified: optional(oneOf(true)),
	file: optional(workspaceFile),
	files: optional(oneOf(true)),
});

const view = recordOf<EditorViewWire>({
	window: whole,
	buffer: whole,
	state: anything,
});
const ownSettings = listOf(record({ id: whole, values: mapOf(scalar) }));
const localSettings = recordOf<LocalValues>({
	buffers: ownSettings,
	windows: ownSettings,
});
const fileTree = recordOf<EditorFileTreeViewWire>({
	root: text,
	expanded: listOf(text),
	cursor: optional(text),
	scrollTop: finite,
});

/** A setting's key, its value and the language it is for, as a page sets one. */
const settingTakes = takes(
	["key", text],
	["value", nullable(scalar)],
	["language", nullable(text)],
);

const embeds = embedCalls();

export const EDITOR_CALLS = family(
	"editor",
	{
		getEditorStart: call<() => EditorStartWire>({ heard: nothing }),
		/**
		 * Run a command a key bound in the Editor names that is not the Editor's
		 * (DevHub's, an extension's, the person's `user:`): settles when it has
		 * run, rejects in its own words when it could not.
		 */
		runBoundCommand: call<(command: string, args: readonly string[]) => void>({
			heard: takes(["command", text], ["args", listOf(text)]),
		}),
		/**
		 * Put to the person whether the folder of this Editor's Workspace is
		 * trusted, which goes without something for want of it (`EditorSettingsWire.untrusted`):
		 * on the trust sheet, where alone it is answered. Settles once it is.
		 * `folder`: another repository's folder instead, which a server of the
		 * document waits for (`LspStanding.folder`); `null`: the Workspace's.
		 */
		askFolderTrust: call<(folder: string | null) => void>({
			heard: takes(["folder", nullable(text)]),
		}),
		/** Settings, at the language server to add for `language` (`:lsp add`). */
		addLanguageServer: call<(language: string) => void>({
			heard: takes(["language", text]),
		}),
		/**
		 * A pane command of this Editor's Workspace (`pane …`, the words after
		 * the name): a window split, closed, the keyboard to another place.
		 * Settles once the tree has answered, which the page has heard by then
		 * (`main/shell/documentOutbox.ts`); rejects in the tree's words. A close that would lose
		 * something asks the person (close anyway / cancel): it is their own.
		 * `byKey`: a key asked, so a locked tab's refusal is its mark.
		 */
		runEditorPane: call<(words: readonly string[], byKey: boolean) => void>({
			heard: takes(["words", listOf(text)], ["byKey", flag]),
		}),
		/**
		 * `:setglobal`, `:setlanguage`: a run-time value of a setting (`null`:
		 * dropped), global or (`language`) for that language, for every page.
		 * Answers the `runRevision` of the layers that have it, which are told
		 * before or after the answer; rejects with why not.
		 */
		setEditorSetting: call<
			(
				key: string,
				value: SettingValue | null,
				language: string | null,
			) => number
		>({ heard: settingTakes }),
		/**
		 * `--persist`: a setting written to its file (`null`: the key removed)
		 * as the Settings window writes it, its plain key or (`language`) that
		 * language's section, its run-time value there dropped. Rejects with why
		 * not.
		 */
		persistEditorSetting: call<
			(key: string, value: SettingValue | null, language: string | null) => void
		>({ heard: settingTakes }),
		/** Keep the session (debounced and written by main). */
		saveEditorSession: send<(session: string) => void>({
			heard: takes(["session", text]),
		}),
		/**
		 * `:!` and its kin: run each request as `sh -c` on the Workspace's
		 * machine, in its folder (`main/editorHost/shell.ts`). `id` is the
		 * page's, for `cancelShell`.
		 */
		runShell: call<
			(id: number, requests: readonly ShellRequest[]) => ShellOutcome
		>({
			heard: takes(["id", whole], ["requests", listOf(shellRequest)]),
		}),
		/** CTRL-C: stop what `runShell(id)` started. */
		cancelShell: send<(id: number) => void>({
			heard: takes(["id", whole]),
		}),
		/**
		 * A web page a language server asked the Editor to show
		 * (`window/showDocument`, a URI that is not a file): opened as a link
		 * clicked in this Workspace is, in its own browser; another scheme by
		 * the system. Rejects in the failure's words.
		 */
		openEditorLink: call<(url: string) => void>({
			heard: takes(["url", text]),
		}),
		/** An error or a warning to the person, in DevHub's notices (`EditorNoticeWire`). */
		reportEditorNotice: send<(notice: EditorNoticeWire) => void>({
			heard: takes(["notice", editorNotice]),
		}),
		/** The fact `key` no longer holds: its notice closes. */
		resolveEditorNotice: send<(key: string) => void>({
			heard: takes(["key", text]),
		}),
		/** A notice's button pressed, to be run by the page. */
		onEditorNoticeAction: push<EditorNoticeActionWire>(),
		/** The modified buffers' names, whenever they change: what a Workspace close asks about. */
		tellEditorModified: send<(names: readonly string[]) => void>({
			heard: takes(["names", listOf(text)]),
		}),
		/**
		 * The files main held for this page (`EditorOpenWire`), and those a
		 * `--wait` still follows. The page takes them once, when it has its
		 * session and listens to `onEditorOpen`: main says an open to a page
		 * only from then on, so none falls between.
		 */
		takeEditorOpens: call<() => EditorOpensWire>({ heard: nothing }),
		/** A file main opens here, once the page has taken those held. */
		onEditorOpen: push<EditorOpenWire>(),
		/** A file a `--wait` follows is closed here: the waiting `devhub` returns. */
		tellEditorClosed: send<(path: string) => void>({
			heard: takes(["path", absolutePath]),
		}),
		/** The page's windows, whenever they or their labels or refusals change. */
		tellEditorWindows: send<(windows: readonly EditorWindowWire[]) => void>({
			heard: takes(["windows", listOf(editorWindow)]),
		}),
		/**
		 * What the tree asked about the page's windows and main held for it:
		 * taken as the opens are, and `onEditorPaneAsk` says each from then on.
		 */
		takeEditorPaneAsks: call<() => readonly EditorPaneAskWire[]>({
			heard: nothing,
		}),
		/** What the tree asks about the page's windows, once it has taken those held. */
		onEditorPaneAsk: push<EditorPaneAskWire>(),
		answerEditorPane: send<(id: number, answer: EditorPaneAnswerWire) => void>({
			heard: takes(["id", whole], ["answer", paneAnswer]),
		}),
		/** Hot exit: keep this modified buffer as it is now (`main/editorHost/hotExit.ts`). */
		backupEditorBuffer: send<(backup: EditorBackupWire) => void>({
			heard: takes(["backup", hotExitBackup]),
		}),
		/** Hot exit: buffer `number` no longer needs keeping (written, undone, dropped). */
		discardEditorBackup: send<(number: number) => void>({
			heard: takes(["number", whole]),
		}),
		/**
		 * Main asks for what the page has not sent yet (quitting, or its page
		 * about to be discarded): send it, then `editorFlushed`.
		 */
		onEditorFlush: push<undefined>(),
		/**
		 * Everything is sent: with each window's view, the buffers' and windows'
		 * settings and the file tree as it is, for the page made again.
		 */
		editorFlushed: send<
			(
				views: readonly EditorViewWire[],
				settings: LocalValues,
				fileTree: EditorFileTreeViewWire,
			) => void
		>({
			heard: takes(
				["views", listOf(view)],
				["settings", localSettings],
				["fileTree", fileTree],
			),
		}),
		onEditorShowExtension: push<EditorShowExtensionWire>(),
		/** `toggle_markdown_preview`: the Markdown preview's window, opened or closed. */
		onEditorToggleMarkdownPreview: push<undefined>(),
		/**
		 * `open_in_builtin_browser` / `open_in_system_browser`: the current
		 * window's file, when it is an HTML file, goes to `openEditorFileInBrowser`.
		 */
		onEditorOpenInBrowser: push<BrowserOpener>(),
		/**
		 * The Editor's HTML file `path`, on the Workspace's machine, in this
		 * Workspace's built-in browser or the system browser. Rejects, with the
		 * reason, when the machine is not this Mac or the file is not HTML.
		 */
		openEditorFileInBrowser: call<(path: string, where: BrowserOpener) => void>(
			{
				heard: takes(
					["path", text],
					["where", by(isBrowserOpener, "a browser")],
				),
			},
		),
		/** The Markdown preview's links and pictures, on the Workspace's machine. */
		resolveEditorPaths: embeds.resolvePaths,
		readEditorEmbed: embeds.readEmbedFile,
		editorEmbedSignature: embeds.embedSignature,
		/** A question in DevHub's quick pick: the row's index, the text typed, or -1 when cancelled. */
		askEditor: call<(request: QuickPickRequestWire) => number | string>({
			heard: takes(["request", quickPickRequest]),
		}),
	},
	"editor",
);
