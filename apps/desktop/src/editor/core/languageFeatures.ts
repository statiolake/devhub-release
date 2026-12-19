/**
 * What the Editor knows of a buffer's language (`docs/editor-extensions.md`
 * "Into the core"): its facts (`CommandContext.language`), what its
 * language servers offer (`CommandContext.features`, the `LanguageFeatures`
 * port), and the two insert-mode ports whose state some keys check first
 * (`InsertContext.inline`, `InsertContext.menu`).
 *
 * The core only holds the types and the empty implementations. The page
 * gives the real ports to `createEngine` (the language facts from
 * `monaco/languageConfig.ts`; the features over the toolchain host;
 * the menu; the ghost text), and a test gives fakes
 * (`testing/languageFeatures.ts`).
 *
 * Positions and ranges are the core's own (`types.ts`): LSP's UTF-16
 * characters are Monaco's columns minus one, and lines are one-based.
 */

import type { CommandContext, TextLines } from "./context";
import type { Pending } from "./pending";
import type { Pos, Range, TextEdit } from "./types";

// ---- language facts ----------------------------------------------------------------

/** A buffer's language, as Monaco's language configuration has it. */
export interface Language {
  /** Monaco's language id (`editor.language`): `"rust"`, `"plaintext"`. */
  readonly id: string;
  /** The line comment's leader (`//`, `#`), when the language has one. */
  readonly lineComment?: string;
  /** The block comment's start and end (`/*`, `*\/`), when the language has one. */
  readonly blockComment?: readonly [string, string];
}

/**
 * The page's knowledge of languages (`CreateEngine.languages`): the facts of
 * one by its id. A language whose configuration has not loaded yet (Monaco
 * loads each lazily, when a model of it first exists) answers its id alone.
 */
export interface Languages {
  facts(id: string): Language;
}

// ---- files -------------------------------------------------------------------------

/**
 * A file an answer names: a path on the Workspace's machine, or a container
 * file (a path in the toolchain outside every mount,
 * `docs/container-workspaces.md` "Path mapping"). The same shape as the container's
 * wire type.
 */
export interface FileRef {
  readonly on: "machine" | "toolchain";
  readonly path: string;
}

/** A place in a file. */
export interface Location {
  readonly file: FileRef;
  readonly range: Range;
}

/**
 * A language server's edit (LSP's `WorkspaceEdit`), its steps in order: text
 * edits to a file (each edit's range in the file before any of that step's
 * edits) and file operations. The page's edit applier carries it out
 * (`page/workspaceEdit.ts`; a command through `ChangeContext.edits`).
 */
export type WorkspaceEdit = readonly WorkspaceEditStep[];

export type WorkspaceEditStep = FileTextEdit | FileOperation;

/** Text edits to one file. */
export interface FileTextEdit {
  readonly file: FileRef;
  /** The version (the page's, `PageHosts.version`) the edits were made for; another refuses the whole edit. */
  readonly version?: number;
  readonly edits: readonly TextEdit[];
}

/** LSP's `CreateFile`, `RenameFile` and `DeleteFile`, with their options. */
export type FileOperation =
  | {
      readonly kind: "create";
      readonly file: FileRef;
      readonly overwrite?: boolean;
      readonly ignoreIfExists?: boolean;
    }
  | {
      readonly kind: "rename";
      readonly from: FileRef;
      readonly to: FileRef;
      readonly overwrite?: boolean;
      readonly ignoreIfExists?: boolean;
    }
  | {
      readonly kind: "delete";
      readonly file: FileRef;
      readonly recursive?: boolean;
      readonly ignoreIfNotExists?: boolean;
    };

/** Whether `step` is a file operation rather than text edits. */
export function isFileOperation(
  step: WorkspaceEditStep,
): step is FileOperation {
  return "kind" in step;
}

/**
 * The page's edit applier, for a command that has a `WorkspaceEdit` (a
 * rename's or a code action's answer, in `awaitResult`'s `then`).
 */
