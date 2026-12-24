/**
 * Between the page's words and a server's (`docs/language-servers.md`, "What
 * the client does"): positions, paths, the requests' parameters and their
 * answers, and what a server's capabilities provide.
 *
 * - **Positions.** The page's are DevHub's (`Pos`: from 1, UTF-16
 *   columns); LSP's are from 0, in the `utf-16` encoding this client
 *   offers alone. So a column is the character plus one, no text needed.
 * - **Paths.** A server is given the toolchain's paths (`Paths`): a machine
 *   path mapped in through the `PathMap`, a container file as it is; every
 *   path in an answer is mapped back, and one outside every mount is a
 *   container file (`{ on: "toolchain" }`).
 * - **Features.** What is asked and answered is `Requests`
 *   (`model/languageRequests.ts`); each one's method, parameters and answer
 *   in LSP's words are one entry of `EXCHANGES`, and nothing of LSP goes
 *   past it.
 *
 * Pure but for `node:url` and `node:path`.
 */

import { cutTo } from "../../model/cutText.js";
import {
  type LspMessageSeverity,
  type LspClientFeature,
  type LspTriggers,
  RPC_ERRORS,
  RpcError,
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  type PathMountWire,
} from "../../ipc/extensionHost.js";
import { posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { failureText } from "../../model/failure.js";
import type { FileRef } from "../../model/workspaceFile.js";
import type {
  FeatureAnswer,
  CodeAction,
  Completion,
  CompletionItem,
  Diagnostic,
  DocumentSymbol,
  Feature,
  FileOperation,
  FileTextEdit,
  Hover,
  InlineCompletions,
  Location,
  PrepareRename,
  RequestAt,
  RequestFeature,
  SemanticTokensAnswer,
  ServerCommand,
  Severity,
  SignatureHelp,
  TriggeredFeature,
  WorkspaceEdit,
  WorkspaceEditStep,
} from "../../model/languageRequests.js";
import type {
  Pos,
  Range,
  TextEdit,
} from "../../../../../packages/extension-api/devhub.js";
import { pathMapFromMounts, type PathMap } from "../../main/runtime/pathMap.js";
import type { ClientCapabilities } from "vscode-languageserver-protocol/node";
import { isObject, ResponseError } from "./connection.js";

export interface LspPosition {
  readonly line: number;
  readonly character: number;
}

export interface LspRange {
  readonly start: LspPosition;
  readonly end: LspPosition;
}

export function toLspPosition(pos: Pos): LspPosition {
  return { line: pos.lineNumber - 1, character: pos.column - 1 };
}

export function toLspRange(range: Range): LspRange {
  return {
    start: {
      line: range.startLineNumber - 1,
      character: range.startColumn - 1,
    },
    end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
  };
}

/** Throws on a range that is not LSP's: an answer that cannot be read. */
export function fromLspRange(range: unknown): Range {
  if (
    !isObject(range) ||
    !isPosition(range["start"]) ||
    !isPosition(range["end"])
  )
    throw new AnswerError(`a range that is not LSP's: ${show(range)}`);
  return {
    startLineNumber: range["start"].line + 1,
    startColumn: range["start"].character + 1,
    endLineNumber: range["end"].line + 1,
    endColumn: range["end"].character + 1,
  };
}

function isPosition(value: unknown): value is LspPosition {
  return (
    isObject(value) &&
    typeof value["line"] === "number" &&
    typeof value["character"] === "number"
  );
}

/** An answer this client cannot read: the request fails saying so. */
export class AnswerError extends Error {
  override readonly name = "AnswerError";
}

/** A request to a server that failed, as whoever asked is answered. */
export function rpcErrorOf(failure: unknown): RpcError {
  if (failure instanceof RpcError) return failure;
  if (failure instanceof ResponseError)
    return new RpcError({ code: failure.code, message: failure.message });
  if (failure instanceof AnswerError)
    return new RpcError({
      code: RPC_ERRORS.internal,
      message: `the server's answer cannot be read: ${failure.message}`,
    });
  return new RpcError({
    code: RPC_ERRORS.internal,
    message: failureText(failure),
  });
}

function show(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return cutTo(text, 200);
}

// ---- paths -------------------------------------------------------------------

/**
 * The page's files as the server names them, and back. Without a container
 * both sides are the machine's paths.
 */
export interface Paths {
  /** The path a server is given, or `undefined` when no mount holds it. */
  toServer(file: FileRef): string | undefined;
  /** A path a server named, as the page names it. */
  fromServer(path: string): FileRef;
  /** A machine path as the server names it (the Workspace's folder). */
  machineToServer(path: string): string | undefined;
}

/** `mounts` `null`: the toolchain is the machine. */
export function pathsOf(mounts: readonly PathMountWire[] | null): Paths {
  if (mounts === null) {
    return {
      toServer: (file) => file.path,
      fromServer: (path) => ({ on: "machine", path }),
      machineToServer: (path) => path,
    };
  }
  const map: PathMap = pathMapFromMounts(mounts);
  return {
    toServer: (file) =>
      file.on === "toolchain" ? file.path : map.toToolchain(file.path),
    fromServer: (path) => {
      const machine = map.toMachine(path);
      return machine === undefined
        ? { on: "toolchain", path }
        : { on: "machine", path: machine };
    },
    machineToServer: (path) => map.toToolchain(path),
  };
}

export function pathToUri(path: string): string {
  return pathToFileURL(path).href;
}

/** A `file:` URI's path; `undefined` for any other scheme. */
export function uriToPath(uri: string): string | undefined {
  if (!uri.startsWith("file:")) return undefined;
  try {
    return posix.normalize(fileURLToPath(uri));
  } catch {
    return undefined;
  }
}

function fileOfUri(uri: unknown, paths: Paths): FileRef {
  if (typeof uri !== "string")
    throw new AnswerError(`a URI that is not a string: ${show(uri)}`);
  const path = uriToPath(uri);
  if (path === undefined)
    throw new AnswerError(`a URI the Editor cannot open: ${uri}`);
  return paths.fromServer(path);
}

// ---- capabilities ------------------------------------------------------------

/** A static capability's key, by feature. */
const PROVIDERS: Readonly<Record<RequestFeature, string>> = {
  definition: "definitionProvider",
  declaration: "declarationProvider",
  typeDefinition: "typeDefinitionProvider",
  implementation: "implementationProvider",
  references: "referencesProvider",
  hover: "hoverProvider",
  signatureHelp: "signatureHelpProvider",
  rename: "renameProvider",
  prepareRename: "renameProvider",
  codeAction: "codeActionProvider",
  executeCommand: "executeCommandProvider",
  rangeFormatting: "documentRangeFormattingProvider",
  formatting: "documentFormattingProvider",
  documentSymbol: "documentSymbolProvider",
  completion: "completionProvider",
  completionResolve: "completionProvider",
  inlineCompletion: "inlineCompletionProvider",
  semanticTokens: "semanticTokensProvider",
  semanticTokensRange: "semanticTokensProvider",
};

/** The method a dynamic registration names, by feature. */
const REGISTRATIONS: Readonly<Record<string, readonly Feature[]>> = {
  "textDocument/definition": ["definition"],
  "textDocument/declaration": ["declaration"],
  "textDocument/typeDefinition": ["typeDefinition"],
  "textDocument/implementation": ["implementation"],
  "textDocument/references": ["references"],
  "textDocument/hover": ["hover"],
  "textDocument/signatureHelp": ["signatureHelp"],
  "textDocument/rename": ["rename"],
  "textDocument/codeAction": ["codeAction"],
  "textDocument/rangeFormatting": ["rangeFormatting"],
  "textDocument/formatting": ["formatting"],
  "textDocument/documentSymbol": ["documentSymbol"],
  "textDocument/completion": ["completion"],
  "textDocument/inlineCompletion": ["inlineCompletion"],
  "textDocument/semanticTokens": ["semanticTokens", "semanticTokensRange"],
};

/**
 * What a server's `initialize` capabilities provide. Diagnostics are pushed
 * (`publishDiagnostics`), so every running server provides them.
 */
export function featuresOf(capabilities: unknown): Set<Feature> {
  const features = new Set<Feature>(["diagnostics"]);
  if (!isObject(capabilities)) return features;
  for (const [feature, key] of Object.entries(PROVIDERS) as [
    Feature,
    string,
  ][]) {
    const value = capabilities[key];
    if (value === undefined || value === null || value === false) continue;
    if (feature === "prepareRename") {
      if (isObject(value) && value["prepareProvider"] === true)
        features.add(feature);
      continue;
    }
    if (feature === "completionResolve") {
      if (isObject(value) && value["resolveProvider"] === true)
        features.add(feature);
      continue;
    }
    // The whole document and the viewport are each offered on their own.
    if (feature === "semanticTokens" && !hasFull(value)) continue;
    if (feature === "semanticTokensRange" && !hasRange(value)) continue;
    features.add(feature);
  }
  return features;
}

function hasFull(options: unknown): boolean {
  if (!isObject(options)) return false;
  const full = options["full"];
  return full === true || isObject(full);
}

function hasRange(options: unknown): boolean {
  if (!isObject(options)) return false;
  const range = options["range"];
  return range === true || isObject(range);
}

/** The features whose capability and registration carry trigger characters. */
const TRIGGERED: readonly TriggeredFeature[] = ["completion", "signatureHelp"];

function triggerList(options: unknown): string[] | undefined {
  if (!isObject(options)) return undefined;
  // Signature help's `retriggerCharacters` (`,` `)`) ask again while it shows: one list here.
  const list = [
    ...new Set(
      ["triggerCharacters", "retriggerCharacters"].flatMap((key) => {
        const value = options[key];
        return Array.isArray(value)
          ? value.filter(
              (one): one is string => typeof one === "string" && one !== "",
            )
          : [];
      }),
    ),
  ];
  return list.length > 0 ? list : undefined;
}

/** The trigger characters of a server's `initialize` capabilities, by feature. */
export function triggersOf(capabilities: unknown): LspTriggers {
  const triggers: Partial<Record<TriggeredFeature, string[]>> = {};
  if (!isObject(capabilities)) return triggers;
  for (const feature of TRIGGERED) {
    const list = triggerList(capabilities[PROVIDERS[feature]]);
    if (list) triggers[feature] = list;
  }
  return triggers;
}

/** The trigger characters a `client/registerCapability` registration adds. */
export function triggersOfRegistration(
  method: string,
  options: unknown,
): LspTriggers {
  const triggers: Partial<Record<TriggeredFeature, string[]>> = {};
  for (const feature of TRIGGERED) {
    if (REGISTRATIONS[method]?.includes(feature) !== true) continue;
    const list = triggerList(options);
    if (list) triggers[feature] = list;
  }
  return triggers;
}

/** The features a `client/registerCapability` registration adds. */
export function featuresOfRegistration(
  method: string,
  options: unknown,
): readonly Feature[] {
  const features = REGISTRATIONS[method] ?? [];
  if (method === "textDocument/semanticTokens")
    return features.filter((one) =>
      one === "semanticTokens" ? hasFull(options) : hasRange(options),
    );
  if (
    method === "textDocument/rename" &&
    isObject(options) &&
    options["prepareProvider"] === true
  )
    return [...features, "prepareRename"];
  if (
    method === "textDocument/completion" &&
    isObject(options) &&
    options["resolveProvider"] === true
  )
    return [...features, "completionResolve"];
  return features;
}

// ---- the client's capabilities ----------------------------------------------------

/**
 * What this client tells a server it does: `utf-16` alone, no snippets
 * (a snippet sent anyway is its plain text, `snippetText`), a completion
 * item's documentation, detail and additional edits resolved when it is
 * focused (`docs/language-servers.md`, "What the client does").
 */
export const CLIENT_CAPABILITIES: ClientCapabilities = {
  general: { positionEncodings: ["utf-16"] },
  workspace: {
    applyEdit: true,
    workspaceEdit: {
      documentChanges: true,
      resourceOperations: ["create", "rename", "delete"],
      failureHandling: "textOnlyTransactional",
    },
    configuration: true,
    workspaceFolders: true,
    didChangeConfiguration: { dynamicRegistration: false },
    didChangeWatchedFiles: { dynamicRegistration: true },
  },
  textDocument: {
    synchronization: {
      dynamicRegistration: true,
      didSave: true,
      willSave: false,
      willSaveWaitUntil: false,
    },
    publishDiagnostics: {
      relatedInformation: false,
      codeDescriptionSupport: false,
      // Unnecessary (1) is faded, Deprecated (2) struck through.
      tagSupport: { valueSet: [1, 2] },
    },
    completion: {
      dynamicRegistration: true,
      completionItem: {
        snippetSupport: false,
        documentationFormat: ["markdown", "plaintext"],
        insertReplaceSupport: false,
        deprecatedSupport: true,
        resolveSupport: {
          properties: ["documentation", "detail", "additionalTextEdits"],
        },
      },
      contextSupport: true,
    },
    hover: {
      dynamicRegistration: true,
      contentFormat: ["markdown", "plaintext"],
    },
    inlineCompletion: { dynamicRegistration: true },
    semanticTokens: {
      dynamicRegistration: true,
      // The whole with its edits since the last (`semanticTokens.ts`), and
      // the viewport while the whole is not there yet.
      requests: { full: { delta: true }, range: true },
      tokenTypes: [...SEMANTIC_TOKEN_TYPES],
      tokenModifiers: [...SEMANTIC_TOKEN_MODIFIERS],
      formats: ["relative"],
      overlappingTokenSupport: false,
      multilineTokenSupport: false,
    },
    signatureHelp: {
      dynamicRegistration: true,
      signatureInformation: {
        documentationFormat: ["markdown", "plaintext"],
        parameterInformation: { labelOffsetSupport: true },
        activeParameterSupport: true,
      },
      contextSupport: true,
    },
    definition: { dynamicRegistration: true, linkSupport: true },
    declaration: { dynamicRegistration: true, linkSupport: true },
    typeDefinition: { dynamicRegistration: true, linkSupport: true },
    implementation: { dynamicRegistration: true, linkSupport: true },
    references: { dynamicRegistration: true },
    documentSymbol: {
      dynamicRegistration: true,
      hierarchicalDocumentSymbolSupport: true,
    },
    codeAction: {
      dynamicRegistration: true,
      codeActionLiteralSupport: {
        codeActionKind: {
          valueSet: [
            "",
            "quickfix",
            "refactor",
            "refactor.extract",
            "refactor.inline",
            "refactor.rewrite",
            "source",
            "source.organizeImports",
          ],
        },
      },
      isPreferredSupport: true,
      disabledSupport: true,
    },
    formatting: { dynamicRegistration: true },
    rangeFormatting: { dynamicRegistration: true },
    rename: { dynamicRegistration: true, prepareSupport: true },
  },
  window: {
    workDoneProgress: true,
    showMessage: { messageActionItem: { additionalPropertiesSupport: false } },
    showDocument: { support: true },
  },
} as const;

/** The features DevHub asks of a server, by the client capability a server's `disable` names. */
const CLIENT_FEATURES: Readonly<
  Partial<Record<LspClientFeature, readonly Feature[]>>
> = {
  codeAction: ["codeAction"],
  completion: ["completion", "completionResolve"],
  declaration: ["declaration"],
  definition: ["definition"],
  documentSymbol: ["documentSymbol"],
  formatting: ["formatting"],
  hover: ["hover"],
  implementation: ["implementation"],
  inlineCompletion: ["inlineCompletion"],
  rangeFormatting: ["rangeFormatting"],
  references: ["references"],
  rename: ["rename", "prepareRename"],
  semanticTokens: ["semanticTokens", "semanticTokensRange"],
  signatureHelp: ["signatureHelp"],
  typeDefinition: ["typeDefinition"],
};

/**
 * The features a server's `disable` switches off (`[editor.language_servers.*]`):
 * never asked of it, whatever it says it provides. A name DevHub asks no
 * server yet (`inlayHint`, `codeLens`, …) switches off none of today's.
 */
export function disabledFeatures(
  disable: readonly LspClientFeature[],
): ReadonlySet<Feature> {
  return new Set(disable.flatMap((name) => CLIENT_FEATURES[name] ?? []));
}

/**
 * `CLIENT_CAPABILITIES` without the `textDocument` capabilities a server's
 * `disable` names, which it is then told DevHub does not have.
 */
export function clientCapabilitiesWithout(
  disable: readonly LspClientFeature[],
): ClientCapabilities {
  if (disable.length === 0) return CLIENT_CAPABILITIES;
  const textDocument: Record<string, unknown> = {
    ...CLIENT_CAPABILITIES.textDocument,
  };
  for (const name of disable) delete textDocument[name];
  return { ...CLIENT_CAPABILITIES, textDocument };
}

// ---- each feature, asked and answered ----------------------------------------------

/**
 * The version (the page's) of a file's text that a server has; `undefined`:
 * it was not given it, and reads the file on the disk.
 */
export type VersionOf = (file: FileRef) => number | undefined;

/** What an exchange has of the document and its server (`LanguageServer.request`). */
export interface Asking {
  readonly uri: string;
  /** The document's version, which an inline completion names. */
  readonly version: number;
  /** The server's own diagnostics of the document, for a code action's context. */
  readonly diagnostics: readonly unknown[];
  readonly paths: Paths;
  /** The versions the server has now of the documents open in it: taken before asking for an edit. */
  versions(): VersionOf;
  /** The document's text in a range, for a prepareRename that gives none. */
  textIn(range: Range): string;
  /** The word at a position, for prepareRename's `defaultBehavior`. */
  wordAt(pos: Pos): { range: Range; text: string } | null;
  /** The server's semantic token legend, when it has one. */
  legend(): SemanticLegend | undefined;
  /** Send `method` and wait for the server's own answer. */
  ask(method: string, params: unknown): Promise<unknown>;
  /** The whole document's tokens, kept per document with their edits (`SemanticTokenStore`). */
  tokens(previousResultId: string | undefined): Promise<SemanticTokensAnswer>;
}

/** A feature asked of a server: what of the page's is sent, and the server's answer as the feature's. */
type Exchange<F extends RequestFeature> = (
  at: RequestAt<F>,
  by: Asking,
) => Promise<FeatureAnswer<F>>;

/** At a position of the document. */
function atPos(at: { readonly pos: Pos }, { uri }: Asking) {
  return { textDocument: { uri }, position: toLspPosition(at.pos) };
}

function locationsAt(method: string) {
  return async (at: { readonly pos: Pos }, by: Asking) =>
    locationsOf(await by.ask(method, atPos(at, by)), by.paths);
}

/** Formatting's options, as the page sends them (the buffer's 'shiftwidth' and 'expandtab'). */
function formatting(at: {
  readonly tabSize: number;
  readonly insertSpaces: boolean;
}) {
  return { tabSize: at.tabSize, insertSpaces: at.insertSpaces };
}

const EXCHANGES: { readonly [F in RequestFeature]: Exchange<F> } = {
  definition: locationsAt("textDocument/definition"),
  declaration: locationsAt("textDocument/declaration"),
  typeDefinition: locationsAt("textDocument/typeDefinition"),
  implementation: locationsAt("textDocument/implementation"),
  references: async (at, by) =>
    locationsOf(
      await by.ask("textDocument/references", {
        ...atPos(at, by),
        context: { includeDeclaration: at.includeDeclaration !== false },
      }),
      by.paths,
    ),
  hover: async (at, by) =>
    hoverOf(await by.ask("textDocument/hover", atPos(at, by))),
  signatureHelp: async (at, by) =>
    signatureHelpOf(
      await by.ask("textDocument/signatureHelp", {
        ...atPos(at, by),
        context: {
          triggerKind: at.trigger === undefined ? 1 : 2,
          ...(at.trigger === undefined ? {} : { triggerCharacter: at.trigger }),
          isRetrigger: false,
        },
      }),
    ),
  rename: async (at, by) => {
    const asked = by.versions();
    const result = await by.ask("textDocument/rename", {
      ...atPos(at, by),
      newName: at.newName,
    });
    return result === null ? [] : workspaceEditOf(result, by.paths, asked);
  },
  prepareRename: async (at, by) =>
    prepareRenameOf(
      await by.ask("textDocument/prepareRename", atPos(at, by)),
      at.pos,
      by,
    ),
  codeAction: async (at, by) => {
    const range = toLspRange(at.range);
    const asked = by.versions();
    return codeActionsOf(
      await by.ask("textDocument/codeAction", {
        textDocument: { uri: by.uri },
        range,
        context: {
          diagnostics: by.diagnostics.filter((one) =>
            overlaps(isObject(one) ? one["range"] : undefined, range),
          ),
          triggerKind: 1,
        },
      }),
      by.paths,
      asked,
    );
  },
  executeCommand: async ({ command }, by) => {
    // The command's own result is for the server's edits, which arrive as `workspace/applyEdit`.
    await by.ask("workspace/executeCommand", {
      command: command.command,
      ...(command.arguments === undefined
        ? {}
        : { arguments: command.arguments }),
    });
    return null;
  },
  rangeFormatting: async (at, by) =>
    editsOrNone(
      await by.ask("textDocument/rangeFormatting", {
        textDocument: { uri: by.uri },
        range: toLspRange(at.range),
        options: formatting(at),
      }),
    ),
  formatting: async (at, by) =>
    editsOrNone(
      await by.ask("textDocument/formatting", {
        textDocument: { uri: by.uri },
        options: formatting(at),
      }),
    ),
  documentSymbol: async (_, by) =>
    documentSymbolsOf(
      await by.ask("textDocument/documentSymbol", {
        textDocument: { uri: by.uri },
      }),
    ),
  completion: async (at, by) =>
    completionOf(
      await by.ask("textDocument/completion", {
        ...atPos(at, by),
        context:
          at.trigger === undefined
            ? { triggerKind: 1 }
            : { triggerKind: 2, triggerCharacter: at.trigger },
      }),
    ),
  // The item as the server sent it (`CompletionItem.source`).
  completionResolve: async ({ item }, by) =>
    completionItemOf(await by.ask("completionItem/resolve", item)),
  inlineCompletion: async (at, by) =>
    // LSP 3.18's, with what Copilot's server reads too: the version and
    // the buffer's indent (`formattingOptions`).
    inlineCompletionsOf(
      await by.ask("textDocument/inlineCompletion", {
        textDocument: { uri: by.uri, version: by.version },
        position: toLspPosition(at.pos),
        context: { triggerKind: at.invoked ? 1 : 2 },
        formattingOptions: formatting(at),
      }),
    ),
  semanticTokens: (at, by) => by.tokens(at.previousResultId),
  semanticTokensRange: async (at, by) =>
    semanticTokensOf(
      await by.ask("textDocument/semanticTokens/range", {
        textDocument: { uri: by.uri },
        range: toLspRange(at.range),
      }),
      by.legend(),
    ),
};

/** Ask `feature` of a server: its answer as `Requests` says it. */
export function exchange<F extends RequestFeature>(
  feature: F,
  at: RequestAt<F>,
  by: Asking,
): Promise<FeatureAnswer<F>> {
  return EXCHANGES[feature](at, by);
}

function overlaps(value: unknown, range: LspRange): boolean {
  if (
    !isObject(value) ||
    !isPosition(value["start"]) ||
    !isPosition(value["end"])
  )
    return false;
  const before = (a: LspPosition, b: LspPosition): boolean =>
    a.line < b.line || (a.line === b.line && a.character < b.character);
  return (
    !before(value["end"], range.start) && !before(range.end, value["start"])
  );
}

// ---- answers -------------------------------------------------------------------

/**
 * `textDocument/inlineCompletion`'s answer (a list or an array) as
 * `InlineCompletions`: each item's text, range and command, and
 * the item itself as the server sent it (`source`), which its events
 * carry back (`LSP_INLINE_EVENTS`). A snippet (`StringValue`), which
 * DevHub asks for none of, is its plain text (`snippetText`).
 */
function inlineCompletionsOf(result: unknown): InlineCompletions {
  const items = Array.isArray(result)
    ? result
    : isObject(result)
      ? list(result["items"], "inline completion items")
      : [];
  return {
    items: items.map((item) => {
      if (!isObject(item))
        throw new AnswerError(
          `an inline completion item that is not LSP's: ${show(item)}`,
        );
      const given = item["insertText"];
      const text =
        typeof given === "string"
          ? given
          : isObject(given) &&
              given["kind"] === "snippet" &&
              typeof given["value"] === "string"
            ? snippetText(given["value"])
            : undefined;
      if (text === undefined)
        throw new AnswerError(
          `an inline completion whose text is neither a string nor a snippet: ${show(given)}`,
        );
      const command = item["command"];
      return {
        insertText: text,
        ...(isObject(item["range"])
          ? { range: fromLspRange(item["range"]) }
          : {}),
        ...(isObject(command) && typeof command["command"] === "string"
          ? {
              command: {
                title:
                  typeof command["title"] === "string" ? command["title"] : "",
                command: command["command"],
                ...(Array.isArray(command["arguments"])
                  ? { arguments: command["arguments"] }
                  : {}),
              },
            }
          : {}),
        ...(typeof item["filterText"] === "string"
          ? { filterText: item["filterText"] }
          : {}),
        source: item,
      };
    }),
  };
}

/** A server's semantic token legend (`semanticTokensProvider.legend`). */
export interface SemanticLegend {
  readonly tokenTypes: readonly string[];
  readonly tokenModifiers: readonly string[];
}

/** A legend from a server's capability or registration options; none when it gives none. */
export function legendOf(options: unknown): SemanticLegend | undefined {
  if (!isObject(options) || !isObject(options["legend"])) return undefined;
  const names = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((one): one is string => typeof one === "string")
      : [];
  return {
    tokenTypes: names(options["legend"]["tokenTypes"]),
    tokenModifiers: names(options["legend"]["tokenModifiers"]),
  };
}

/**
 * A server's `semanticTokens/full` data re-encoded in DevHub's legend
 * (`SEMANTIC_TOKEN_TYPES`, `SEMANTIC_TOKEN_MODIFIERS`): a token whose type
 * the legend lacks is dropped (the next one's line and column deltas are
 * made up so the others stay where they were), a modifier it lacks is
 * left off. The answer is `{ data }`, the same relative encoding.
 */
export function semanticTokensOf(
  result: unknown,
  legend: SemanticLegend | undefined,
): { readonly data: number[] } {
  if (result === null) return { data: [] };
  if (!isObject(result) || !Array.isArray(result["data"]))
    throw new AnswerError(
      `semantic tokens that are not LSP's: ${show(result)}`,
    );
  const raw = result["data"];
  if (raw.length % 5 !== 0 || raw.some((n) => typeof n !== "number"))
    throw new AnswerError("semantic tokens whose data is not LSP's");
  if (legend === undefined)
    throw new AnswerError("semantic tokens from a server with no legend");
  const typeMap = legend.tokenTypes.map((name) =>
    SEMANTIC_TOKEN_TYPES.indexOf(name),
  );
  const modifierMap = legend.tokenModifiers.map((name) =>
    SEMANTIC_TOKEN_MODIFIERS.indexOf(name),
  );
  const data: number[] = [];
  let line = 0;
  let column = 0;
  let lastLine = 0;
  let lastColumn = 0;
  for (let i = 0; i < raw.length; i += 5) {
    const [dLine, dColumn, length, type, modifiers] = raw.slice(
      i,
      i + 5,
    ) as number[];
    line += dLine;
    column = dLine === 0 ? column + dColumn : dColumn;
    const mapped = typeMap[type] ?? -1;
    if (mapped < 0) continue;
    let bits = 0;
    for (let bit = 0; bit < modifierMap.length; bit++) {
      const target = modifierMap[bit];
      if ((modifiers & (1 << bit)) !== 0 && target >= 0) bits |= 1 << target;
    }
    data.push(
      line - lastLine,
      line === lastLine ? column - lastColumn : column,
      length,
      mapped,
      bits,
    );
    lastLine = line;
    lastColumn = column;
  }
  return { data };
}

function list(value: unknown, what: string): readonly unknown[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value))
    throw new AnswerError(`${what} that is not a list: ${show(value)}`);
  return value;
}

