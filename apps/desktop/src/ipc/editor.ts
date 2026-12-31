/**
 * What an Editor and main say to each other (`docs/editor.md` "The page"):
 * each Editor of the window's document, by its instance (`EDITOR_CALLS`; its
 * files are `editorFiles.ts`'s), and what all of them draw with, which the
 * document keeps once for them all, its command line and its code views too
 * (`EDITORS_CALLS`).
 */

import type { ExtensionKey } from "../model/extensionKey.js";
import type { BufferId, BufferStart } from "../model/editorIds.js";
import type { PageId } from "../model/ids.js";
import type { WorkspaceId } from "../model/ids.js";
import type { EditorWindow } from "../model/editorSession.js";
import type { MonospaceFont } from "../model/fontFamily.js";
import type { ShellOutcome, ShellRequest } from "../model/shellRequest.js";
import type { EditorFileAt } from "../model/editorFileAt.js";
import { type BrowserOpener, isBrowserOpener } from "../model/fileOpeners.js";
import type { EditorKeybindings } from "../model/keybindings.js";
import type {
	GlobalLayers,
	LocalValues,
	LayerValues,
	SettingGiven,
} from "../model/settingLayers.js";
import type { Notice, NoticeButton } from "../model/notice.js";
import type { EditorTheme } from "../model/themes/monacoTheme.js";
import { call, family, nothing, push, send, state } from "./calls.js";
import { boundCommand } from "./boundCommand.js";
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
	kinds,
	finite,
	flag,
	listOf,
	mapOf,
	noticeButton,
	noticeWith,
	nullable,
	oneOf,
	optional,
	page,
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
import {
	quickPickRequest,
	type PickAnswer,
	type QuickPickRequestWire,
} from "./quickPick.js";

export interface EditorSettingsWire extends Required<GlobalLayers> {
	/**
	 * The extensions' settings from each Workspace's settings tree (its own
	 * files over the person's, as trust lets them), by Workspace id: a
	 * Workspace's page reads these in place of the person's.
	 */
	readonly workspaces: Readonly<Record<WorkspaceId, LayerValues>>;
	/** What a Workspace goes without for want of its folder's trust (language servers, its own settings files), and why, in words: by Workspace id. */
	readonly untrusted: Readonly<Record<WorkspaceId, string>>;
}

export interface EditorThemeWire {
	readonly theme: EditorTheme;
	readonly font: MonospaceFont;
}

export const EDITORS_CALLS = family(
	"editors",
	{
		/** None before main has published one. */
		onEditorTheme: state<EditorThemeWire>(),
		/**
		 * The settings' global layers: an Editor's, and those of the command line
		 * the document opens itself (`open_command_line`).
		 */
		onEditorSettings: state<EditorSettingsWire>(),
		/** Every Editor's and every code view's. */
		onEditorKeybindings: state<EditorKeybindings>(),
	},
	"window",
);

