/**
 * `@devhub/api`: the API a DevHub extension's parts are written against
 * (`docs/extensions.md`, "The API").
 *
 * An extension is made of parts, each placed by role (`ui`, `machine`,
 * `toolchain`). Every part's module exports `activate(ctx)` (and optionally
 * `deactivate()`), and gets the same `ExtensionContext`. What differs is
 * `ctx.place` and which capabilities the person granted.
 *
 * **Every member is a message.** Nothing here reaches into DevHub: each
 * member of `ExtensionContext` (and of the handles it gives out) is a
 * message from the part to DevHub's broker, or a subscription to messages
 * the broker sends back. Its doc names the capability it needs; one that is
 * not granted rejects (or, for a synchronous member, throws) with a
 * `PermissionError`. A part never depends on how the messages travel, so a
 * part kind that is not Node (a Web Worker today, WASM later) gets the same
 * API.
 *
 * **Positions are DevHub's**, the Editor's: one-based lines, one-based
 * columns counting UTF-16 code units, a range's end exclusive (Monaco's
 * `IPosition`/`IRange`). LSP's, which `languages` carries as they are, are
 * zero-based.
 *
 * **Files are named in the part's own place**: a `toolchain` part names
 * the container's paths, a `machine` part the machine's, and DevHub maps
 * them. A `ui` part, which has no place of its own, names the machine's.
 *
 * **In the Editor a part reaches its Workspace's folder** and nothing else:
 * by where a file really is (links followed), for every member that takes or
 * gives one. A `toolchain` part in a container reaches the folders the
 * container mounts. A file from anywhere else that the person has open is
 * theirs alone: no member lists it, reads it, changes it, marks it or tells
 * of it, and one that names it is refused. `languages` alone sees more: a
 * part's own server is given what the person opens in its languages.
 *
 * At run time the hosts provide this module: an extension's bundle marks
 * `@devhub/api` and `@devhub/api/std/*` external. Its only values are
 * `apiVersion` and `PermissionError`; everything else is types.
 */

// ---- the module a part exports ---------------------------------------------------------

/** The extension API version this file describes: a manifest's `apiVersion`. */
export declare const apiVersion: 5;

/** What a part's bundled file exports. */
export interface PartModule {
  /** Runs once per part instance, on the first event or call that needs it. */
  activate(ctx: ExtensionContext): void | Promise<void>;
  /** Runs when its host stops or the extension is disabled; the process is killed 5 s later. */
  deactivate?(): void | Promise<void>;
}

// ---- small shared shapes ---------------------------------------------------------------

/** Undoes a registration or a subscription. */
export interface Disposable {
  dispose(): void;
}

/** Where a part runs (`docs/extensions.md`, "Roles"). */
export type PartRole = "ui" | "machine" | "toolchain";

/** A capability the manifest declares and the person grants (`docs/extensions.md`, "Capabilities"). */
export type Capability =
  | "ui.read"
  | "ui.notify"
  | "ui.ask"
  | "page"
  | "editor.read"
  | "editor.write"
  | "terminal"
  | "layout"
  | "languages"
  | "clipboard.write"
  | "browser.open"
  | "links"
  | "settings.read"
  | "settings.write"
  | "workspaces"
  | "workspaces.attach"
  | "agents.send"
  | "links.open"
  | "browser.pick"
  | "clipboard.read"
  | "secrets"
  | "host.fs"
  | "host.exec"
  | "host.net";

/**
 * A theme role: what a colour means, never a colour. `tone`, decorations
 * and diagnostics name one; `ui.theme()` answers the colour of each.
 */
export type Role =
  | "error"
  | "warning"
  | "info"
  | "hint"
  | "added"
  | "removed"
  | "changed"
  | "accent";

/** A position in a file: one-based line, one-based UTF-16 column. */
export interface Pos {
  readonly lineNumber: number;
  readonly column: number;
}

/** From the start position up to (not including) the end position. */
export interface Range {
  readonly startLineNumber: number;
  readonly startColumn: number;
  readonly endLineNumber: number;
  readonly endColumn: number;
}

/** Replace `range` (in the text before any of the edits) by `text`. */
export interface TextEdit {
  readonly range: Range;
  readonly text: string;
}

/** A problem an extension reports in a file; it joins the language servers' in `]d` and the counts. */
export interface Diagnostic {
  readonly range: Range;
  readonly severity: "error" | "warning" | "info" | "hint";
  readonly message: string;
  readonly code?: string;
}

/**
 * A container, by what survives a rebuild (`docs/container-workspaces.md`,
 * "The attachment"): its name, a Compose service, or a dev container's
 * configuration file on the machine.
 */
export type ContainerRef =
  | { readonly by: "name"; readonly name: string }
  | {
      readonly by: "compose";
      readonly project: string;
      readonly service: string;
    }
  | { readonly by: "devcontainer"; readonly configFile: string };

/** A Workspace's facts. */
export interface WorkspaceInfo {
  readonly id: string;
  readonly label: string;
  /** Its folder, in the asking part's place (the machine's path for a `ui` part). */
  readonly folder: string;
  /** This Mac, or the SSH host by its DevHub name. */
  readonly machine:
    | { readonly kind: "local" }
    | { readonly kind: "ssh"; readonly host: string };
  /** Its toolchain container, when it has one. */
  readonly container?: ContainerRef;
}

/**
 * The Editor page's current window, mapped into the asking part's place. A
 * window on a file beyond the part's reach is none: `ui.active()` is then
 * `undefined`, as with no window.
 */