function locationsOf(result: unknown, paths: Paths): Location[] {
  const many = result === null ? [] : Array.isArray(result) ? result : [result];
  return many.map((one) => {
    if (!isObject(one))
      throw new AnswerError(`a location that is not one: ${show(one)}`);
    // A LocationLink: its target, the selection within it.
    if ("targetUri" in one)
      return {
        file: fileOfUri(one["targetUri"], paths),
        range: fromLspRange(one["targetSelectionRange"] ?? one["targetRange"]),
      };
    return {
      file: fileOfUri(one["uri"], paths),
      range: fromLspRange(one["range"]),
    };
  });
}

/** `MarkupContent`, a `MarkedString` or a list of them, as Markdown. */
export function markdownOf(contents: unknown): string {
  if (typeof contents === "string") return contents;
  if (Array.isArray(contents))
    return contents
      .map((one) => markdownOf(one))
      .filter((text) => text !== "")
      .join("\n\n---\n\n");
  if (isObject(contents)) {
    if (
      typeof contents["kind"] === "string" &&
      typeof contents["value"] === "string"
    )
      return contents["kind"] === "markdown"
        ? contents["value"]
        : plainAsMarkdown(contents["value"]);
    if (
      typeof contents["language"] === "string" &&
      typeof contents["value"] === "string"
    )
      return `\`\`\`${contents["language"]}\n${contents["value"]}\n\`\`\``;
  }
  throw new AnswerError(`hover contents that are not LSP's: ${show(contents)}`);
}

function plainAsMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!<>|]/gu, (c) => `\\${c}`);
}

function documentationOf(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  return markdownOf(value);
}

function hoverOf(result: unknown): Hover | null {
  if (result === null) return null;
  if (!isObject(result))
    throw new AnswerError(`a hover that is not one: ${show(result)}`);
  const markdown = markdownOf(result["contents"]);
  return {
    markdown,
    ...(result["range"] === undefined || result["range"] === null
      ? {}
      : { range: fromLspRange(result["range"]) }),
  };
}

function signatureHelpOf(result: unknown): SignatureHelp | null {
  if (result === null) return null;
  if (!isObject(result))
    throw new AnswerError(`signature help that is not LSP's: ${show(result)}`);
  const signatures = list(result["signatures"], "signatures").map((one) => {
    if (!isObject(one) || typeof one["label"] !== "string")
      throw new AnswerError(`a signature that is not LSP's: ${show(one)}`);
    const documentation = documentationOf(one["documentation"]);
    return {
      label: one["label"],
      ...(documentation === undefined ? {} : { documentation }),
      ...(typeof one["activeParameter"] === "number"
        ? { activeParameter: one["activeParameter"] }
        : {}),
      parameters: list(one["parameters"], "parameters").map((parameter) => {
        if (!isObject(parameter))
          throw new AnswerError(
            `a parameter that is not LSP's: ${show(parameter)}`,
          );
        const doc = documentationOf(parameter["documentation"]);
        const label = parameter["label"];
        if (typeof label !== "string" && !isOffsets(label))
          throw new AnswerError(
            `a parameter whose label is not LSP's: ${show(label)}`,
          );
        return {
          label,
          ...(doc === undefined ? {} : { documentation: doc }),
        };
      }),
    };
  });
  const active =
    typeof result["activeSignature"] === "number"
      ? result["activeSignature"]
      : 0;
  const perSignature = (
    signatures[active] as { activeParameter?: number } | undefined
  )?.activeParameter;
  const activeParameter =
    perSignature ??
    (typeof result["activeParameter"] === "number"
      ? result["activeParameter"]
      : undefined);
  return {
    signatures: signatures.map(({ activeParameter: _, ...rest }) => rest),
    active,
    ...(activeParameter === undefined ? {} : { activeParameter }),
  };
}