export interface WorkspaceEdits {
  /**
   * Carry out `edit`. The edits to the command's own buffer (`here`) are
   * made through `here.edit`, so they are the command's undo step and its
   * cursors and marks follow them; every other buffer gets one undo step of
   * its own, a file not loaded is loaded as a hidden buffer and left
   * modified, and file operations go through the Workspace's files. A
   * file operation on `here`'s file puts the whole edit on the page's own
   * path (`here` is then edited as any other buffer).
   *
   * An error (`E: …`) refuses the whole edit, nothing changed: a version
   * that moved, a range not in its buffer, overlapping edits, a container
   * file, a buffer that cannot be changed. `undefined`: what could be
   * checked now was, and `here`'s edits are made; what waits for a file to
   * be read or a file operation goes on after, its failure said by the
   * page.
   */
  apply(
    edit: WorkspaceEdit,
    here: {
      readonly buffer: TextLines;
      edit(range: Range, text: string): unknown;
    },
  ): string | undefined;
}

/** No applier (a test without a page): an edit is refused. */
export const noWorkspaceEdits: WorkspaceEdits = {
  apply: () => "E: ここには言語サーバーの編集を適用する仕組みがありません",
};

// ---- answers -------------------------------------------------------------------------

export interface Diagnostic {
  readonly range: Range;
  readonly severity: "error" | "warning" | "info" | "hint";
  readonly message: string;
  /** Who said it (`rustc`, `clippy`). */
  readonly source?: string;
  readonly code?: string;
  /**
   * LSP's `DiagnosticTag`s: `unnecessary` code is faded, `deprecated` code
   * struck through (VS Code's rendering), whatever the severity.
   */
  readonly tags?: readonly DiagnosticTag[];
}

export type DiagnosticTag = "unnecessary" | "deprecated";

/** Each severity's rank, the worst first. */
export const SEVERITY_RANK: Readonly<Record<Diagnostic["severity"], number>> = {
  error: 0,
  warning: 1,
  info: 2,
  hint: 3,
};

/** Each severity in words (the float, the result list). */
export const SEVERITY_WORDS: Readonly<Record<Diagnostic["severity"], string>> =
  {
    error: "エラー",
    warning: "警告",
    info: "情報",
    hint: "ヒント",
  };

/** Who said a diagnostic: its source and code (`rustc(E0308)`), or `""`. */
export function diagnosticWho(d: Diagnostic): string {
  return [d.source, d.code === undefined ? undefined : `(${d.code})`]
    .filter((one) => one !== undefined)
    .join("");
}

/** By where they start, then the worst first (every source's order: `]d`, the markers). */
export function sortDiagnostics(list: readonly Diagnostic[]): Diagnostic[] {
  const worst = SEVERITY_RANK;
  return [...list].sort(
    (a, b) =>
      a.range.startLineNumber - b.range.startLineNumber ||
      a.range.startColumn - b.range.startColumn ||
      worst[a.severity] - worst[b.severity],
  );
}

export interface Hover {
  /** Markdown. */
  readonly markdown: string;
  /** The text it is about. */
  readonly range?: Range;
}

export interface SignatureHelp {
  readonly signatures: readonly {
    readonly label: string;
    /** Markdown. */
    readonly documentation?: string;
    readonly parameters: readonly {
      /** The parameter's text, or its offsets in `label` (end exclusive). */
      readonly label: string | readonly [number, number];
      readonly documentation?: string;
    }[];
  }[];
  readonly active: number;
  readonly activeParameter?: number;
}

/** Where a rename may happen and the name it starts from; `null` where none may. */
export type PrepareRename = {
  readonly range: Range;
  readonly placeholder: string;
} | null;

/** A command the server runs itself (`workspace/executeCommand`). */
export interface ServerCommand {
  readonly title: string;
  readonly command: string;
  readonly arguments?: readonly unknown[];
}

export interface CodeAction {
  readonly title: string;
  /** LSP's kind (`quickfix`, `refactor.extract`). */
  readonly kind?: string;
  readonly preferred?: boolean;
  /** Why it is shown but cannot be taken. */
  readonly disabled?: string;
  readonly edit?: WorkspaceEdit;
  readonly command?: ServerCommand;
  /** The server that offered it (set by the page's hosts): its `command` goes back to it. */
  readonly server?: string;
}