export interface ActiveEditor {
  readonly workspace: WorkspaceInfo;
  readonly file: string;
  readonly languageId: string;
  readonly version: number;
  /** Every cursor's selection, the primary first; an empty range is a cursor. */
  readonly selections: readonly Range[];
  readonly mode: "normal" | "insert" | "visual" | "replace" | "cmdline";
  /**
   * This extension's settings in effect for this document, by name: the
   * value and where it comes from, in fixed English words (`this buffer`,
   * `this window`, `markdown, editor-settings.toml`, `markdown, set for
   * this run`, `set for this run`, `editor-settings.toml`, `the default`),
   * not the Japanese `:set` shows the person.
   * `ui.onDidChangeActive` tells a change of them too.
   */
  readonly settings: {
    readonly [name: string]: {
      readonly value: boolean | number | string;
      readonly from: string;
    };
  };
}

/**
 * What the theme is, the colour (a CSS colour) of each role, and the
 * Editor's font: DevHub's monospace family (a CSS `font-family` list) and
 * size in CSS pixels, `[appearance] terminal_font_family` and
 * `terminal_font_size`, what a `codeView` draws in. `ui.onDidChangeTheme`
 * tells a change of any of them.
 */
export interface Theme {
  readonly kind: "light" | "dark";
  readonly roles: Readonly<Record<Role, string>>;
  readonly font: { readonly family: string; readonly size: number };
}

/** A JSON value: what crosses between parts and what storage keeps. */
export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };

// ---- errors ----------------------------------------------------------------------------

/**
 * A member was used whose capability this part does not have: not declared,
 * not approved, or, for a part off this Mac, not granted for its host.
 */
export declare class PermissionError extends Error {
  readonly name: "PermissionError";
  readonly capability: Capability;
  /**
   * For a part off this Mac refused a host-sensitive capability: the line
   * under `[extensions."owner/repo".hosts]` in `settings.toml` that would
   * grant it, as `"build-box" = ["clipboard.read"]`.
   */
  readonly hostsLine?: string;
}

// ---- the context -----------------------------------------------------------------------

/** What every part gets. */
export interface ExtensionContext {
  readonly extension: {
    readonly name: string;
    readonly version: string;
    /** The extension's unpacked directory in this part's place. */
    readonly directory: string;
  };
  readonly place: {
    readonly role: PartRole;
    /** The Workspace's folder as this place sees it; absent for a `ui` part. */
    readonly root?: string;
  };
  /** `machine` and `toolchain` parts: the Workspace they serve. */
  readonly workspace?: Workspace;
  /** Other Workspaces, and a `ui` part's way to any one (`workspaces`). */
  readonly workspaces: Workspaces;
  /**
   * Another part of this extension, by role; reached through the broker. A
   * `machine` or `toolchain` part reaches its own Workspace's. A `ui` part
   * names the Workspace whose part it reaches (`workspace`: one with this
   * extension's page open, else refused); without it, the Workspace whose
   * page last activated the `ui` part.
   */
  part(role: PartRole, options?: { readonly workspace?: string }): PartHandle;
  /** What other parts of this extension may call (`part(role).call(method, …)`). */
  handle(
    method: string,
    fn: (...args: Json[]) => Json | void | Promise<Json | void>,
  ): Disposable;
  /**
   * The extension's settings, declared in its manifest as DevHub's own
   * settings are (`<name>.<setting>` to `:set`): each one's value in
   * effect, this run's (`:setglobal`, `:setlanguage`, `settings.set`) over
   * the settings tree's (`[<name>] <setting> = …` and
   * `[language.<id>.<name>] <setting> = …` in `editor-settings.toml` or the
   * Workspace's files; a `ui` part reads the person's), else the
   * manifest's default.
   */
  readonly settings: Settings;
  /** The extension's own storage, DevHub-wide, kept by DevHub on this Mac. */
  readonly storage: Storage;
  /** The manifest's secret slots this part is named for (`secrets`). */
  readonly secrets: Secrets;
  /** What runs the commands the manifest declares. */
  readonly commands: Commands;
  /** The panes of the Workspace on screen. */
  readonly layout: Layout;
  /** The extension's page (`page`, a `ui` part's). */
  readonly pages: Pages;
  /** A web frame's files served from this part's place. */
  readonly frames: Frames;
  readonly agents: Agents;
  readonly links: Links;
  readonly ui: Ui;
  readonly clipboard: Clipboard;
  readonly browser: Browser;
  /** This Mac's files, programs and network, by what the manifest declares. */
  readonly host: Host;
  /** This part's own declared language servers (`languages`). */
  readonly languages: Languages;
  /**
   * Lines in the extension's log buffer (`extension_log:<owner/repo>` on the
   * command line); secrets DevHub handed out are redacted.
   */
  readonly log: Log;
}

export interface Workspaces {
  /** Every open Workspace, Scratch and the Orchestrator's included. `workspaces`. */
  list(): Promise<readonly WorkspaceInfo[]>;
  /** One Workspace by id. `workspaces`; rejects for an id that is not open. */
  get(id: string): Promise<Workspace>;
  /** A Workspace opened: told once for each, when its Editor page is first there. `workspaces`. */
  onDidOpen(fn: (workspace: WorkspaceInfo) => void): Disposable;
}

export interface PartHandle {
  /** Calls `method` that the part of that role `handle`d; activates it first when needed. */
  call<T extends Json | void = Json>(
    method: string,
    ...args: Json[]
  ): Promise<T>;
}

export interface Settings {
  /**
   * A setting's value in effect: the global one, or (`at`) for the buffers
   * of a language, which is that language's value when one is set (a
   * setting whose manifest declares the `language` scope) and the global
   * one otherwise. A buffer's own value (`:setbuffer`) is the Editor
   * page's: `ui.active()` says the values in effect for its document.
   * Synchronous: the host holds the extension's settings, given at
   * activation and on each change, so this is not a round trip. Throws for
   * a name the manifest does not declare.
   */
  get<T extends Json>(name: string, at?: { readonly languageId: string }): T;
  /**
   * Set a setting for this run, as `:setglobal` (or, `at` a language,
   * `:setlanguage` for that language) does: DevHub's one run-time layer,
   * which every Editor and `:set` show; or, `at` a file, as `:setbuffer`
   * in that file's buffer does, in the Editor whose current window
   * `ui.active()` reads (`file` as it names it). `undefined` drops it, so
   * the value under it shows through. Gone when DevHub quits (a buffer's,
   * when the buffer goes). Rejects for a name the manifest does not
   * declare, a value its type refuses, a scope it does not admit, or a
   * file with no buffer in that Editor.
   */
  set(
    name: string,
    value: boolean | number | string | undefined,
    at?: { readonly languageId: string } | { readonly file: string },
  ): Promise<void>;
  /** A value `get` gives changed (a file, this run's, a manifest). */
  onDidChange(fn: () => void): Disposable;
}