/** A parameter's place in its signature's label: two offsets. */
function isOffsets(value: unknown): value is readonly [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((one) => typeof one === "number")
  );
}

/** A formatting's edits; `null` is none. */
function editsOrNone(result: unknown): TextEdit[] {
  return result === null ? [] : textEditsOf(result);
}

function textEditsOf(value: unknown): TextEdit[] {
  return list(value, "edits").map((edit) => {
    if (!isObject(edit) || typeof edit["newText"] !== "string")
      throw new AnswerError(`an edit that is not LSP's: ${show(edit)}`);
    return { range: fromLspRange(edit["range"]), text: edit["newText"] };
  });
}

/**
 * LSP's `WorkspaceEdit` as DevHub's: its steps in order, text edits per file
 * with the version they were made for (the page's, which is what this client
 * sends), and the file operations (`create`, `rename`, `delete`) with their
 * options. Where the server names no version (a `changes` map, a `null`),
 * it is the one it had when it was asked (`had`).
 */
export function workspaceEditOf(
  value: unknown,
  paths: Paths,
  had: VersionOf,
): WorkspaceEdit {
  if (!isObject(value))
    throw new AnswerError(`a workspace edit that is not one: ${show(value)}`);
  const out: WorkspaceEditStep[] = [];
  const textEdits = (
    uri: unknown,
    edits: unknown,
    named?: unknown,
  ): FileTextEdit => {
    const file = fileOfUri(uri, paths);
    const version = typeof named === "number" ? named : had(file);
    return {
      file,
      ...(version === undefined ? {} : { version }),
      edits: textEditsOf(edits),
    };
  };
  if (Array.isArray(value["documentChanges"])) {
    for (const change of value["documentChanges"]) {
      if (!isObject(change))
        throw new AnswerError(
          `a document change that is not one: ${show(change)}`,
        );
      if (typeof change["kind"] === "string") {
        out.push(fileOperationOf(change, paths));
        continue;
      }
      const doc = change["textDocument"];
      if (!isObject(doc))
        throw new AnswerError(
          `a document change with no document: ${show(change)}`,
        );
      out.push(textEdits(doc["uri"], change["edits"], doc["version"]));
    }
    return out;
  }
  if (isObject(value["changes"])) {
    for (const [uri, edits] of Object.entries(value["changes"]))
      out.push(textEdits(uri, edits));
  }
  return out;
}