export interface DocumentSymbol {
  readonly name: string;
  readonly detail?: string;
  /** LSP's `SymbolKind`, by name in lower case (`function`, `struct`). */
  readonly kind: string;
  readonly range: Range;
  readonly selectionRange: Range;
  readonly children?: readonly DocumentSymbol[];
}

export interface CompletionItem {
  readonly label: string;
  /** LSP's `CompletionItemKind`, by name in lower case. */
  readonly kind?: string;
  /**
   * The details panel's code line (a signature); on the row's right too,
   * unless `labelDescription` is there.
   */
  readonly detail?: string;
  /**
   * The row's right column on its own (LSP's `labelDetails.description`),
   * apart from the panel's `detail`; `""`: none.
   */
  readonly labelDescription?: string;
  /** Markdown. */
  readonly documentation?: string;
  /** What accepting it types: plain text (a snippet a server sent anyway is its text). */
  readonly insertText: string;
  /** The text it replaces (the word typed so far); none: the word before the cursor, as VS Code takes it. */
  readonly range?: Range;
  /** Edits elsewhere (an import), applied but not repeated by `.`. */
  readonly additionalTextEdits?: readonly TextEdit[];
  readonly filterText?: string;
  readonly sortText?: string;
  /** The item as the server sent it: `completionResolve` sends it back. */
  readonly source: unknown;
  /**
   * The server that offered it, when that server resolves items
   * (`completionResolve`; set by the page's hosts): it is asked.
   */
  readonly resolveBy?: string;
  /**
   * Offered, but it cannot be taken now (a command that would do nothing
   * here): drawn disabled, passed over by `move`, never selected for
   * `hasSelection`, and accepting it types nothing.
   */
  readonly disabled?: true;
}

export interface Completion {
  readonly items: readonly CompletionItem[];
  /** Typing on asks again (LSP's `isIncomplete`). */
  readonly incomplete: boolean;
}

/** One of a server's inline completions (ghost text). */
export interface InlineItem {
  /** What accepting it types (never a snippet). */
  readonly insertText: string;
  /** The text it replaces; none: it is inserted at the cursor. */
  readonly range?: Range;
  /** Run in its server once it is accepted whole (Copilot's acceptance telemetry). */
  readonly command?: ServerCommand;
  readonly filterText?: string;
  /** The item as the server sent it: its events carry it back (`LSP_INLINE_EVENTS`). */
  readonly source: unknown;
  /** The server that offered it (set by the page's hosts). */
  readonly server?: string;
}

export interface InlineCompletions {
  readonly items: readonly InlineItem[];
}

// ---- the port ----------------------------------------------------------------------

/** Where each request is made, and what it answers. */
export interface Requests {
  definition: { at: { pos: Pos }; answer: readonly Location[] };
  declaration: { at: { pos: Pos }; answer: readonly Location[] };
  typeDefinition: { at: { pos: Pos }; answer: readonly Location[] };
  implementation: { at: { pos: Pos }; answer: readonly Location[] };
  references: {
    at: { pos: Pos; includeDeclaration?: boolean };
    answer: readonly Location[];
  };
  hover: { at: { pos: Pos }; answer: Hover | null };
  signatureHelp: {
    at: { pos: Pos; trigger?: string };
    answer: SignatureHelp | null;
  };
  rename: { at: { pos: Pos; newName: string }; answer: WorkspaceEdit };
  prepareRename: { at: { pos: Pos }; answer: PrepareRename };
  codeAction: { at: { range: Range }; answer: readonly CodeAction[] };
  /** Run `command` in `server` (the one that offered the action); its edits arrive as `workspace/applyEdit`. */
  executeCommand: {
    at: { server: string; command: ServerCommand };
    answer: null;
  };
  /** `tabSize` and `insertSpaces` are the buffer's (`editor.indent_width`, `editor.insert_spaces`). */
  rangeFormatting: {
    at: { range: Range; tabSize: number; insertSpaces: boolean };
    answer: readonly TextEdit[];
  };
  formatting: {
    at: { tabSize: number; insertSpaces: boolean };
    answer: readonly TextEdit[];
  };
  documentSymbol: {
    at: Record<string, never>;
    answer: readonly DocumentSymbol[];
  };
  completion: { at: { pos: Pos; trigger?: string }; answer: Completion };
  /**
   * An item's documentation, detail and additional edits, asked of the
   * `server` that offered it when it is focused (`completionItem/resolve`):
   * the item again, with them.
   */
  completionResolve: {
    at: { server: string; item: unknown };
    answer: CompletionItem;
  };
  /**
   * Ghost text at the primary cursor. `invoked`: a person asked
   * (`<M-]>`), else typing did; `tabSize` and `insertSpaces` are the
   * buffer's, as for formatting.
   */
  inlineCompletion: {
    at: { pos: Pos; invoked: boolean; tabSize: number; insertSpaces: boolean };
    answer: InlineCompletions;
  };
  /**
   * The whole document's tokens, in DevHub's legend (`SEMANTIC_TOKEN_TYPES`):
   * LSP's relative encoding. Given the `resultId` the page holds, the answer
   * may be the edits from it (`extensionHost/lsp/semanticTokens.ts`).
   */
  semanticTokens: {
    at: { previousResultId?: string };
    answer: SemanticTokensAnswer;
  };
  /** The tokens of a range (the viewport, before the whole is there): in DevHub's legend. */
  semanticTokensRange: {
    at: { range: Range };
    answer: { readonly data: readonly number[] };
  };
}

