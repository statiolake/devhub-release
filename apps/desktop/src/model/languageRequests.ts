/**
 * What a language server is asked and what it answers, in DevHub's words
 * (`docs/language-servers.md`, "Into the core"): the features, each one's
 * question and answer (`Requests`), and what the answers are made of. One
 * declaration for all who hold them: the Editor's core, its page, the wire
 * to the extension hosts (`ipc/extensionHost.ts`, `lsp/request`) and the host
 * that asks the server.
 *
 * Nothing of LSP is here: `extensionHost/lsp/convert.ts` makes LSP's
 * questions from these and these from LSP's answers. Three things cross as
 * they came, on purpose: an item's `source` and a command's `arguments`,
 * which only its server reads again, and the packing of the semantic tokens,
 * which Monaco takes as it is.
 *
 * Positions and ranges are DevHub's (`@devhub/api`'s `Pos`, `Range`): lines
 * from 1, columns from 1 in UTF-16 code units, a range's end exclusive.
 */

import type {
  Diagnostic as ReportedDiagnostic,
  Pos,
  Range,
  TextEdit,
} from "../../../../packages/extension-api/devhub.js";
import type { FileRef } from "./workspaceFile.js";

// ---- files -------------------------------------------------------------------------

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
  /**
   * The version (the page's, `PageHosts.version`) the edits were made for;
   * another refuses the whole edit. None: they were made from the file on the
   * disk, so a buffer with unsaved changes refuses them.
   */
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

// ---- answers -------------------------------------------------------------------------

/**
 * A problem in a file: what an extension reports (`@devhub/api`'s), with
 * what a language server says of it besides.
 */
export interface Diagnostic extends ReportedDiagnostic {
  /** Who said it (`rustc`, `clippy`). */
  readonly source?: string;
  /**
   * `unnecessary` code is faded, `deprecated` code struck through (VS
   * Code's rendering), whatever the severity.
   */
  readonly tags?: readonly DiagnosticTag[];
}

export type Severity = Diagnostic["severity"];

export type DiagnosticTag = "unnecessary" | "deprecated";

/** Each severity's rank, the worst first. */
export const SEVERITY_RANK: Readonly<Record<Severity, number>> = {
  error: 0,
  warning: 1,
  info: 2,
  hint: 3,
};

/** Each, the worst first. */
export const SEVERITIES = Object.keys(SEVERITY_RANK) as readonly Severity[];

/** Each severity in words (the float, the result list). */
export const SEVERITY_WORDS: Readonly<Record<Severity, string>> = {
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

/** Orders what is somewhere in a file by where it starts. */
export const byStart = (
  {
    range: a,
  }: { readonly range: Pick<Range, "startLineNumber" | "startColumn"> },
  {
    range: b,
  }: { readonly range: Pick<Range, "startLineNumber" | "startColumn"> },
): number =>
  a.startLineNumber - b.startLineNumber || a.startColumn - b.startColumn;

/** By where they start, then the worst first (every source's order: `]d`, the markers). */
export function sortDiagnostics(list: readonly Diagnostic[]): Diagnostic[] {
  const worst = SEVERITY_RANK;
  return [...list].sort(
    (a, b) => byStart(a, b) || worst[a.severity] - worst[b.severity],
  );
}

export interface Hover {
  /** Markdown. */
  readonly markdown: string;
  /** The text it is about. */
  readonly range?: Range;
}

/** Hover texts as one float's Markdown, a rule between them (`page/floatParts.ts` draws each apart). */
export function hoverSections(texts: readonly string[]): string {
  return texts.join("\n\n---\n\n");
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

// ---- the questions -----------------------------------------------------------------

/** How a buffer is indented (`editor.indent_width`, `editor.insert_spaces`). */
export interface Indentation {
  readonly indentSize: number;
  readonly insertSpaces: boolean;
}

/** The places the symbol at `pos` is said to be at. */
interface PlacesRequest {
  at: { pos: Pos };
  answer: readonly Location[];
}

/** Where a feature a typed character can ask for is asked, and that character (`TriggeredFeature`). */
interface TriggeredAt {
  pos: Pos;
  trigger?: string;
}

/** Where each request is made, and what it answers. */
export interface Requests {
  definition: PlacesRequest;
  declaration: PlacesRequest;
  typeDefinition: PlacesRequest;
  implementation: PlacesRequest;
  references: {
    at: { pos: Pos; includeDeclaration?: boolean };
    answer: readonly Location[];
  };
  hover: { at: { pos: Pos }; answer: Hover | null };
  signatureHelp: { at: TriggeredAt; answer: SignatureHelp | null };
  rename: { at: { pos: Pos; newName: string }; answer: WorkspaceEdit };
  prepareRename: { at: { pos: Pos }; answer: PrepareRename };
  codeAction: { at: { range: Range }; answer: readonly CodeAction[] };
  /** Run `command` in `server` (the one that offered the action); its edits arrive as `workspace/applyEdit`. */
  executeCommand: {
    at: { server: string; command: ServerCommand };
    answer: null;
  };
  rangeFormatting: {
    at: { range: Range } & Indentation;
    answer: readonly TextEdit[];
  };
  formatting: {
    at: Indentation;
    answer: readonly TextEdit[];
  };
  documentSymbol: {
    at: Record<string, never>;
    answer: readonly DocumentSymbol[];
  };
  completion: { at: TriggeredAt; answer: Completion };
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
   * (`<M-]>`), else typing did.
   */
  inlineCompletion: {
    at: { pos: Pos; invoked: boolean } & Indentation;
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
export type FeatureAnswer<F extends RequestFeature> = Requests[F]["answer"];

/** The features a typed character can ask for (`LanguageFeatures.triggerCharacters`). */
export const TRIGGERED_FEATURES = [
  "completion",
  "signatureHelp",
] as const satisfies readonly RequestFeature[];
export type TriggeredFeature = (typeof TRIGGERED_FEATURES)[number];

/** One file's diagnostics (`LspHost.diagnostics`). */
export interface FileDiagnostics {
  readonly file: FileRef;
  readonly diagnostics: readonly Diagnostic[];
}
