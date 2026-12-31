/**
 * What the Editor knows of a buffer's language: the types of the ports and
 * their empty implementations (`docs/language-servers.md` "Into the core").
 *
 * What is asked and answered is `model/languageRequests.ts`'s.
 */

import { type EditorError, uncoded } from "../../model/vimErrors";
import { graphemes } from "../../model/graphemes";
import type { PickRow } from "../../model/pickRow";
import { TRUST_IT, STARTS_ONCE_TRUSTED } from "../../model/trust";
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

export interface Language {
  /** Monaco's language id (`editor.language`): `"rust"`, `"plaintext"`. */
  readonly id: string;
  readonly lineComment?: string;
  /** Its start and end (`/*`, `*\/`). */
  readonly blockComment?: readonly [string, string];
}

/**
 * A language whose configuration has not loaded yet answers its id alone
 * (`docs/language-servers.md` "Language facts").
 */
export interface Languages {
  facts(id: string): Language;
}

// ---- the edit applier -------------------------------------------------------------

export interface WorkspaceEdits {
  /**
   * Carry out `edit`. The edits to the command's own buffer (`here`) are made
   * through `here.edit`; every other buffer gets one undo step of its own, a
   * file not loaded is loaded as a hidden buffer and left modified, and file
   * operations go through the Workspace's files. A file operation on `here`'s
   * file puts the whole edit on the page's own path (`here` is then edited as
   * any other buffer).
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

export const noWorkspaceEdits: WorkspaceEdits = {
  apply: () => "ここには言語サーバーの編集を適用する仕組みがありません",
};

// ---- the port ----------------------------------------------------------------------

export type { PendingAnswer } from "./pending";

interface AskingContext {
  readonly features: Pick<LanguageFeatures, "servers">;
  readonly language: { readonly id: string };
}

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

export const NO_SERVERS_AWAY: ServersAway = {
  coming: [],
  down: [],
  untrusted: [],
};

export interface LanguageFeatures {
  provides(feature: Feature): boolean;
  /** The servers of the buffer's language that do not run; none: it has no server, nor may yet turn out to. */
  servers(): ServersAway | undefined;
  /** Sorted, as last published. */
  diagnostics(): readonly Diagnostic[];
  request<F extends RequestFeature>(
    feature: F,
    at: RequestAt<F>,
  ): PendingAnswer<FeatureAnswer<F>>;
  /** LSP's `triggerCharacters` (`.` for a member), every server's together. */
  triggerCharacters(feature: TriggeredFeature): readonly string[];
}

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

export const noLanguageFeatures: LanguageFeatures = {
  provides: () => false,
  servers: () => undefined,
  diagnostics: () => [],
  request(feature) {
    throw new Error(`languageFeatures: no server provides ${feature}`);
  },
  triggerCharacters: () => [],
};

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

export const ADD_SERVER = "lsp add";

export const SERVER_INFO = "lsp info";

/**
 * Servers that wait for the folder's trust are said first: the person starts
 * them with a press.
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

export function serves(ctx: CommandAsking, feature: Feature): boolean {
  if (ctx.features.provides(feature)) return true;
  ctx.error(noLanguageServer(ctx, feature));
  return false;
}

export const notFound = (server: string, what: string): EditorError =>
  uncoded(`${server}: ${what}が見つかりません`);

function named(names: readonly string[]): string {
  const known = names.filter((name) => name !== "").join("、");
  return `言語サーバー${known === "" ? "" : ` ${known} `}`;
}

export function serversUntrusted(
  features: Pick<LanguageFeatures, "servers">,
): string | undefined {
  const waiting = features.servers()?.untrusted ?? [];
  return waiting.length === 0
    ? undefined
    : `フォルダを信頼していないため、${named(waiting)}を起動していません。${TRUST_IT}${STARTS_ONCE_TRUSTED}`;
}

// ---- floats ----------------------------------------------------------------------------

export type FloatAbout = "hover" | "diagnostic";

export type FloatSide = "above" | "below";

export interface FloatAsk {
  readonly at: Pos;
  readonly markdown: string;
  /** Default: above. */
  readonly prefer?: FloatSide;
  /**
   * It stays while the text and the cursor change (signature help, while
   * typing the arguments); the window changing or scrolling still closes it.
   */
  readonly follows?: boolean;
  /** Absent: no command gives it the keys (signature help). */
  readonly about?: FloatAbout;
}

/** The page's one float (`docs/language-servers.md` "Floats"). */
export interface Floats {
  open(request: FloatAsk): void;
  focus(...about: readonly FloatAbout[]): boolean;
  close(): void;
}

export const noFloats: Floats = {
  open: () => undefined,
  focus: () => false,
  close: () => undefined,
};

// ---- the pickers -------------------------------------------------------------------

/** `resume`: the last one again, as it was closed. */
export type PickerKind = "files" | "grep" | "buffers" | "resume";

/**
 * The page's pickers (`page/picker/pickers.ts`). They open over the window
 * the command ran in; choosing a row acts there itself, so a command only
 * names the picker or hands it the answer.
 */
export interface PickerPort {
  symbols(symbols: readonly DocumentSymbol[]): void;
  /** False when there are no pickers here: the command says so. */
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
 * `codeAction`'s actions): each answers `undefined` when the person cancels. A
 * command waits with `awaitResult(…, { deadline: { kind: "person" } })`.
 */
export interface Prompts {
  /** Answers the index of the row chosen. */
  choose(request: {
    readonly title: string;
    readonly question: string;
    readonly rows: readonly PickRow[];
  }): PendingAnswer<number | undefined>;
  input(request: {
    readonly title: string;
    readonly question: string;
    readonly default: string;
  }): PendingAnswer<string | undefined>;
}

const nobodyToAsk = (): never => {
  throw new Error("languageFeatures: no quick pick here");
};

export const noPrompts: Prompts = {
  choose: nobodyToAsk,
  input: nobodyToAsk,
};

// ---- the insert-mode ports ---------------------------------------------------------

export type InlinePart = "all" | "word" | "line";

/**
 * Ghost text (`docs/language-servers.md` "Ghost text: Monaco's inline
 * completions"). Every method runs inside the key's engine call.
 */
export interface InlineSuggestions {
  shown(): boolean;
  /**
   * Types what is accepted and answers it (for the insert log); `undefined`
   * when nothing was shown.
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
  readonly trigger?: string;
}

export interface MenuOpening extends PopupOpening {
  readonly popup: boolean;
  readonly preselect: boolean;
}

/**
 * The completion menu (`docs/language-servers.md` "Keys that depend on what is
 * shown", "Completion: Monaco's widget").
 */
export interface CompletionMenu {
  /** Open, or asking the servers to open (an accept then finds no item). */
  visible(): boolean;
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
 * The window's signature help (`docs/language-servers.md` "Signature help").
 * Every method runs inside the key's engine call.
 */
export interface SignaturePopup {
  /** Shown, or being asked for. */
  visible(): boolean;
  open(how?: PopupOpening): void;
  close(): void;
}

export const noSignaturePopup: SignaturePopup = {
  visible: () => false,
  open: () => undefined,
  close: () => undefined,
};

export const noInlineSuggestions: InlineSuggestions = {
  shown: () => false,
  accept: () => undefined,
  dismiss: () => undefined,
  cycle: () => undefined,
  request: () => undefined,
};

export const noCompletionMenu: CompletionMenu = {
  visible: () => false,
  open: () => undefined,
  hasSelection: () => false,
  move: () => undefined,
  accept: () => undefined,
  cancel: () => undefined,
};