/** LSP's `CreateFile`, `RenameFile` or `DeleteFile` as a `FileOperation`. */
function fileOperationOf(
  change: { [key: string]: unknown },
  paths: Paths,
): FileOperation {
  const options = isObject(change["options"]) ? change["options"] : {};
  const flags = <K extends string>(...names: K[]): { [N in K]?: boolean } => {
    const given: { [N in K]?: boolean } = {};
    for (const name of names) {
      const value = options[name];
      if (typeof value === "boolean") given[name] = value;
    }
    return given;
  };
  switch (change["kind"]) {
    case "create":
      return {
        kind: "create",
        file: fileOfUri(change["uri"], paths),
        ...flags("overwrite", "ignoreIfExists"),
      };
    case "rename":
      return {
        kind: "rename",
        from: fileOfUri(change["oldUri"], paths),
        to: fileOfUri(change["newUri"], paths),
        ...flags("overwrite", "ignoreIfExists"),
      };
    case "delete":
      return {
        kind: "delete",
        file: fileOfUri(change["uri"], paths),
        ...flags("recursive", "ignoreIfNotExists"),
      };
    default:
      throw new AnswerError(
        `a file operation that is not LSP's: ${show(change)}`,
      );
  }
}

function prepareRenameOf(
  result: unknown,
  at: Pos,
  { textIn, wordAt }: Asking,
): PrepareRename {
  if (result === null) return null;
  if (!isObject(result))
    throw new AnswerError(`a prepareRename that is not LSP's: ${show(result)}`);
  if (result["defaultBehavior"] === true) {
    const word = wordAt(at);
    return word === null ? null : { range: word.range, placeholder: word.text };
  }
  if ("start" in result) {
    const range = fromLspRange(result);
    return { range, placeholder: textIn(range) };
  }
  const range = fromLspRange(result["range"]);
  return {
    range,
    placeholder:
      typeof result["placeholder"] === "string"
        ? result["placeholder"]
        : textIn(range),
  };
}