export interface Storage {
  get<T extends Json>(key: string): Promise<T | undefined>;
  /** `undefined` removes the key. */
  set(key: string, value: Json | undefined): Promise<void>;
}

export interface Secrets {
  /** The value of a declared slot, or `undefined` when settings map it to no stored secret. `secrets`. */
  get(slot: string): Promise<string | undefined>;
  /** Writes the slot's mapped secret; refused under 4 characters, which DevHub cannot mask. `secrets`. */
  set(slot: string, value: string): Promise<void>;
}

export interface Commands {
  /**
   * A palette entry's command (`command.palette`): run with no arguments; if it
   * needs input it asks (`ui.input`, `ui.pick`), and the Editor's current file
   * and cursor are `ui.active()`. An Editor extension's `:{Ex} {id} args…`
   * passes the words after the id. A `command.task` or `command.fileTree`
   * entry's command is run with no words and what it was chosen on (`context`).
   */
  register(
    id: string,
    run: (
      args: readonly string[],
      context?: CommandContext,
    ) => void | Promise<void>,
    options?: CommandOptions,
  ): Disposable;
}

/**
 * The layout of a Workspace, the one the part serves or, for a `ui` part, the
 * one on screen: its tabs and panes, through the
 * `pane` command (`devhub --tell pane --help` lists its forms; a key bound
 * to a `pane …` line runs the same). What it answers has the names of what
 * is open included: a terminal's or a page's title, a file's name.
 */
export interface Layout {
  /**
   * Run one `pane` command, given as its words after `pane`, as the person:
   * `["list"]`, `["split", "right", "--size", "40%"]`, `["zoom", id]`,
   * `["focus", id]`. Answers what it said and its data (what `--json`
   * prints: for `list`, `panes`, each with its `id`, `kind`, `tab`,
   * `onScreen`, `focused`, `zoomed`, `width` and `height`). A command
   * that is refused rejects with its reason. `layout`; with `--workspace`
   * naming another Workspace `workspaces` too, and with a command or an Agent
   * for the new pane `terminal` too, held to where `terminal.run` may run one.
   */
  pane(words: readonly string[]): Promise<PaneResult>;
}

/** What a `pane` command answered. */
export interface PaneResult {
  readonly message: string;
  readonly data: Json;
}

/** What a registered command says of itself, and how it completes. */
export interface CommandOptions {
  /**
   * What it does, one line: the command line's completion and `--help` say
   * it (`commands.ts`'s `user:` commands; a palette entry's title is its
   * manifest's).
   */
  readonly title?: string;
  /** The words that may come next, given those typed after the id so far. */
  complete?(
    args: readonly string[],
  ): readonly string[] | Promise<readonly string[]>;
}

/**
 * What an entry of DevHub's UI was chosen on. Tell them by key (`"task" in
 * context`).
 */
export type CommandContext = TaskCommandContext | FileTreeCommandContext;

/** A `command.task` entry's: the task it was chosen on. */
export interface TaskCommandContext {
  readonly task: TaskContext;
}

/** A `command.fileTree` entry's: the file tree's right-click menu. */
export interface FileTreeCommandContext {
  readonly fileTree: FileTreeContext;
}

/**
 * The file tree's root and the rows the menu was opened on (one today: the
 * tree selects one row), absolute paths in the part's place. An entry chosen
 * on a row outside the Workspace's folder is refused to the person, and a tree
 * that shows more than that folder has the folder for its root here.
 */
export interface FileTreeContext {
  readonly root: string;
  readonly paths: readonly string[];
}

/**
 * A task of DevHub's (the Orchestrator's). What more the entry needs it asks
 * with its capabilities.
 */
export interface TaskContext {
  /** As the person and `devhub --tell` call it: `%12` is 12. */
  readonly number: number;
  /** The Workspace of its first Agent with one open, if any (`when: { taskHas: "workspace" }`). */
  readonly workspace?: string;
  /** Its controlling Issue. */
  readonly issue?: TaskItem;
  /** Its Issue's pull requests (`when: { taskHas: "pr" }`: at least one). */
  readonly prs: readonly TaskItem[];
}

/** An Issue or a pull request: `repo` is `owner/name`. */
export interface TaskItem {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
}

export interface Pages {
  /**
   * The page was opened, as a pane of `workspace`. `page`. `fn` failing (a
   * rejected promise too) before the page has rendered is said in the
   * page's place, with a button that opens it again.
   */
  onOpen(fn: (page: Page, workspace: WorkspaceInfo) => void): Disposable;
  /**
   * Shows the extension's page in `workspace`: its pane there, else a new
   * pane right of the focused one, opening the page if it was not
   * (`onOpen` is told then); as the person's `show_page:<owner/repo>`.
   * `page`; a Workspace other than a part's own also needs `workspaces`.
   */
  show(workspace: string): Promise<void>;
}

export interface Frames {
  /**
   * Serves the files under `directory` (in this part's place) to web frames,
   * and answers the source a `frame` node names.
   */
  serve(directory: string): Promise<FrameSource>;
}

/** An open Agent, as a page names it. */
export type AgentInfo = { readonly id: string; readonly name: string };

