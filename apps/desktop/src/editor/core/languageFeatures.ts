/**
 * What the Editor knows of a buffer's language (`docs/language-servers.md`
 * "Into the core"): its facts (`CommandContext.language`), what its
 * language servers offer (`CommandContext.features`, the `LanguageFeatures`
 * port), and the two insert-mode ports whose state some keys check first
 * (`InsertContext.inline`, `InsertContext.menu`).
 *
 * The core only holds the types and the empty implementations. The page
 * gives the real ports to `createEngine` (the language facts from
 * `monaco/languageConfig.ts`; the features over the toolchain host;
 * the menu; the ghost text), and a test gives fakes
 * (`languageFeatures.testKit.ts`).
 *
 * What is asked and answered is `model/languageRequests.ts`'s, which the hosts
 * and the wire to them name too; here is the port the core asks by.
 */

import { type EditorError, uncoded } from "../../model/vimErrors";
import { graphemes } from "../../model/graphemes";
import type { PickRow } from "../../model/pickRow";
import { UNTRUSTED_WORD, STARTS_ONCE_TRUSTED } from "../../model/trust";
import type {
  FeatureAnswer,
  Diagnostic,
  DocumentSymbol,
  Feature,
  RequestAt,
  RequestFeature,
  TriggeredFeature,
  WorkspaceEdit,
} from "../../model/languageRequests";
import type { ChangeContext } from "./context";
import type { PendingAnswer } from "./pending";
import type { Pos } from "./types";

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

// ---- the edit applier -------------------------------------------------------------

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
   * Its words refuse the whole edit, nothing changed: a version
   * that moved, a range not in its buffer, overlapping edits, a container
   * file, a buffer that cannot be changed. `undefined`: what could be
   * checked now was, and `here`'s edits are made; what waits for a file to
   * be read or a file operation goes on after, its failure said by the
   * page.
   */
  apply(
    edit: WorkspaceEdit,
    here: Pick<ChangeContext, "buffer" | "edit">,
  ): string | undefined;
}

/** No applier (a test without a page): an edit is refused. */
export const noWorkspaceEdits: WorkspaceEdits = {
  apply: () => "ここには言語サーバーの編集を適用する仕組みがありません",
};

// ---- the port ----------------------------------------------------------------------

/**
 * A request on its way: who answers and what is asked (the wait's
 * messages), and its answer. The one type the engine waits on
 * (`pending.ts`, `ChangeContext.awaitResult`).
 */
export type { PendingAnswer } from "./pending";

/** What `noLanguageServer` reads of a command's context. */
interface AskingContext {
  readonly features: Pick<LanguageFeatures, "servers">;
  readonly language: { readonly id: string };
}

/** What `serves` reads of a command's context, and where it says why not. */
interface CommandAsking extends AskingContext {
  readonly features: Pick<LanguageFeatures, "servers" | "provides">;
  error(error: EditorError): void;
}

/** The servers of a buffer's language that do not run now, by name. */
export interface ServersAway {
  /** Being started or installed: they come by themselves. One still unnamed (its host has not said) is "". */
  readonly coming: readonly string[];
  /** Failed, stopped, or starting for very long: they may stay so until somebody acts. */
  readonly down: readonly string[];
  /** Not started, since the folder is not trusted: they start once the person trusts it. */
  readonly untrusted: readonly string[];
}

/** Nobody to wait for, and nobody to say. */
export const NO_SERVERS_AWAY: ServersAway = {
  coming: [],
  down: [],
  untrusted: [],
};