function codeActionsOf(
  result: unknown,
  paths: Paths,
  had: VersionOf,
): CodeAction[] {
  return list(result, "code actions").map((one) => {
    if (!isObject(one) || typeof one["title"] !== "string")
      throw new AnswerError(`a code action that is not LSP's: ${show(one)}`);
    // A bare Command.
    if (typeof one["command"] === "string")
      return { title: one["title"], command: commandOf(one) };
    const disabled = isObject(one["disabled"])
      ? one["disabled"]["reason"]
      : undefined;
    return {
      title: one["title"],
      ...(typeof one["kind"] === "string" ? { kind: one["kind"] } : {}),
      ...(one["isPreferred"] === true ? { preferred: true } : {}),
      ...(typeof disabled === "string" ? { disabled } : {}),
      ...(isObject(one["edit"])
        ? { edit: workspaceEditOf(one["edit"], paths, had) }
        : {}),
      ...(isObject(one["command"])
        ? { command: commandOf(one["command"]) }
        : {}),
    };
  });
}

function commandOf(value: Record<string, unknown>): ServerCommand {
  if (typeof value["command"] !== "string")
    throw new AnswerError(`a command that is not LSP's: ${show(value)}`);
  return {
    title:
      typeof value["title"] === "string" ? value["title"] : value["command"],
    command: value["command"],
    ...(Array.isArray(value["arguments"])
      ? { arguments: value["arguments"] }
      : {}),
  };
}