export interface Agents {
  /**
   * The Agent beside a Workspace: the one with the keys when it is that
   * Workspace's, else the one of it last with them, else its only Agent; or
   * none. What a send goes to unless the person chose another. `ui.read`.
   */
  beside(workspace: string): Promise<AgentInfo | undefined>;
  /**
   * Every Agent of a Workspace, in the Sidebar's order: what a page offers
   * the person to choose a send's Agent from (the one `beside` answers
   * chosen first). `ui.read`.
   */
  list(workspace: string): Promise<readonly AgentInfo[]>;
  /**
   * Queues `text` for the Agent as the person's words, confirmed: it wakes an
   * idle Agent and waits for a busy one's turn. `agents.send`.
   */
  send(agentId: string, text: string): Promise<void>;
  /**
   * What `list` or `beside` answers for a Workspace changed (an Agent
   * started, ended, took another name or place, or got the keys): ask again.
   * Told of the part's own Workspace; a `ui` part, of those its page is open
   * in. `ui.read`.
   */
  onDidChange(fn: (workspace: string) => void): Disposable;
}

export interface Links {
  /**
   * Takes a file link followed beside a Workspace's Agent before the Editor
   * does; answering `false` passes it on. A file from outside the Workspace's
   * folder is not offered. One extension holds it. `links`.
   */
  handleFile(
    fn: (
      workspace: WorkspaceInfo,
      file: string,
      line?: number,
    ) => boolean | Promise<boolean>,
  ): Disposable;
  /**
   * Follows a `devhub:` link (`devhub:agent/<id>`, `devhub:file/…`, …) as a
   * click on a link chip in DevHub does: an Agent's selected, a closed one
   * reopened when it can be, and a link that leads nowhere said by DevHub
   * as that click's notice. Resolves once followed or said; rejects only
   * for what is not a `devhub:` link (another scheme, longer than 8192
   * characters, not readable as one). `links.open`.
   */
  open(url: string): Promise<void>;
}

export interface Ui {
  /** `ui.notify`. */
  notify(kind: "info" | "warning" | "error", text: string): void;
  /** A question in the quick pick; `undefined` when dismissed. `ui.ask`. */
  ask<T extends string>(
    question: string,
    answers: readonly { readonly id: T; readonly label: string }[],
  ): Promise<T | undefined>;
  /** `ui.ask`. */
  input(prompt: string, initial?: string): Promise<string | undefined>;
  /** `ui.ask`. */
  pick<T extends Json>(
    items: readonly {
      readonly label: string;
      readonly description?: string;
      readonly value: T;
    }[],
  ): Promise<T | undefined>;
  /** `ui.read`. */
  active(): Promise<ActiveEditor | undefined>;
  /** `ui.read`. */
  onDidChangeActive(fn: (active: ActiveEditor | undefined) => void): Disposable;
  /** `ui.read`. */
  theme(): Promise<Theme>;
  /** `ui.read`. */
  onDidChangeTheme(fn: () => void): Disposable;
}

export interface Clipboard {
  /** `clipboard.write`. */
  write(text: string): Promise<void>;
  /** `clipboard.read`. */
  read(): Promise<string>;
}

export interface Browser {
  /** Opens an `http:` or `https:` URL in the person's browser; any other scheme rejects. `browser.open`. */
  open(url: string): Promise<void>;
  /**
   * Has the person pick one element of the page in front of the
   * Workspace's browser in DevHub, with DevHub's own picker (the browser
   * shown, the element under the pointer highlighted, the drawer saying
   * for which extension): the first click answers that element, and
   * picking ends. Resolves `undefined` when the person ends picking without
   * one (Esc, Cancel, the tab in front changing, another pick started).
   * Rejects with the reason where there is no web page in front, in a
   * secret container's tab, and for a Workspace the part does not serve.
   * The browser stays shown; an extension that wants its page seen again
   * shows it (`pages.show`), drawn anew if it was closed meanwhile, so
   * the part keeps what was picked. `browser.pick`.
   */
  pickElement(workspace: string): Promise<PickedElement | undefined>;
}

/**
 * An element the person picked (`browser.pickElement`): what finds it
 * again, taken in DevHub's own isolated world when it was clicked. Nothing
 * else of the page is given.
 */
export interface PickedElement {
  /** The page, as its tab showed it. */
  readonly url: string;
  readonly title: string;
  /** A CSS selector that matched this element alone (a test id, id, label or name; else a path from an anchored ancestor). */
  readonly selector: string;
  /** Its XPath from the document's root. */
  readonly xpath: string;
  /**
   * The iframes it is in, outermost first, each found in the document of the
   * one before; the selector and the XPath are then in the last one's
   * document. Absent when it is in the page's own.
   */
  readonly frames?: readonly {
    readonly selector: string;
    readonly xpath: string;
  }[];
  /** `button`, `div`, … */
  readonly tag: string;
  /** What it says (or its label, alt, placeholder, title), whitespace folded, at most 200 characters; never a field's value. */
  readonly text: string;
  /** Its box in the page's viewport, in CSS pixels, when it was picked. */
  readonly box: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}

export interface Host {
  /** `host.fs`, within the declared paths. */
  readFile(path: string): Promise<Uint8Array>;
  /** `host.fs`, within the declared paths. */
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
  /** Runs a declared program on this Mac, argv only. `host.exec`. */
  exec(argv: readonly string[]): Promise<{
    readonly code: number;
    readonly stdout: string;
    readonly stderr: string;
  }>;
  /** HTTP from this Mac to a declared origin. `host.net`. */
  fetch(
    url: string,
    init?: {
      readonly method?: string;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: string;
    },
  ): Promise<{
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
  }>;
}

/**
 * This part's own declared language servers (its manifest entry's
 * `servers`, by `id`), in its Workspace: custom messages both ways, and a
 * hook on DevHub's own traffic with them (`docs/language-servers.md`, "A
 * part talks to its own servers"). A `ui` part's servers run in DevHub on
 * this Mac, one per `id`, fed by every Workspace's Editor. Every member
 * needs `languages`. A server that is not running is refused with its
 * state.
 *
 * The server is given every document of its languages the person opens, also
 * files outside the Workspace's folder: the server and its hooks see their
 * text. No other member reaches those files.
 */