/** What the current buffer's language servers offer (`CommandContext.features`). */
export interface LanguageFeatures {
  /** Synchronous: what the current buffer's servers offer now. */
  provides(feature: Feature): boolean;
  /** The servers of the buffer's language that do not run; none: it has no server, nor may yet turn out to. */
  servers(): ServersAway | undefined;
  /** The buffer's diagnostics, sorted, as last published (`]d`, `gd`). */
  diagnostics(): readonly Diagnostic[];
  /** One request at the primary cursor (or a range), answered later. */
  request<F extends RequestFeature>(
    feature: F,
    at: RequestAt<F>,
  ): PendingAnswer<FeatureAnswer<F>>;
  /**
   * The characters whose typing asks the servers again (LSP's
   * `triggerCharacters`: `.` for a member), every server's together.
   */
  triggerCharacters(feature: TriggeredFeature): readonly string[];
}

/** The trigger character of `feature` that `typed` ends with, if it does. */
export function triggerTyped(
  features: LanguageFeatures,
  feature: TriggeredFeature,
  typed: string,
): string | undefined {
  const last = graphemes(typed).at(-1)?.text;
  return last !== undefined &&
    features.triggerCharacters(feature).includes(last)
    ? last
    : undefined;
}

/** No language server: what an engine has when it is given none. */
export const noLanguageFeatures: LanguageFeatures = {
  provides: () => false,
  servers: () => undefined,
  diagnostics: () => [],
  request(feature) {
    throw new Error(`languageFeatures: no server provides ${feature}`);
  },
  triggerCharacters: () => [],
};