/** LSP's `SymbolKind`, from 1. */
const SYMBOL_KINDS = [
  "file",
  "module",
  "namespace",
  "package",
  "class",
  "method",
  "property",
  "field",
  "constructor",
  "enum",
  "interface",
  "function",
  "variable",
  "constant",
  "string",
  "number",
  "boolean",
  "array",
  "object",
  "key",
  "null",
  "enumMember",
  "struct",
  "event",
  "operator",
  "typeParameter",
];

/** LSP's `CompletionItemKind`, from 1. */
const COMPLETION_KINDS = [
  "text",
  "method",
  "function",
  "constructor",
  "field",
  "variable",
  "class",
  "interface",
  "module",
  "property",
  "unit",
  "value",
  "enum",
  "keyword",
  "snippet",
  "color",
  "file",
  "reference",
  "folder",
  "enumMember",
  "constant",
  "struct",
  "event",
  "operator",
  "typeParameter",
];

function kindName(names: readonly string[], kind: unknown): string | undefined {
  return typeof kind === "number" ? names[kind - 1]?.toLowerCase() : undefined;
}

function documentSymbolsOf(result: unknown): DocumentSymbol[] {
  const symbol = (one: unknown): DocumentSymbol => {
    if (!isObject(one) || typeof one["name"] !== "string")
      throw new AnswerError(`a symbol that is not LSP's: ${show(one)}`);
    const kind = kindName(SYMBOL_KINDS, one["kind"]) ?? "null";
    // SymbolInformation: a location, no selection of its own.
    if (isObject(one["location"])) {
      const range = fromLspRange(one["location"]["range"]);
      return { name: one["name"], kind, range, selectionRange: range };
    }
    const children = list(one["children"], "children").map(symbol);
    return {
      name: one["name"],
      ...(typeof one["detail"] === "string" && one["detail"] !== ""
        ? { detail: one["detail"] }
        : {}),
      kind,
      range: fromLspRange(one["range"]),
      selectionRange: fromLspRange(one["selectionRange"]),
      ...(children.length === 0 ? {} : { children }),
    };
  };
  return list(result, "document symbols").map(symbol);
}

function completionOf(result: unknown): Completion {
  const items = Array.isArray(result)
    ? result
    : isObject(result)
      ? list(result["items"], "completion items")
      : [];
  const incomplete = isObject(result) && result["isIncomplete"] === true;
  return { incomplete, items: items.map(completionItemOf) };
}

/**
 * One completion item as a `CompletionItem`, the item as the
 * server sent it kept (`source`: `completionItem/resolve` sends it back).
 * Its text is the text edit's, else `insertText`, else the label; in
 * `InsertTextFormat.Snippet` (2), which DevHub does not ask for, its
 * plain text (`snippetText`).
 */
function completionItemOf(item: unknown): CompletionItem {
  if (!isObject(item) || typeof item["label"] !== "string")
    throw new AnswerError(`a completion item that is not LSP's: ${show(item)}`);
  const edit = isObject(item["textEdit"]) ? item["textEdit"] : undefined;
  const editRange =
    edit === undefined ? undefined : (edit["range"] ?? edit["insert"]);
  const kind = kindName(COMPLETION_KINDS, item["kind"]);
  const documentation = documentationOf(item["documentation"]);
  const additional = item["additionalTextEdits"];
  const text =
    edit !== undefined && typeof edit["newText"] === "string"
      ? edit["newText"]
      : typeof item["insertText"] === "string"
        ? item["insertText"]
        : item["label"];
  return {
    label: item["label"],
    ...(kind === undefined ? {} : { kind }),
    ...(typeof item["detail"] === "string" ? { detail: item["detail"] } : {}),
    ...(documentation === undefined ? {} : { documentation }),
    insertText: item["insertTextFormat"] === 2 ? snippetText(text) : text,
    ...(editRange === undefined ? {} : { range: fromLspRange(editRange) }),
    ...(Array.isArray(additional) && additional.length > 0
      ? { additionalTextEdits: textEditsOf(additional) }
      : {}),
    ...(typeof item["filterText"] === "string"
      ? { filterText: item["filterText"] }
      : {}),
    ...(typeof item["sortText"] === "string"
      ? { sortText: item["sortText"] }
      : {}),
    source: item,
  };
}