export interface Languages {
  /** A request to the server, its params as given (rust-analyzer's `rust-analyzer/expandMacro`). */
  sendRequest<T extends Json | void = Json>(
    server: string,
    method: string,
    params: Json,
  ): Promise<T>;
  sendNotification(server: string, method: string, params: Json): void;
  /** Answer the server's request `method`, one DevHub's client does not answer itself. */
  onRequest(
    server: string,
    method: string,
    fn: (params: Json) => Json | Promise<Json>,
  ): Disposable;
  /** Hear the server's notification `method` (beside DevHub, where it hears it too). */
  onNotification(
    server: string,
    method: string,
    fn: (params: Json) => void,
  ): Disposable;
  /**
   * See, and change, DevHub's own traffic with the server for `methods`
   * (not `initialize`, `initialized`, `shutdown`, `exit`,
   * `$/cancelRequest`). A hook that throws fails that message.
   */
  middleware(
    server: string,
    methods: readonly string[],
    hooks: LanguageMiddleware,
  ): Disposable;
  /**
   * What the server's item in the Editor's status bar says of it. Pressed, the
   * item runs the server's `statusCommand`, opens the extension's page in a
   * card over it (`statusPage`), or runs `:lsp info`. Until it is set again or
   * the part ends; `undefined` clears it.
   */
  setStatus(server: string, status: ServerStatus | undefined): void;
  /**
   * The server's notifications this part deliberately does not hear, each with
   * why (`{ "statusNotification": "the legacy form of didChangeStatus" }`):
   * DevHub takes them as heard, where one neither heard nor declared here is an
   * anomaly in the LSP trace (`docs/language-servers.md`, "The LSP trace"), and
   * `:lsp info` lists them with their reasons. The whole set, each call
   * replacing the last, until the part ends; `{}` clears it.
   */
  ignoreNotifications(
    server: string,
    methods: { readonly [method: string]: string },
  ): void;
  /**
   * Resolve how the server starts, each time it starts: `fn`
   * is given the launch DevHub would use (its declared command, or the
   * mason package's bin DevHub delivered, after the Workspace's settings,
   * such as `ruff.path`) and returns the one to use instead, or nothing
   * to keep it: a Python extension choosing the Workspace's `.venv/bin/ruff`
   * when there is one. It runs where the server runs, so paths are the
   * place's. A hook that throws fails the server, saying so. A machine or
   * toolchain part's only (a ui part's server is DevHub's). DevHub starts
   * the part before each start of its server, so a hook `activate`
   * registers is asked even for the first one.
   */
  resolveLaunch(
    server: string,
    fn: (
      launch: ServerLaunch,
    ) => ServerLaunchOverride | void | Promise<ServerLaunchOverride | void>,
  ): Disposable;
}

/** How a server would start. */
export interface ServerLaunch {
  /** The argv: the program, then its arguments. */
  readonly command: readonly string[];
  /** Set on top of the host's environment. */
  readonly env: { readonly [name: string]: string };
  /** The root it serves, as its place names it. */
  readonly root: string;
  /** The Workspace's settings and the server's own, as it is answered from them. */
  readonly settings: { readonly [key: string]: Json };
}

/** What `resolveLaunch` changes: the argv, the environment (added to), or both. */
export interface ServerLaunchOverride {
  readonly command?: readonly string[];
  readonly env?: { readonly [name: string]: string };
}

/** A part's word on its own server (`Languages.setStatus`). */
export interface ServerStatus {
  /** One short line, in the item's tooltip: `Not signed in`. */
  readonly text: string;
  /**
   * How it reads: the item's icon, in the theme's colour of that role (default
   * `"info"`).
   */
  readonly tone?: "info" | "warning" | "error";
  /** More, for the tooltip. */
  readonly detail?: string;
  /**
   * `false` withholds the server while this holds: DevHub asks it for no
   * feature, as if it provided none (a sign-in it lacks), rather than have each
   * key fail (default `true`). It is the server's whole state; per document, a
   * manifest's `enabledBy` names the boolean setting that gates serving, and a
   * document is served while both hold (`docs/language-servers.md`, "Serving
   * per document").
   */
  readonly serving?: boolean;
}

export interface LanguageMiddleware {
  /** A request or notification DevHub's client sends: the params to send (`undefined`: as they are). */
  send?(method: string, params: Json): Json | void | Promise<Json | void>;
  /**
   * A result of DevHub's request, or a notification the server sent, before
   * DevHub reads it: what DevHub reads (`undefined`: as it is).
   */
  receive?(method: string, value: Json): Json | void | Promise<Json | void>;
}

export interface Log {
  info(text: string): void;
  error(text: string): void;
}

// ---- a Workspace -----------------------------------------------------------------------

export interface Workspace {
  readonly info: WorkspaceInfo;
  readonly editor: Editor;
  /** The extension's storage for this Workspace (its folder and machine), kept on this Mac. */
  readonly storage: Storage;
  readonly settings: WorkspaceSettings;
  readonly terminal: Terminal;
  /** Attaches a container that has the Workspace's folder as its toolchain (`docs/container-workspaces.md`), once the person agrees; rejects when they do not. `workspaces.attach`. */
  attachContainer(ref: ContainerRef): Promise<void>;
}

/**
 * A Workspace's settings tree: its files, lowest first,
 * `editor-settings.toml` < `.vscode/settings.json` < `.devhub/editor-settings.toml`
 * (the person's, beside DevHub's `settings.toml`; VS Code's, JSON with
 * comments; DevHub's, in the Workspace's folder), read as one tree, the
 * later winning. A top-level dotted key and a nested one are the same setting
 * (`"python.analysis.typeCheckingMode"`). What its language servers are
 * answered from, over a part's own defaults for its server.
 */