/** Each feature in words, for the messages and the status bar. */
export const FEATURE_WORDS: Readonly<Record<Feature, string>> = {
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

/** The line that opens Settings at the server to add for the buffer's language. */
export const ADD_SERVER = "lsp add";

/** The command that lists the language servers and how they are. */
export const SERVER_INFO = "lsp info";

/**
 * Why `feature` cannot be asked: a server that may offer it is still coming
 * or does not run, no server of the language offers it
 * (`rust の言語サーバーはどれもホバーを提供していません`), or the language has
 * no server at all, with the line that adds one. Servers that wait for the
 * folder's trust are said first: the person starts them with a press.
 */
export function noLanguageServer(
  { features, language: { id: language } }: AskingContext,
  feature: Feature,
): EditorError {
  const away = features.servers();
  if (away === undefined)
    return uncoded(
      `${language} の言語サーバーが設定されていません。:${ADD_SERVER} で追加できます`,
    );
  const waiting = serversUntrusted(features);
  if (waiting !== undefined) return uncoded(waiting);
  if (away.coming.length > 0)
    return uncoded(
      `${named(away.coming)}を起動しています。起動してから、もう一度実行してください`,
    );
  if (away.down.length > 0)
    return uncoded(
      `${named(away.down)}が動いていません。理由は :${SERVER_INFO} で確認できます`,
    );
  return uncoded(
    `${language} の言語サーバーはどれも${FEATURE_WORDS[feature]}を提供していません`,
  );
}

/** Whether `feature` can be asked now; when it cannot, why is said on the message line. */
export function serves(ctx: CommandAsking, feature: Feature): boolean {
  if (ctx.features.provides(feature)) return true;
  ctx.error(noLanguageServer(ctx, feature));
  return false;
}

/** Servers, by name, in a sentence that goes on after them. */
function named(names: readonly string[]): string {
  const known = names.filter((name) => name !== "").join("、");
  return `言語サーバー${known === "" ? "" : ` ${known} `}`;
}

/** That servers of the buffer wait for the person to trust the folder, and how to; `undefined`: none does. */
export function serversUntrusted(
  features: Pick<LanguageFeatures, "servers">,
): string | undefined {
  const waiting = features.servers()?.untrusted ?? [];
  return waiting.length === 0
    ? undefined
    : `フォルダを信頼していないため、${named(waiting)}を起動していません。ステータスバーの「${UNTRUSTED_WORD}」を押して${STARTS_ONCE_TRUSTED}`;
}

// ---- floats ----------------------------------------------------------------------------

/** What a float tells, for the command that asks for the keys of its own (`Floats.focus`). */
export type FloatAbout = "hover" | "diagnostic";

/** Which side of its position a float is on. */
export type FloatSide = "above" | "below";

/** What is asked to be shown in the float. */
export interface FloatAsk {
  readonly at: Pos;
  /** Markdown: a fenced block is drawn as code. */
  readonly markdown: string;
  /** Above the position (the default) or below it. */
  readonly prefer?: FloatSide;
  /**
   * It stays while the text and the cursor change (signature help, while
   * typing the arguments); the window changing or scrolling still closes it.
   */
  readonly follows?: boolean;
  /** Absent: no command gives it the keys (signature help). */
  readonly about?: FloatAbout;
}

/**
 * The page's one float (`docs/language-servers.md` "Floats"): what `K`
 * (hover), `gd` (diagnostics) and signature help show at a position of
 * the current window. Unfocused when opened, the editor keeping the keys; it
 * closes by itself when the text, the cursor, the window or its scroll change.
 */
export interface Floats {
  /** Open it at `at`, replacing one that is open. */
  open(request: FloatAsk): void;
  /**
   * Give the open float the keys (`K` again) when it is one of `about`:
   * false when it is not, or none is open.
   */
  focus(...about: readonly FloatAbout[]): boolean;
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
export interface PickerPort {
  /** A buffer's symbols (`gO`, VS Code's Go to Symbol look: `page/picker/symbols.ts`). */
  symbols(symbols: readonly DocumentSymbol[]): void;
  /** Open `kind`; false when there are no pickers here (the command says so). */
  open(kind: PickerKind): boolean;
}

/** No pickers (a command line, a page's code view, a test without a page). */
export const noPickers: PickerPort = {
  symbols: () => undefined,
  open: () => false,
};

// ---- asking the person -------------------------------------------------------------

/**
 * DevHub's quick pick as a command waits for it (`rename`'s name,
 * `codeAction`'s actions): each answers `undefined` when the person cancels. A command
 * waits with `awaitResult(…, { deadlineMs: "person" })`, so the answer is
 * given inside the command's undo step and keys typed meanwhile are held.
 */
export interface Prompts {
  /** Choose one of `rows`: its index. */
  choose(request: {
    readonly title: string;
    readonly question: string;
    readonly rows: readonly PickRow[];
  }): PendingAnswer<number | undefined>;
  /** Type a line, starting with `default`. */
  input(request: {
    readonly title: string;
    readonly question: string;
    readonly default: string;
  }): PendingAnswer<string | undefined>;
}

const nobodyToAsk = (): never => {
  throw new Error("languageFeatures: no quick pick here");
};

/** No quick pick (a test without a page): asking is an error. */
export const noPrompts: Prompts = {
  choose: nobodyToAsk,
  input: nobodyToAsk,
};

// ---- the insert-mode ports ---------------------------------------------------------

/** How much of a suggestion is accepted. */
export type InlinePart = "all" | "word" | "line";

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
  accept(part: InlinePart): AcceptedItem | undefined;
  /** Hide it, and cancel its request on the way (`$/cancelRequest`). */
  dismiss(): void;
  /** Show the next or previous item, asking when none is shown. */
  cycle(by: 1 | -1): void;
  /** Ask for it, from typing: once typing has stopped a while, superseding the last request. */
  request(): void;
}

/** What opens a popup the servers fill: neither, a command. */
export interface PopupOpening {
  /** Opened by typing: no answer shows nothing, where an asked one says there is none. */
  readonly auto?: boolean;
  /** The trigger character typed, which the server is told. */
  readonly trigger?: string;
}

/** How the completion menu opens. */
export interface MenuOpening extends PopupOpening {
  /** The selected item's documentation is shown beside the menu (`editor.completion.documentation`). */
  readonly popup: boolean;
  /** The first item is selected as it shows (`editor.completion.preselect`), else none is until `move`. */
  readonly preselect: boolean;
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
   * Ask the buffer's servers and show their items.
   */
  open(how: MenuOpening): void;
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
   */
  open(how?: PopupOpening): void;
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