/** One edit of a token array: `deleteCount` integers at `start` replaced by `data`. */
export interface SemanticTokensEdit {
  readonly start: number;
  readonly deleteCount: number;
  readonly data: readonly number[];
}

/** The whole document's tokens, or the edits from the `resultId` the page named. */
export type SemanticTokensAnswer =
  | { readonly resultId: string; readonly data: readonly number[] }
  | {
      readonly resultId: string;
      readonly edits: readonly SemanticTokensEdit[];
    };

export type RequestFeature = keyof Requests;
export type Feature = RequestFeature | "diagnostics";
export type RequestAt<F extends RequestFeature> = Requests[F]["at"];
export type Answer<F extends RequestFeature> = Requests[F]["answer"];

/**
 * A request on its way: who answers and what is asked (the wait's
 * messages), and its answer. The one type the engine waits on
 * (`pending.ts`, `ChangeContext.awaitResult`).
 */
export type { Pending } from "./pending";

/** What the current buffer's language servers offer (`CommandContext.features`). */
export interface LanguageFeatures {
  /** Synchronous: what the current buffer's servers offer now. */
  provides(feature: Feature): boolean;
  /** The buffer's diagnostics, sorted, as last published (`]d`, `CTRL-W d`). */
  diagnostics(): readonly Diagnostic[];
  /** One request at the primary cursor (or a range), answered later. */
  request<F extends RequestFeature>(
    feature: F,
    at: RequestAt<F>,
  ): Pending<Answer<F>>;
  /**
   * The characters whose typing asks the servers again (LSP's
   * `triggerCharacters`: `.` for a member), every server's together.
   */
  triggerCharacters(feature: TriggeredFeature): readonly string[];
}

/** The features a typed character can ask for (`LanguageFeatures.triggerCharacters`). */
export type TriggeredFeature = "completion" | "signatureHelp";

/** No language server: what an engine has when it is given none. */
export const noLanguageFeatures: LanguageFeatures = {
  provides: () => false,
  diagnostics: () => [],
  request(feature) {
    throw new Error(`languageFeatures: no server provides ${feature}`);
  },
  triggerCharacters: () => [],
};

/** Each feature in words, for the messages. */
const FEATURE_WORDS: Readonly<Record<Feature, string>> = {
  definition: "定義",
  declaration: "宣言",
  typeDefinition: "型定義",
  implementation: "実装",
  references: "参照",
  hover: "ホバー",
  signatureHelp: "シグネチャヘルプ",
  rename: "名前の変更",
  prepareRename: "名前の変更",
  codeAction: "コードアクション",
  executeCommand: "コマンド",
  rangeFormatting: "範囲の整形",
  formatting: "整形",
  documentSymbol: "ドキュメントのシンボル",
  completion: "補完",
  completionResolve: "補完項目の詳細",
  diagnostics: "診断",
  inlineCompletion: "インライン補完",
  semanticTokens: "セマンティックトークン",
  semanticTokensRange: "セマンティックトークン",
};