export interface WorkspaceSettings {
  /** A setting or a section (`"python.analysis"`), or all of them; `undefined` where there is none. `settings.read`. */
  get<T extends Json = Json>(section?: string): Promise<T | undefined>;
  /**
   * Write a setting to `.devhub/editor-settings.toml` (edited in place; never
   * `.vscode/settings.json` nor `editor-settings.toml`); `undefined`
   * removes it, and `null` is refused (TOML has none). The Workspace's
   * servers and every `onDidChange` hear it. `settings.write`.
   */
  set(key: string, value: Json | undefined): Promise<void>;
  /** The settings changed (DevHub wrote them, `editor-settings.toml` was edited, or a read found them changed): the whole tree. `settings.read`. */
  onDidChange(
    fn: (settings: { readonly [key: string]: Json }) => void,
  ): Disposable;
}

export interface Terminal {
  /**
   * A window in the Workspace's terminal running `argv`, on its machine or in
   * its toolchain; `in` left out is where the part runs (a `toolchain` part:
   * the toolchain, any other: the machine). `terminal`, for the place the part
   * runs in; a remote part's program anywhere else needs `host.exec`, its
   * grant for that host and the program among its `host.exec` programs.
   */
  run(
    argv: readonly string[],
    options?: {
      readonly title?: string;
      readonly in?: "machine" | "toolchain";
    },
  ): Promise<void>;
}

/** One open buffer. */
export interface DocumentInfo {
  readonly file: string;
  readonly languageId: string;
  readonly version: number;
  readonly modified: boolean;
}

export interface Editor {
  /** Opens `file`, one of the Workspace's folder; `reveal` also shows the Workspace's Editor page (beside its Agent, or in the Workspace's own view). `editor.write`. */
  open(
    file: string,
    options?: {
      readonly at?: Pos;
      readonly split?: "horizontal" | "vertical" | "tab";
      readonly reveal?: boolean;
    },
  ): Promise<void>;
  /** The open buffers of the Workspace's files. `editor.read`. */
  documents(): Promise<readonly DocumentInfo[]>;
  /**
   * The buffer's text, else the file's (`version` then `undefined`), read as
   * the Editor would open it. A buffer's is its lines, every one ended, the
   * last one too, and that is the text its version, its edits and its changes
   * count: applying what `onDidChange` tells to it keeps it. `finalLineEnd`
   * says whether the file has the last line's end: not when it is empty, nor
   * when it was read without one and `editor.fix_end_of_line` is off. A file
   * with no buffer is told as it is on the disk. The whole of it, or it rejects with why: a file
   * that is not in the Workspace's folder, or with no buffer and not there,
   * over 256 MiB, or binary or in no encoding the Editor reads.
   * `editor.read`.
   */
  read(file: string): Promise<{
    readonly text: string;
    readonly version: number | undefined;
    readonly finalLineEnd: boolean;
  }>;
  /**
   * One undo step. Rejects when the buffer is not at `at.version`, or is
   * read-only (E21). `editor.write`.
   */
  edit(
    file: string,
    edits: readonly TextEdit[],
    at: { readonly version: number },
  ): Promise<void>;
  /** A buffer of the Workspace's files changed. `editor.read`. */
  onDidChange(fn: (change: BufferChange) => void): Disposable;
  /** A namespace of this extension's decorations. */
  decorations(namespace: string): Decorations;
  /** A source of this extension's diagnostics, shown under `source`. */
  diagnostics(source: string): Diagnostics;
  /** A read-only `list` buffer the extension appends to. `editor.write`. */
  listBuffer(
    title: string,
    text: string,
    options?: ListBufferOptions,
  ): Promise<ListBuffer>;
}

/** What a buffer's text went through (`editor.onDidChange`): the edits, and the version it is at after them. */
export interface BufferChange {
  readonly file: string;
  readonly version: number;
  readonly changes: readonly TextEdit[];
}

/** How a list buffer is drawn: the language its text is coloured as, and whether a window on its last line stays there. */
export interface ListBufferOptions {
  readonly language?: string;
  readonly follow?: boolean;
}

export interface Decoration {
  readonly range: Range;
  readonly role: Role;
  /** Text drawn after the range's end, in the UI font. */
  readonly after?: string;
  /** Markdown shown on hover. */
  readonly hover?: string;
}

export interface Decorations {
  /** Replaces the namespace's decorations in `file`; `[]` clears. `editor.write`. */
  set(file: string, items: readonly Decoration[]): void;
}

export interface Diagnostics {
  /** Replaces the source's diagnostics in `file`; `[]` clears. `editor.write`. */
  set(file: string, items: readonly Diagnostic[]): void;
}

export interface ListBuffer {
  /** `editor.write`. */
  append(text: string): void;
  /** `editor.write`. */
  close(): void;
}

// ---- the page --------------------------------------------------------------------------

/**
 * An extension's page, drawn by DevHub from the trees the `ui` part renders
 * (`docs/extensions.md`, "The page"). Every member needs `page`.
 */
export interface Page {
  /** Replaces the page's tree; DevHub diffs it. The regions are drawn top to bottom, `<Tab>` moves between them. */
  render(regions: readonly PageNode[]): void;
  /** A node's action was taken: a key, a click, a menu entry, a field's change. */
  onAction(fn: (name: string, item: ActionItem) => void): Disposable;
  /**
   * The page came on screen; or it is on screen and a part of the extension
   * that was refused because the folder was not trusted runs now: ask again
   * for what the page shows.
   */
  onDidShow(fn: () => void): Disposable;
  /** The page left the screen. */
  onDidHide(fn: () => void): Disposable;
  /**
   * A badge on the page's tab (`undefined` clears it): a number as a count
   * (none under 1, `99+` over 99), or a short text, drawn as text on one line
   * and cut to 8 characters, the last then `…`. It is gone when the page is
   * closed or the `ui` part stops: set it again in `onOpen`.
   */
  setBadge(badge: number | string | undefined): void;
  /**
   * What is wrong with the page, or stands about it: its whole set of notices,
   * replacing the last (`[]` resolves them), said by DevHub as its notices,
   * naming the page, as every page's are (`docs/page-notices.md`). The same
   * `key` is the same notice, updated in place. What is wrong with the
   * extension rather than one page is `ui.notify`.
   */
  setNotices(notices: readonly PageNotice[]): void;
  /** Shows the page's pane, and moves the focus to `target` when given. */
  reveal(target?: RevealTarget): void;
  /** A `frame` node of this page, by its id. */
  frame(id: string): FrameHandle;
  /** The page was closed; nothing it renders is shown until it is opened again. */
  onDidClose(fn: () => void): Disposable;
}