export interface EditorStartWire {
	readonly workspaceId: WorkspaceId;
	readonly root: string;
	/** The Workspace machine's home directory (`~` in file names). */
	readonly home: string;
	/**
	 * The Workspace's machine when it is not this Mac (an SSH or Tailscale
	 * host), as a sentence names it: a file dropped from this Mac's Finder
	 * cannot be opened there (`editor/page/drops.ts`). Absent: this Mac.
	 */
	readonly remote?: string;
	/** As `serializeSession` wrote it, kept by main (`main/editorHost/session.ts`). */
	readonly session?: string;
	/**
	 * Its buffers' and windows' own values as its page was last discarded
	 * (`OptionStore.locals`): kept in memory for this run.
	 */
	readonly settings?: LocalValues;
	readonly commands: readonly EditorCommandWire[];
	readonly hotExit?: readonly EditorHotExitBufferWire[];
	/**
	 * Where each window was scrolled when this Workspace's page was last
	 * discarded (`main/shell/livePages.ts`): kept in memory for this run.
	 */
	readonly views?: readonly EditorViewWire[];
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

/**
 * As its page went: `state` is Monaco's `ICodeEditorViewState`, of the `buffer`
 * it showed.
 */
export interface EditorViewWire {
	readonly windowId: PageId;
	readonly bufferId: BufferId;
	readonly state: unknown;
}

export interface EditorShowExtensionWire {
	readonly repository: ExtensionKey;
	readonly what: "info" | "log";
}

/** The new window a file is opened in: what `:sp`, `:vs` and `:tabe` make. */
export type OpenSplit = "horizontal" | "vertical" | "tab";

/**
 * A file main opens in the Editor (`docs/editor.md` "Opening a file from
 * outside"). `wait`: a `devhub --wait` follows it (`tellEditorClosed`).
 */
export interface EditorOpenWire extends EditorFileAt {
	readonly wait: boolean;
	/** An extension's `editor.open`. */
	readonly split?: OpenSplit;
	/**
	 * `false`: an Agent's open, which never takes the person's keyboard. Absent: a
	 * person's.
	 */
	readonly focus?: false;
}

/** What a new Editor window shows first. */
export type WindowStart =
	| BufferStart
	| { readonly kind: "files" }
	/** Its buffer, the cursor where asked. */
	| ({ readonly kind: "file" } & EditorFileAt);

/**
 * A new Editor window. `fromId`: the window it is split from, whose cursors it
 * takes. Without `on` it shows that window's buffer, else a new empty one.
 */
export interface NewEditorWindow {
	readonly on?: WindowStart;
	readonly fromId?: PageId;
}

/**
 * What the tree asks of an Editor page about its windows.
 *
 * `save`: without `windows` every modified buffer; answered once every one is
 * written, or with what was not. `force`: a modified buffer no window shows any
 * more is dropped.
 */
export type PlaceAsk =
	/** `window`: the page it is. */
	| ({ readonly kind: "open"; readonly windowId: PageId } & NewEditorWindow)
	| {
			readonly kind: "save";
			readonly windowIds?: readonly PageId[];
	  }
	| {
			readonly kind: "close";
			readonly windowIds: readonly PageId[];
			readonly force: boolean;
	  };
export type EditorPaneAskWire = PlaceAsk & { readonly id: number };

const paneAnswer = kinds("kind", { done: {}, refused: { message: text } });
export type EditorPaneAnswerWire = Taken<typeof paneAnswer>;

export interface EditorOpensWire {
	readonly opens: readonly EditorOpenWire[];
	readonly waited: readonly string[];
}

const shellRequest = recordOf<ShellRequest>({
	command: text,
	stdin: optional(text),
	machine: optional(oneOf(true)),
	paths: optional(listOf(such(text, (path) => !path.includes("\0"), "a path"))),
});

/**
 * Something the Editor page tells the person (`docs/editor.md` "The
 * chrome"): an error or a warning, raised in DevHub's notices as every
 * other (`main/shell/noticeBoard.ts`). Main keeps it under the page.
 */
export interface EditorNoticeWire extends Notice<NoticeButton> {
	/**
	 * A fact of the document's, the same in every Editor (the person's bindings
	 * against the Editor's commands): one notice for all of them, held while any
	 * page says it, until `resolveEditorNotice(key)`; absent, an event (a search
	 * that found nothing). One page's own (a buffer whose file changed on disk) is
	 * that page's notice (`docs/page-notices.md`).
	 */
	readonly key?: string;
	/**
	 * Pressing one is told back to the page (`onEditorNoticeAction`) by the
	 * notice's `handle` and the button's index.
	 */
	readonly actions?: readonly NoticeButton[];
	readonly handle?: string;
}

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

const editorWindow = recordOf<EditorWindow>({
	id: page,
	number: whole,
	label: text,
	bufferId: whole,
	modified: optional(oneOf(true)),
	file: optional(workspaceFile),
	files: optional(oneOf(true)),
});

const view = recordOf<EditorViewWire>({
	windowId: page,
	bufferId: whole,
	state: anything,
});
const localSettings = recordOf<LocalValues>({
	buffers: listOf(record({ id: whole, values: mapOf(scalar) })),
	windows: listOf(record({ id: page, values: mapOf(scalar) })),
});
const fileTree = recordOf<EditorFileTreeViewWire>({
	root: text,
	expanded: listOf(text),
	cursor: optional(text),
	scrollTop: finite,
});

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
		/** For the Editor's own Workspace. */
		runBoundCommand: boundCommand(),
		/**
		 * Put to the person whether the folder of this Editor's Workspace is
		 * trusted, which goes without something for want of it (`EditorSettingsWire.untrusted`).
		 * Settles once it is answered.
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
		 * `words`: those after `pane`. Rejects in the tree's words. A close that
		 * would lose something asks the person. `byKey`: a key asked, so a locked
		 * tab's refusal is its mark.
		 */
		runEditorPane: call<(words: readonly string[], byKey: boolean) => void>({
			afterSaid: true,
			heard: takes(["words", listOf(text)], ["byKey", flag]),
		}),
		/**
		 * `:setglobal`, `:setlanguage`: `SettingsOwner.setRun` (`null`: the value
		 * dropped). The layers that have it are told before or after the answer.
		 */
		setEditorSetting: call<(...setting: SettingGiven) => number>({
			heard: settingTakes,
		}),
		/**
		 * `--persist`: `SettingsOwner.persist` (`null`: the key removed).
		 */
		persistEditorSetting: call<(...setting: SettingGiven) => void>({
			heard: settingTakes,
		}),
		/** Debounced and written by main. */
		saveEditorSession: send<(session: string) => void>({
			heard: takes(["session", text]),
		}),
		/** `id` is the page's, for `cancelShell`. */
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
		 * What a language server asked the Editor to show (`window/showDocument`)
		 * that is not a file: opened as a link clicked in this Workspace is. Rejects
		 * in the failure's words.
		 */
		openEditorLink: call<(url: string) => void>({
			heard: takes(["url", text]),
		}),
		reportEditorNotice: send<(notice: EditorNoticeWire) => void>({
			heard: takes(["notice", editorNotice]),
		}),
		resolveEditorNotice: send<(key: string) => void>({
			heard: takes(["key", text]),
		}),
		onEditorNoticeAction: push<EditorNoticeActionWire>(),
		/** The modified buffers' names, whenever they change: what a Workspace close asks about. */
		tellEditorModified: send<(names: readonly string[]) => void>({
			heard: takes(["names", listOf(text)]),
		}),
		/**
		 * Those main held for this page, and those a `--wait` still follows; taken
		 * once (`docs/editor.md`, "The bridge").
		 */
		takeEditorOpens: call<() => EditorOpensWire>({ heard: nothing }),
		onEditorOpen: push<EditorOpenWire>(),
		/** A file a `--wait` follows is closed here: the waiting `devhub` returns. */
		tellEditorClosed: send<(path: string) => void>({
			heard: takes(["path", absolutePath]),
		}),
		/** The page's windows, whenever they or their labels or refusals change. */
		tellEditorWindows: send<(windows: readonly EditorWindow[]) => void>({
			heard: takes(["windows", listOf(editorWindow)]),
		}),
		/**
		 * Taken as the opens are (`takeEditorOpens`), and `onEditorPaneAsk` says each
		 * from then on.
		 */
		takeEditorPaneAsks: call<() => readonly EditorPaneAskWire[]>({
			heard: nothing,
		}),
		onEditorPaneAsk: push<EditorPaneAskWire>(),
		answerEditorPane: send<(id: number, answer: EditorPaneAnswerWire) => void>({
			heard: takes(["id", whole], ["answer", paneAnswer]),
		}),
		/** Hot exit: keep this modified buffer as it is now. */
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
		/** Everything is sent; what comes with it is for the page made again. */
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
		 * Rejects, with the reason, when the machine is not this Mac or the file is
		 * not HTML.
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
		askEditor: call<(request: QuickPickRequestWire) => PickAnswer>({
			heard: takes(["request", quickPickRequest]),
		}),
	},
	"editor",
);