/** `E: rust の言語サーバーはどれもホバーを提供していません`. */
export function noLanguageServer(language: string, feature: Feature): string {
  return `E: ${language} の言語サーバーはどれも${FEATURE_WORDS[feature]}を提供していません`;
}

/**
 * The entry of an LSP key whose task has not landed yet: it says there is
 * no server for the feature, or, when a server provides it, that the key
 * does not use it yet. The task replaces the entry (same file, same id).
 */
export function notYet(ctx: CommandContext, feature: Feature): void {
  ctx.error(
    ctx.features.provides(feature)
      ? `E: 言語サーバーからの${FEATURE_WORDS[feature]}はまだエディタにありません`
      : noLanguageServer(ctx.language.id, feature),
  );
}

// ---- floats ----------------------------------------------------------------------------

/**
 * The page's one float (`docs/editor-extensions.md` "Floats"): what `K`
 * (hover), `CTRL-W d` (diagnostics) and signature help show at a position of
 * the current window. Unfocused when opened, the editor keeping the keys; it
 * closes by itself when the text, the cursor, the window or its scroll change.
 */
export interface Floats {
  /** Open it at `at`, replacing one that is open. */
  open(request: {
    readonly at: Pos;
    /** Markdown: a fenced block is drawn as code. */
    readonly markdown: string;
    /** Above the position (the default) or below it. */
    readonly prefer?: "above" | "below";
    /**
     * It stays while the text and the cursor change (signature help, while
     * typing the arguments); the window changing or scrolling still closes it.
     */
    readonly follows?: boolean;
  }): void;
  /** Give the open float the keys (`K` again): false when none is open. */
  focus(): boolean;
  close(): void;
}

/** No float to show: every engine's when fed none (a test without a page). */
export const noFloats: Floats = {
  open: () => undefined,
  focus: () => false,
  close: () => undefined,
};

// ---- the pickers -------------------------------------------------------------------

/** A picker a command opens by name (`actions/pickers.ts`); `resume`: the last one again, as it was closed. */
export type PickerKind = "files" | "grep" | "buffers" | "resume";

/**
 * The page's pickers (`page/picker/pickers.ts`). They open over the window
 * the command ran in; choosing a row acts there itself, so a command only
 * names the picker or hands it the answer.
 */
export interface Pickers {
  /** A buffer's symbols (`gO`, VS Code's Go to Symbol look: `page/picker/symbols.ts`). */
  symbols(symbols: readonly DocumentSymbol[]): void;
  /** Open `kind`; false when there are no pickers here (the command says so). */
  open(kind: PickerKind): boolean;
}

/** No pickers (a command line, a page's code view, a test without a page). */
export const noPickers: Pickers = {
  symbols: () => undefined,
  open: () => false,
};

// ---- asking the person -------------------------------------------------------------

/** One row of a quick pick. */
export interface PromptRow {
  readonly label: string;
  /** The second line, dimmer. */
  readonly detail?: string;
  /** Why the row is listed but cannot be chosen. */
  readonly unavailable?: string;
}

/**
 * DevHub's quick pick as a command waits for it (`grn`'s name, `gra`'s
 * actions): each answers `undefined` when the person cancels. A command
 * waits with `awaitResult(…, { deadlineMs: "person" })`, so the answer is
 * given inside the command's undo step and keys typed meanwhile are held.
 */
export interface Prompts {
  /** Choose one of `rows`: its index. */
  choose(request: {
    readonly title: string;
    readonly question: string;
    readonly rows: readonly PromptRow[];
  }): Pending<number | undefined>;
  /** Type a line, starting with `default`. */
  input(request: {
    readonly title: string;
    readonly question: string;
    readonly default: string;
  }): Pending<string | undefined>;
}

/** No quick pick (a test without a page): asking is an error. */
export const noPrompts: Prompts = {
  choose: () => {
    throw new Error("languageFeatures: no quick pick here");
  },
  input: () => {
    throw new Error("languageFeatures: no quick pick here");
  },
};