/** One of a page's notices (`Page.setNotices`). */
export interface PageNotice {
  /** The trouble it is: unique among the page's notices. */
  readonly key: string;
  /** `error`: something failed; `info`: the rest. */
  readonly level: "error" | "info";
  /** What is wrong, in a sentence, in the person's terms. */
  readonly summary: string;
  /** Why, and the one thing to do. */
  readonly detail?: string;
  /** Its buttons, in reading order, its own answer last: pressing one is `onAction(action, {})`. */
  readonly actions?: readonly Pick<PageButton, "action" | "label">[];
  /** The person may put it away: the action its close is (`onAction(close, {})`). */
  readonly close?: string;
}

/** Where `reveal` moves the focus: a list row, a form field, or a line of a code or diff view. */
export type RevealTarget =
  | { readonly node: string; readonly row: string }
  | { readonly node: string; readonly field: string }
  | {
      readonly node: string;
      readonly line: number;
      readonly side?: "old" | "new";
    };

export interface FrameHandle {
  /** Sends a JSON message to the frame's script (`devhub.onMessage` there). */
  post(message: Json): void;
  /** A message from the frame's script (`devhub.post` there). */
  onMessage(fn: (message: Json) => void): Disposable;
}

/**
 * Which item an action was taken on. A button of a `toolbar`, a `form` or an
 * `empty` gives its `node` alone; a key, a menu entry or `activate` of a list
 * or table, its `node` and the focused `row`.
 */
export interface ActionItem {
  /** The id of the node the action came from, where that node has one. */
  readonly node?: string;
  /** A list or table row's id; for a comment thread's action, the thread's. */
  readonly row?: string;
  /**
   * What a form field, a toolbar's select or a composer now holds, by its id.
   * A toolbar select's action has that id for its name too; a composer's `submit` and
   * `cancel` carry its text.
   */
  readonly field?: {
    readonly id: string;
    readonly value: string | number | boolean;
  };
  /** In a `codeView` or `diffView`: the cursor and the visual range. */
  readonly view?: ViewSelection;
}

/**
 * A place in a code or diff view, in the view's own lines: with a `codeView`'s
 * `lines`, the first one shown is line 1, whatever number is drawn beside it.
 */
export interface ViewPos {
  /** The view's line (one-based) and UTF-16 column (one-based). */
  readonly line: number;
  readonly column: number;
  /** A `diffView`'s: the line's number on the old side and on the new, where it has one. */
  readonly old?: number;
  readonly new?: number;
  /** A side-by-side `diffView`'s focused side. */
  readonly side?: "old" | "new";
}

export interface ViewSelection {
  readonly cursor: ViewPos;
  /** The visual range, when one is selected; `start` is before `end`. */
  readonly range?: { readonly start: ViewPos; readonly end: ViewPos };
}

/** A key a node binds to an action (`key` in the Editor's notation, as `x`, `<S-F10>`, `]c`). */
export interface Action {
  /** Comes back as `onAction`'s `name`. */
  readonly name: string;
  readonly label: string;
  readonly key?: string;
  /** In a code or diff view, the read-only Vim keys this action takes over (`g?` lists them); a key the view does not bind refuses the action. */
  readonly overrides?: readonly string[];
}

/** A button of a page; `disabled` says why it cannot be pressed now. */
export interface PageButton {
  /** Comes back as `onAction`'s `name`. */
  readonly action: string;
  readonly label: string;
  readonly key?: string;
  readonly disabled?: string;
}

/** One of what a select offers: the value it comes to, and what is shown for it. */
export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

/** A row menu's entry (`m`, `<S-F10>`). */
export type MenuItem = Omit<PageButton, "key">;

/** A codicon name (`container`, `git-commit`), as VS Code's; `loading~spin` is the spinner. */
export type Icon = string;

export type PageNode =
  | ToolbarNode
  | ListNode
  | EmptyNode
  | FormNode
  | TableNode
  | MarkdownNode
  | TextNode
  | BadgeNode
  | ProgressNode
  | KbdNode
  | SplitNode
  | CodeViewNode
  | DiffViewNode
  | FrameNode;

export interface ToolbarNode {
  readonly type: "toolbar";
  readonly id?: string;
  readonly items: readonly ToolbarItem[];
}

export type ToolbarItem =
  | (PageButton & { readonly kind: "button"; readonly icon?: Icon })
  | {
      readonly kind: "select";
      readonly id: string;
      readonly label: string;
      readonly value: string;
      readonly options: readonly SelectOption[];
      readonly key?: string;
    }
  | { readonly kind: "text"; readonly text: string; readonly tone?: Role };

export interface ListRow {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  /** The focused row's detail line. */
  readonly detail?: string;
  readonly icon?: Icon;
  readonly badge?: string | number;
  readonly tone?: Role;
  readonly children?: readonly ListRow[];
  readonly collapsed?: boolean;
  readonly actions?: readonly Action[];
  readonly menu?: readonly MenuItem[];
}

export interface ListSection {
  readonly id: string;
  /** Its sticky heading. */
  readonly title: string;
  readonly badge?: string | number;
  readonly collapsed?: boolean;
  readonly rows: readonly ListRow[];
}

/**
 * A list. `<CR>` or `o` on a row with no children (or a double-click) is
 * the action `activate` (`onAction("activate", { node, row })`); on a row
 * with children it opens or closes it.
 */