/**
 * A snippet (LSP's snippet syntax) as the plain text it stands for, with
 * the cursor after it: a tabstop (`$1`, `${1}`, `$0`) is nothing, a
 * placeholder (`${1:text}`) its text, a choice (`${1|a,b|}`) its first
 * option, a variable (`$NAME`, `${NAME:default}`) its default, else its
 * name (LSP's rule for a variable the client does not know; DevHub knows
 * none), a transform dropped; `\$` `\}` `\\` (and `\,` `\|` in a
 * choice) are the character. What is not the syntax is text as it is
 * (an unclosed `${` stays `${`). DevHub tells servers it takes no
 * snippets (`snippetSupport: false`), so this is for a server that sends
 * one anyway.
 */
export function snippetText(snippet: string): string {
  let at = 0;
  const peek = (n = 0) => snippet[at + n];
  const int = (): string | undefined => {
    const match = /^[0-9]+/u.exec(snippet.slice(at));
    if (!match) return undefined;
    at += match[0].length;
    return match[0];
  };
  const name = (): string | undefined => {
    const match = /^[_a-zA-Z][_a-zA-Z0-9]*/u.exec(snippet.slice(at));
    if (!match) return undefined;
    at += match[0].length;
    return match[0];
  };
  // Text up to one of `stops`, escapes taken: `\x` is `x` when x is `$`, `}`, `\` or a stop.
  const text = (stops: string): string => {
    let out = "";
    while (at < snippet.length) {
      const ch = snippet[at]!;
      if (ch === "\\" && at + 1 < snippet.length) {
        const next = snippet[at + 1]!;
        if (`$}\\${stops}`.includes(next)) {
          out += next;
          at += 2;
          continue;
        }
      }
      if (stops.includes(ch)) break;
      if (ch === "$") {
        const start = at;
        const one = element(stops);
        if (one !== undefined) {
          out += one;
          continue;
        }
        at = start + 1;
        out += "$";
        continue;
      }
      out += ch;
      at++;
    }
    return out;
  };
  // A transform's `/regex/format/options}`: skipped, escapes and all.
  const transform = (): boolean => {
    for (let slashes = 0; slashes < 3; ) {
      const ch = peek();
      if (ch === undefined) return false;
      if (ch === "\\") at += 2;
      else {
        if (ch === "/") slashes++;
        at++;
      }
    }
    while (/[a-z]/u.test(peek() ?? "")) at++;
    return true;
  };
  // At a `$`: the element's text, or `undefined` (at moved) when it is no element.
  // Each place is read once for each set of stops: text after an unclosed `${`
  // is read again as text, and unclosed ones nested would double it each time.
  const read = new Map<string, { text: string | undefined; end: number }>();
  const element = (stops: string): string | undefined => {
    const set = [...new Set(stops)].sort().join("");
    const key = `${String(at)} ${set}`;
    const known = read.get(key);
    if (known !== undefined) {
      at = known.end;
      return known.text;
    }
    const one = readElement(set);
    read.set(key, { text: one, end: at });
    return one;
  };
  const readElement = (stops: string): string | undefined => {
    at++;
    const bare = int() ?? name();
    if (bare !== undefined) return /^[0-9]/u.test(bare) ? "" : bare;
    if (peek() !== "{") return undefined;
    at++;
    const id = int();
    const variable = id === undefined ? name() : undefined;
    if (id === undefined && variable === undefined) return undefined;
    if (peek() === "}") {
      at++;
      return variable ?? "";
    }
    if (peek() === ":") {
      at++;
      const inner = text(`}${stops}`);
      if (peek() !== "}") return undefined;
      at++;
      return inner;
    }
    if (peek() === "|" && id !== undefined) {
      at++;
      const options = [text(",|")];
      while (peek() === ",") {
        at++;
        options.push(text(",|"));
      }
      if (peek() !== "|" || peek(1) !== "}") return undefined;
      at += 2;
      return options[0];
    }
    if (peek() === "/") {
      if (!transform() || peek() !== "}") return undefined;
      at++;
      return variable ?? "";
    }
    return undefined;
  };
  let out = "";
  while (at < snippet.length) {
    out += text("");
    // An unmatched `}` at the top is text.
    if (at < snippet.length) {
      out += snippet[at];
      at++;
    }
  }
  return out;
}

// ---- diagnostics -------------------------------------------------------------------

/** LSP's `DiagnosticSeverity`, from 1. */
const SEVERITIES: readonly Severity[] = ["error", "warning", "info", "hint"];

/** `publishDiagnostics`' diagnostics as the page's. */
export function diagnosticsOf(value: unknown): Diagnostic[] {
  return list(value, "diagnostics").map((one) => {
    if (!isObject(one) || typeof one["message"] !== "string")
      throw new AnswerError(`a diagnostic that is not LSP's: ${show(one)}`);
    const severity =
      typeof one["severity"] === "number"
        ? (SEVERITIES[one["severity"] - 1] ?? "error")
        : "error";
    const code = one["code"];
    const tags = (Array.isArray(one["tags"]) ? one["tags"] : []).flatMap(
      (tag) =>
        tag === 1
          ? (["unnecessary"] as const)
          : tag === 2
            ? (["deprecated"] as const)
            : [],
    );
    return {
      range: fromLspRange(one["range"]),
      severity,
      message: one["message"],
      ...(typeof one["source"] === "string" ? { source: one["source"] } : {}),
      ...(typeof code === "string" || typeof code === "number"
        ? { code: String(code) }
        : {}),
      ...(tags.length === 0 ? {} : { tags }),
    };
  });
}

/** `window/showMessage`'s `MessageType`. */
export function severityOfMessage(type: unknown): LspMessageSeverity {
  return type === 1
    ? "error"
    : type === 2
      ? "warning"
      : type === 3
        ? "info"
        : "log";
}