// ---- the insert-mode ports ---------------------------------------------------------

/**
 * Ghost text (inline completions, Copilot: Monaco's inline
 * completions, `page/inline.ts`): `<Tab>` accepts it when it is `shown()`
 * (`insert/basic.ts`), the other keys are `insert/inline.ts`'s. Every
 * method runs inside the key's engine call.
 */
export interface InlineSuggestions {
  /** Shown at the primary cursor. */
  shown(): boolean;
  /**
   * Accept it, or a word or line of it, typing it: what it typed (for the
   * insert log), or `undefined` when nothing was shown.
   */
  accept(part: "all" | "word" | "line"): AcceptedItem | undefined;
  /** Hide it, and cancel its request on the way (`$/cancelRequest`). */
  dismiss(): void;
  /** Show the next or previous item, asking when none is shown. */
  cycle(by: 1 | -1): void;
  /** Ask for it, from typing: once typing has stopped a while, superseding the last request. */
  request(): void;
}

/**
 * The completion menu (Monaco's suggest widget, `page/completion.ts`):
 * `<C-y>` accepts and `<C-e>` cancels when it is `visible()`
 * (`insert/keys.ts`, Vim's `:help popupmenu-keys`); `<C-n>` `<C-p>`
 * `<C-x><C-o>` and `editor.completion.auto` open it (`insert/completion.ts`).
 */
export interface CompletionMenu {
  /** Open, or asking the servers to open (an accept then finds no item). */
  visible(): boolean;
  /**
   * Ask the buffer's servers and show their items. `popup`: the selected
   * item's documentation is shown beside the menu
   * (`editor.completion.documentation`); `preselect`: the first item is
   * selected as it shows (`editor.completion.preselect`), else none is until
   * `move`; `auto`: opened by typing (`editor.completion.auto`), so no answer
   * shows nothing, where an asked one says there are no suggestions;
   * `trigger`: the trigger character typed, which the server is told.
   */
  open(how: {
    readonly popup: boolean;
    readonly preselect: boolean;
    readonly auto?: boolean;
    readonly trigger?: string;
  }): void;
  /** An item that can be taken is selected (`move` selects the first when none is). */
  hasSelection(): boolean;
  move(by: number): void;
  /** Accept the selected item, typing it at every cursor: what it typed, or `undefined` when none (or a disabled one) is selected. */
  accept(): AcceptedItem | undefined;
  cancel(): void;
}

/**
 * What accepting an item typed at the primary cursor, for the insert log
 * (`.` types it again): the item's text, and the text of the line it
 * replaced before and after the cursor (the prefix typed so far).
 */
export interface AcceptedItem {
  readonly text: string;
  readonly before: string;
  readonly after: string;
}

/**
 * The window's signature help (`page/signature.ts`): the servers asked
 * and the answer shown in the float, above the cursor, kept up to date
 * while the arguments are typed. Every method runs inside the key's engine call.
 */
export interface SignaturePopup {
  /** Shown, or being asked for. */
  visible(): boolean;
  /**
   * Ask the buffer's servers at the primary cursor and show the answer.
   * `auto`: asked by typing, so no answer closes it silently where an
   * asked one says there is none; `trigger`: the character typed, which the
   * server is told.
   */
  open(how?: { readonly auto?: boolean; readonly trigger?: string }): void;
  close(): void;
}

/** No signature help: every engine's when fed, or without a page. */
export const noSignaturePopup: SignaturePopup = {
  visible: () => false,
  open: () => undefined,
  close: () => undefined,
};

/** Ghost text never shown: every engine's when fed, or without a page. */
export const noInlineSuggestions: InlineSuggestions = {
  shown: () => false,
  accept: () => undefined,
  dismiss: () => undefined,
  cycle: () => undefined,
  request: () => undefined,
};

/** A menu never shown: every engine's when fed, or without a page. */
export const noCompletionMenu: CompletionMenu = {
  visible: () => false,
  open: () => undefined,
  hasSelection: () => false,
  move: () => undefined,
  accept: () => undefined,
  cancel: () => undefined,
};