export interface ListNode {
  readonly type: "list";
  readonly id: string;
  /** Rows with no heading, or `sections` with sticky headings; one of the two. */
  readonly rows?: readonly ListRow[];
  readonly sections?: readonly ListSection[];
  /** The row to focus, when the part moves it. */
  readonly focus?: string;
  /** Actions every row takes (a row's own come first). */
  readonly actions?: readonly Action[];
}

/**
 * What a page or a pane of it says in the place of what it would show:
 * nothing there (no `state`), `waiting` for it, or a `failure` to have it.
 * Each is drawn as DevHub draws its own. A wait says nothing until it has
 * lasted a moment, and has no buttons.
 */
export interface EmptyNode {
  readonly type: "empty";
  readonly id?: string;
  readonly state?: "waiting" | "failure";
  /** In a few words, what this is; `message` then says more under it. */
  readonly title?: string;
  readonly message: string;
  readonly buttons?: readonly Omit<PageButton, "disabled">[];
}

export type FormField =
  | {
      readonly kind: "text";
      readonly id: string;
      readonly label: string;
      readonly value: string;
      readonly placeholder?: string;
      readonly multiline?: boolean;
      readonly error?: string;
    }
  | {
      readonly kind: "number";
      readonly id: string;
      readonly label: string;
      readonly value: number;
      readonly min?: number;
      readonly max?: number;
      readonly error?: string;
    }
  | {
      readonly kind: "select";
      readonly id: string;
      readonly label: string;
      readonly value: string;
      readonly options: readonly SelectOption[];
      readonly error?: string;
    }
  | {
      readonly kind: "checkbox";
      readonly id: string;
      readonly label: string;
      readonly value: boolean;
    }
  | (PageButton & { readonly kind: "button" });

export interface FormNode {
  readonly type: "form";
  readonly id: string;
  /** A field's change comes back as `onAction(change, { node, field })`. */
  readonly change: string;
  readonly fields: readonly FormField[];
}

export interface TableColumn {
  readonly id: string;
  readonly label: string;
  readonly align?: "start" | "end";
  readonly sortable?: boolean;
}

/** A table. `<CR>`, `o` or a double-click on a row is the action `activate`, as a list's. */
export interface TableNode {
  readonly type: "table";
  readonly id: string;
  readonly columns: readonly TableColumn[];
  readonly rows: readonly {
    readonly id: string;
    readonly cells: Readonly<Record<string, string | number>>;
    readonly tone?: Role;
    readonly actions?: readonly Action[];
  }[];
  readonly sort?: {
    readonly column: string;
    readonly direction: "ascending" | "descending";
  };
}

export interface MarkdownNode {
  readonly type: "markdown";
  readonly id?: string;
  readonly text: string;
}

export interface TextNode {
  readonly type: "text";
  readonly id?: string;
  readonly text: string;
  readonly tone?: Role;
}

export interface BadgeNode {
  readonly type: "badge";
  readonly id?: string;
  readonly text: string;
  readonly tone?: Role;
}

export interface ProgressNode {
  readonly type: "progress";
  readonly id?: string;
  /** From 0 to 1; absent while it cannot be told. */
  readonly value?: number;
  readonly label?: string;
}

export interface KbdNode {
  readonly type: "kbd";
  readonly id?: string;
  /** Keys in the Editor's notation. */
  readonly keys: string;
}

export interface SplitNode {
  readonly type: "split";
  readonly id?: string;
  readonly direction: "horizontal" | "vertical";
  /** The first pane's share, from 0 to 1 (half when absent). */
  readonly size?: number;
  readonly panes: readonly [PageNode, PageNode];
}

/** The text a view shows. */
export interface CodeSource {
  readonly text: string;
}

/** A mark in a view's mark column (Review's `•`). */
export interface ViewMark {
  readonly line: number;
  readonly side?: "old" | "new";
  readonly glyph: string;
  readonly tone?: Role;
  readonly hover?: string;
}

export interface CodeViewNode {
  readonly type: "codeView";
  readonly id: string;
  readonly source: CodeSource;
  /** Monaco's language id; plain text when absent. */
  readonly language?: string;
  /** The lines shown, when not all of them, one-based and both included. A mark's `line` is the source's. */
  readonly lines?: { readonly from: number; readonly to: number };
  readonly marks?: readonly ViewMark[];
  readonly actions?: readonly Action[];
}

/** The lines of a diff a comment is about: the last, and the first when it spans several. */
export interface CommentLines {
  readonly line: number;
  readonly fromLine?: number;
  readonly side: "old" | "new";
}

/** A comment thread drawn under a line of a diff, in the UI font. */
export interface Thread extends CommentLines {
  readonly id: string;
  readonly comments: readonly {
    readonly author: string;
    readonly markdown: string;
    readonly time?: string;
  }[];
  readonly actions?: readonly Action[];
}

/** The comment being written, under a line of a diff. */
export interface Composer extends CommentLines {
  readonly id: string;
  readonly value: string;
  readonly placeholder?: string;
  /** Its text's change comes back as `onAction(change, { node, field })`. */
  readonly change: string;
  readonly submit: Action;
  readonly cancel: Action;
}

export interface DiffViewNode {
  readonly type: "diffView";
  readonly id: string;
  /** One column with the change drawn in place and both numbers, or two. */
  readonly layout: "inline" | "sideBySide";
  readonly old: CodeSource;
  readonly new: CodeSource;
  readonly language?: string;
  readonly marks?: readonly ViewMark[];
  readonly threads?: readonly Thread[];
  readonly composer?: Composer;
  readonly actions?: readonly Action[];
}

/**
 * Where a frame's files come from: the extension's own `page/` directory, or
 * a directory a part served (`frames.serve`).
 */
export type FrameSource =
  | { readonly page: string }
  | { readonly served: string; readonly path: string };

export interface FrameNode {
  readonly type: "frame";
  readonly id: string;
  readonly source: FrameSource;
}
