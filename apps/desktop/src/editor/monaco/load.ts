/**
 * Monaco, as the Editor page loads it. This is the one module that imports
 * `monaco-editor` itself, so it is the whole list of what Monaco brings beyond
 * its core: `docs/editor.md` "Keys: what reaches Monaco" and "Bundling",
 * `docs/language-servers.md` "Completion: Monaco's widget" and "Languages,
 * roots and feature switches".
 */

import { throwUnhandled } from "../../model/failure";
import type { Size } from "../../model/geometry";
import type { InlinePart } from "../core/languageFeatures";
import * as monaco from "monaco-editor/editor/editor.api.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import "monaco-editor/features/folding/register.js";
import { SuggestController } from "monaco-editor/editor/contrib/suggest/browser/suggestController.js";
import { SuggestWidget } from "monaco-editor/editor/contrib/suggest/browser/suggestWidget.js";
import "monaco-editor/features/inlineCompletions/register.js";
import { InlineCompletionsController } from "monaco-editor/editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.js";
import "monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens.js";
import "monaco-editor/features/semanticTokens/register.js";
import { computeRanges } from "monaco-editor/editor/contrib/folding/browser/indentRangeProvider.js";
import { isCancellationError } from "monaco-editor/base/common/errors.js";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices.js";
import { ILayoutService } from "monaco-editor/platform/layout/browser/layoutService.js";
import { IContextViewService } from "monaco-editor/platform/contextview/browser/contextView.js";
import { ContextViewService } from "monaco-editor/platform/contextview/browser/contextViewService.js";
import { SyncDescriptor } from "monaco-editor/platform/instantiation/common/descriptors.js";
import { ILanguageConfigurationService } from "monaco-editor/editor/common/languages/languageConfigurationRegistry.js";
// Every Monarch grammar Monaco ships but `hcl`'s, which is registered below.
import "monaco-editor/languages/definitions/abap/register.js";
import "monaco-editor/languages/definitions/apex/register.js";
import "monaco-editor/languages/definitions/azcli/register.js";
import "monaco-editor/languages/definitions/bat/register.js";
import "monaco-editor/languages/definitions/bicep/register.js";
import "monaco-editor/languages/definitions/cameligo/register.js";
import "monaco-editor/languages/definitions/clojure/register.js";
import "monaco-editor/languages/definitions/coffee/register.js";
import "monaco-editor/languages/definitions/cpp/register.js";
import "monaco-editor/languages/definitions/csharp/register.js";
import "monaco-editor/languages/definitions/csp/register.js";
import "monaco-editor/languages/definitions/css/register.js";
import "monaco-editor/languages/definitions/cypher/register.js";
import "monaco-editor/languages/definitions/dart/register.js";
import "monaco-editor/languages/definitions/dockerfile/register.js";
import "monaco-editor/languages/definitions/ecl/register.js";
import "monaco-editor/languages/definitions/elixir/register.js";
import "monaco-editor/languages/definitions/flow9/register.js";
import "monaco-editor/languages/definitions/freemarker2/register.js";
import "monaco-editor/languages/definitions/fsharp/register.js";
import "monaco-editor/languages/definitions/go/register.js";
import "monaco-editor/languages/definitions/graphql/register.js";
import "monaco-editor/languages/definitions/handlebars/register.js";
import "monaco-editor/languages/definitions/html/register.js";
import "monaco-editor/languages/definitions/ini/register.js";
import "monaco-editor/languages/definitions/java/register.js";
import "monaco-editor/languages/definitions/javascript/register.js";
import "monaco-editor/languages/definitions/julia/register.js";
import "monaco-editor/languages/definitions/kotlin/register.js";
import "monaco-editor/languages/definitions/less/register.js";
import "monaco-editor/languages/definitions/lexon/register.js";
import "monaco-editor/languages/definitions/liquid/register.js";
import "monaco-editor/languages/definitions/lua/register.js";
import "monaco-editor/languages/definitions/m3/register.js";
import "monaco-editor/languages/definitions/markdown/register.js";
import "monaco-editor/languages/definitions/mdx/register.js";
import "monaco-editor/languages/definitions/mips/register.js";
import "monaco-editor/languages/definitions/msdax/register.js";
import "monaco-editor/languages/definitions/mysql/register.js";
import "monaco-editor/languages/definitions/objective-c/register.js";
import "monaco-editor/languages/definitions/pascal/register.js";
import "monaco-editor/languages/definitions/pascaligo/register.js";
import "monaco-editor/languages/definitions/perl/register.js";
import "monaco-editor/languages/definitions/pgsql/register.js";
import "monaco-editor/languages/definitions/php/register.js";
import "monaco-editor/languages/definitions/pla/register.js";
import "monaco-editor/languages/definitions/postiats/register.js";
import "monaco-editor/languages/definitions/powerquery/register.js";
import "monaco-editor/languages/definitions/powershell/register.js";
import "monaco-editor/languages/definitions/protobuf/register.js";
import "monaco-editor/languages/definitions/pug/register.js";
import "monaco-editor/languages/definitions/python/register.js";
import "monaco-editor/languages/definitions/qsharp/register.js";
import "monaco-editor/languages/definitions/r/register.js";
import "monaco-editor/languages/definitions/razor/register.js";
import "monaco-editor/languages/definitions/redis/register.js";
import "monaco-editor/languages/definitions/redshift/register.js";
import "monaco-editor/languages/definitions/restructuredtext/register.js";
import "monaco-editor/languages/definitions/ruby/register.js";
import "monaco-editor/languages/definitions/rust/register.js";
import "monaco-editor/languages/definitions/sb/register.js";
import "monaco-editor/languages/definitions/scala/register.js";
import "monaco-editor/languages/definitions/scheme/register.js";
import "monaco-editor/languages/definitions/scss/register.js";
import "monaco-editor/languages/definitions/shell/register.js";
import "monaco-editor/languages/definitions/solidity/register.js";
import "monaco-editor/languages/definitions/sophia/register.js";
import "monaco-editor/languages/definitions/sparql/register.js";
import "monaco-editor/languages/definitions/sql/register.js";
import "monaco-editor/languages/definitions/st/register.js";
import "monaco-editor/languages/definitions/swift/register.js";
import "monaco-editor/languages/definitions/systemverilog/register.js";
import "monaco-editor/languages/definitions/tcl/register.js";
import "monaco-editor/languages/definitions/twig/register.js";
import "monaco-editor/languages/definitions/typescript/register.js";
import "monaco-editor/languages/definitions/typespec/register.js";
import "monaco-editor/languages/definitions/vb/register.js";
import "monaco-editor/languages/definitions/wgsl/register.js";
import "monaco-editor/languages/definitions/xml/register.js";
import "monaco-editor/languages/definitions/yaml/register.js";
import * as hclGrammar from "monaco-editor/languages/definitions/hcl/hcl.js";
import * as nimGrammar from "./grammars/nim";
import * as jsonGrammar from "./grammars/json";
import * as tomlGrammar from "./grammars/toml";
import * as gitcommitGrammar from "./grammars/gitcommit";
import { floatLayer } from "../../shell/window/floats";
import { windowSize } from "../../shell/windowSize";

SuggestWidget.LOADING_MESSAGE = "読み込み中…";
SuggestWidget.NO_SUGGESTIONS_MESSAGE = "候補はありません。";

const MONACO_FLOATS = "devhub-monaco-floats";

/**
 * Where Monaco draws what floats out of an editor (its context views: a diff's
 * revert menu, a hover of its own): one box of no size in the window's float
 * layer (`shell/window/floats.ts`), which holds Monaco's own tiers under the
 * layer's (`editor.css`). Monaco's default is the box of an editor, or the
 * body: there it is clipped to that editor's frame, or lies unseen under a
 * browser page beside it.
 */
function monacoFloats(): HTMLElement {
  const layer = floatLayer(document);
  const there = layer.querySelector<HTMLElement>(`:scope > .${MONACO_FLOATS}`);
  if (there !== null) return there;
  const box = document.createElement("div");
  // `.devhub-editor-page`: drawn by the Editor's rules, as its windows are.
  box.className = `devhub-editor-page ${MONACO_FLOATS}`;
  layer.append(box);
  return box;
}

/**
 * The box for what floats out of one editor (the completion menu and its
 * details): its `overflowWidgetsDomNode`, with `fixedOverflowWidgets`, dressed
 * as the editor is. The caller removes it with the editor.
 */
export function editorFloats(): HTMLElement {
  const box = document.createElement("div");
  box.className = "monaco-editor";
  monacoFloats().append(box);
  return box;
}

/** The box is the window's, and never laid out or changed. */
const never = () => ({ dispose: () => undefined });

/**
 * Monaco's layout service: its context view service asks it where to show each
 * view, whatever editor it is of. The rest of Monaco reads only the window's
 * size from it.
 */
const floatsLayout = {
  get mainContainer() {
    return monacoFloats();
  },
  get activeContainer() {
    return monacoFloats();
  },
  get containers() {
    return [monacoFloats()];
  },
  getContainer: () => monacoFloats(),
  get mainContainerDimension() {
    return windowSize();
  },
  get activeContainerDimension() {
    return windowSize();
  },
  mainContainerOffset: { top: 0, quickPickTop: 0 },
  activeContainerOffset: { top: 0, quickPickTop: 0 },
  onDidLayoutMainContainer: never,
  onDidLayoutActiveContainer: never,
  onDidLayoutContainer: never,
  onDidChangeActiveContainer: never,
  onDidAddContainer: never,
  whenContainerStylesLoaded: () => undefined,
  // The Editor focuses its windows itself.
  focus: () => undefined,
};

// Monaco's services are made once, by the first call that needs one, with what
// that call overrides: DevHub's go in here, before any is made.
StandaloneServices.initialize({
  [String(ILayoutService)]: floatsLayout,
  [String(IContextViewService)]: new SyncDescriptor(ContextViewService),
});
if (StandaloneServices.get(ILayoutService) !== floatsLayout)
  throw new Error(
    "Monaco's services were made before monaco/load.ts set DevHub's layout service: its menus and hovers would not be drawn in the float layer.",
  );

interface Grammar {
  readonly conf: monaco.languages.LanguageConfiguration;
  readonly language: monaco.languages.IMonarchLanguage;
}

/**
 * As Monaco's own `registerLanguage` does
 * (`languages/definitions/_.contribution.js`).
 */
function registerLanguage(
  definition: monaco.languages.ILanguageExtensionPoint,
  grammar: Grammar,
): void {
  monaco.languages.register(definition);
  monaco.languages.registerTokensProviderFactory(definition.id, {
    create: () => grammar.language,
  });
  monaco.languages.onLanguageEncountered(definition.id, () => {
    monaco.languages.setLanguageConfiguration(definition.id, grammar.conf);
  });
}

registerLanguage(
  { id: "terraform", extensions: [".tf"], aliases: ["Terraform", "tf"] },
  hclGrammar,
);
registerLanguage(
  {
    id: "terraform-vars",
    extensions: [".tfvars"],
    aliases: ["Terraform Variables", "tfvars"],
  },
  hclGrammar,
);
registerLanguage(
  { id: "hcl", extensions: [".hcl"], aliases: ["HCL", "hcl"] },
  hclGrammar,
);
registerLanguage(
  {
    id: "json",
    extensions: [".json", ".bowerrc", ".jscsrc", ".har"],
    filenames: ["composer.lock", ".watchmanconfig"],
    aliases: ["JSON", "json"],
    mimetypes: ["application/json"],
  },
  { conf: jsonGrammar.jsonConf, language: jsonGrammar.language },
);
registerLanguage(
  {
    id: "jsonc",
    extensions: [".jsonc", ".code-workspace"],
    filenames: [
      "tsconfig.json",
      "jsconfig.json",
      "deno.json",
      "devcontainer.json",
      ".devcontainer.json",
      ".eslintrc",
      ".eslintrc.json",
      ".babelrc",
      ".swcrc",
      ".jshintrc",
      ".luarc.json",
      ".emmyrc.json",
      "biome.json",
    ],
    aliases: ["JSON with Comments", "jsonc"],
  },
  { conf: jsonGrammar.jsoncConf, language: jsonGrammar.language },
);
registerLanguage(
  {
    id: "toml",
    extensions: [".toml"],
    filenames: ["Cargo.lock", "Pipfile", "uv.lock", "poetry.lock"],
    aliases: ["TOML", "toml"],
  },
  tomlGrammar,
);
registerLanguage(
  {
    id: "gitcommit",
    filenames: [
      "COMMIT_EDITMSG",
      "MERGE_MSG",
      "TAG_EDITMSG",
      "NOTES_EDITMSG",
      "EDIT_DESCRIPTION",
    ],
    aliases: ["Git Commit Message", "gitcommit"],
  },
  gitcommitGrammar,
);
registerLanguage(
  {
    id: "nim",
    extensions: [".nim", ".nims", ".nimble"],
    aliases: ["Nim", "nim"],
  },
  nimGrammar,
);

let workersStarted = 0;

// Bundled by Vite and served from `devhub-app:` like the page, so the page's
// `worker-src 'self'` holds it.
self.MonacoEnvironment = {
  getWorker: () => {
    workersStarted += 1;
    return new EditorWorker();
  },
};

export function editorWorkersStarted(): number {
  return workersStarted;
}

export const foldingInternals = { computeRanges };

export const languageInternals = {
  languageConfiguration: () =>
    StandaloneServices.get(ILanguageConfigurationService),
};

export { monaco };

export interface SuggestItem {
  /** The provider's own object, which a resolve fills in. */
  readonly completion: monaco.languages.CompletionItem;
  readonly isResolved: boolean;
}
export interface FocusedSuggestion {
  readonly item: SuggestItem;
  readonly index: number;
}

interface SuggestControllerInternals {
  readonly model: {
    readonly state: number;
    trigger(options: {
      readonly auto: boolean;
      readonly triggerCharacter?: string;
    }): void;
    _refilterCompletionItems(): void;
    _onCursorChange(event: unknown): void;
    _currentSelection: monaco.Selection | null;
  };
  readonly widget: {
    readonly isInitialized: boolean;
    readonly value: {
      readonly _state: number;
      readonly onDidFocus: monaco.IEvent<unknown>;
      getFocusedItem(): FocusedSuggestion | undefined;
      _setDetailsVisible(visible: boolean): void;
      readonly _details: DetailsOverlayInternals;
      showSuggestions(
        completionModel: unknown,
        selectionIndex: number,
        isFrozen: boolean,
        isAuto: boolean,
        noFocus: boolean,
      ): void;
    };
  };
  getOverwriteInfo(
    item: SuggestItem,
    toggleMode: boolean,
  ): { readonly overwriteBefore: number; readonly overwriteAfter: number };
  _insertSuggestion(event: FocusedSuggestion | undefined, flags: number): void;
  cancelSuggestWidget(): void;
}

/** `InsertFlags.NoBeforeUndoStop | InsertFlags.NoAfterUndoStop` (`suggestController.js`). */
const NO_UNDO_STOPS = 1 | 2;

export interface SuggestInternals {
  /** Shown, or its request on the way. */
  open(): boolean;
  /**
   * As a typed trigger character does (the command would refuse while the menu
   * is shown), the character given to the providers.
   */
  trigger(auto: boolean, triggerCharacter?: string): void;
  focused(): FocusedSuggestion | undefined;
  /** In UTF-16 units before and after the cursor. */
  overwrite(item: SuggestItem): {
    readonly before: number;
    readonly after: number;
  };
  /**
   * In one insert and one undo step, its `additionalTextEdits` with it.
   * `"late"`: its resolve has not answered and may bring some, the page's to
   * follow (`page/completion.ts`). Monaco is kept from adding them itself,
   * outside every engine.
   */
  insert(focused: FocusedSuggestion): "whole" | "late";
  /** Monaco's details pane beside the menu: one setting for every editor. */
  details(visible: boolean): void;
  /** Its request on the way too, which `hideSuggestWidget` would not reach. */
  cancel(): void;
  /**
   * Whether the first item is focused each time the items show (refiltered as
   * typing goes on too), however the menu was opened: Monaco's own
   * `suggest.selectionMode` applies to typed openings alone.
   */
  preselect(on: boolean): void;
  /**
   * Put the focused item's text in place of what it replaces, the menu left as
   * it is, its items (not filtered again by the text put) and its focus: Vim's
   * wildmenu inserting a match. The text it replaced; `undefined` with none
   * focused, or a disabled one, which is never put.
   */
  put(): string | undefined;
  /** A move, or the first focused as the items show. */
  onFocus(listener: () => void): monaco.IDisposable;
}

interface DetailsOverlayInternals {
  readonly widget: {
    readonly domNode: HTMLElement;
    readonly _type: HTMLElement;
    readonly _docs: HTMLElement;
    readonly isEmpty: boolean;
    getLayoutInfo(): { readonly borderWidth: number };
    layout(width: number, height: number): void;
  };
  readonly _resizable: { readonly size: Size };
  _userSize: Size | undefined;
  _placeAtAnchor(
    anchorBox: DOMRect,
    size: Size,
    preferAlignAtTop: boolean,
  ): void;
}

/**
 * In pixels, as Monaco's layout counts: `max` is `--float-width`
 * (`designLanguage.test.ts` holds it equal).
 */
export const DETAILS_WIDTH = { min: 240, max: 440 } as const;

/**
 * The menu's padding, and the gap between it and its details panel:
 * `--space-1`, in pixels as above.
 */
export const MENU_SPACE = 4;

/**
 * What Monaco keeps between the panel and the page's edge (`getLayoutInfo`'s
 * horizontal padding and border).
 */
const DETAILS_MARGIN = 16;

const fittedDetails = new WeakSet<object>();

/**
 * Monaco keeps the details panel 330 wide whatever it holds, and measures its
 * height before its Markdown is laid out. Here it is as
 * `docs/design-language.md` "Completion menu and its details" has it: laid out
 * at the widest it may be first, then as wide as its widest line and as tall as
 * its text at that width. A size the person dragged stays theirs.
 */
function fitDetails(overlay: DetailsOverlayInternals): void {
  if (fittedDetails.has(overlay)) return;
  fittedDetails.add(overlay);
  const place = overlay._placeAtAnchor.bind(overlay);
  const { widget } = overlay;
  // Its text's height plus its frame (the edge round the scrolled body),
  // from the fractional boxes: whole pixels short of either cut the last
  // line.
  const contentHeight = () => {
    const box = (element: Element | null) =>
      element?.getBoundingClientRect().height ?? 0;
    const frame =
      box(widget.domNode) - box(widget.domNode.querySelector(".body"));
    return Math.ceil(box(widget._type) + box(widget._docs) + frame);
  };
  overlay._placeAtAnchor = (menuBox, size, preferAlignAtTop) => {
    // Monaco puts it flush (one edge width over the menu's): the box it is
    // placed at is the menu's, widened by the gap (and that edge) on each side
    // and lengthened by it under, its top kept.
    const edge = widget.getLayoutInfo().borderWidth;
    const anchorBox = new DOMRect(
      menuBox.left - (MENU_SPACE - edge),
      menuBox.top,
      menuBox.width + 2 * MENU_SPACE,
      menuBox.height + MENU_SPACE + edge,
    );
    if (overlay._userSize !== undefined || widget.isEmpty) {
      place(anchorBox, size, preferAlignAtTop);
      return;
    }
    widget.layout(DETAILS_WIDTH.max, size.height);
    // The lines' ink, text node by text node: a range over the whole part also
    // reports each block's own box, as wide as the bound it was laid out at.
    let widest = 0;
    for (const part of [widget._type, widget._docs]) {
      const document = part.ownerDocument;
      const left = part.getBoundingClientRect().left;
      const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        range.selectNodeContents(node);
        for (const rect of range.getClientRects())
          widest = Math.max(widest, rect.right - left);
      }
    }
    const pad = (part: HTMLElement) => {
      const style = getComputedStyle(part);
      return parseFloat(style.paddingRight);
    };
    // No wider than the room beside the menu on its roomier side (Monaco's
    // own margins), so it stays beside the menu rather than going under it.
    const page = widget.domNode.ownerDocument.body.clientWidth;
    const beside = Math.max(
      page - anchorBox.right - DETAILS_MARGIN,
      anchorBox.left - DETAILS_MARGIN,
    );
    const width = Math.min(
      DETAILS_WIDTH.max,
      Math.max(DETAILS_WIDTH.min, beside),
      Math.max(
        DETAILS_WIDTH.min,
        Math.ceil(widest + Math.max(pad(widget._type), pad(widget._docs))),
      ),
    );
    // Its text at the width it gets (the room beside the menu may be
    // narrower than asked), then once more at its text's height there.
    place(
      anchorBox,
      { width, height: Math.max(menuBox.height, size.height) },
      preferAlignAtTop,
    );
    const height = Math.max(menuBox.height, contentHeight());
    if (height !== overlay._resizable.size.height)
      place(
        anchorBox,
        { width: overlay._resizable.size.width, height },
        preferAlignAtTop,
      );
  };
}

interface MenuInternals {
  getLayoutInfo(): {
    readonly statusBarHeight: number;
    readonly borderWidth: number;
    readonly borderHeight: number;
  };
  _resize(width: number, height: number): void;
  readonly element: { readonly size: Size };
  readonly _list: {
    layout(height: number, width: number): void;
    /** By template (`listView.js`): the rows' is `suggestion`. */
    readonly view: { readonly renderers: ReadonlyMap<string, RowRenderer> };
  };
  readonly _listElement: HTMLElement;
}

/**
 * The list's pipeline (`listWidget.js`' `PipelineRenderer`): its template data
 * is one entry per renderer it runs, the suggest widget's
 * (`suggestWidgetRenderer.js`, with the row as its `root`) among them.
 */
interface RowRenderer {
  renderElement(
    element: SuggestItem,
    index: number,
    data: readonly unknown[],
    ...rest: unknown[]
  ): void;
}

function rowOf(data: readonly unknown[]): HTMLElement {
  for (const one of data) {
    const root = (one as { readonly root?: unknown } | undefined)?.root;
    if (root instanceof HTMLElement) return root;
  }
  throw new Error("monaco: the suggest widget's row has no root element");
}

/** Those with `CompletionItem.disabled`: Monaco has no disabled item. */
const disabledSuggestions = new WeakSet<monaco.languages.CompletionItem>();

export function markDisabledSuggestion(
  item: monaco.languages.CompletionItem,
): void {
  disabledSuggestions.add(item);
}

export function isDisabledSuggestion(item: SuggestItem): boolean {
  return disabledSuggestions.has(item.completion);
}

const markedMenus = new WeakSet<object>();

/**
 * Said each time a row is drawn: it is reused for another item as the list
 * scrolls.
 */
function markDisabledRows(menu: MenuInternals): void {
  if (markedMenus.has(menu)) return;
  markedMenus.add(menu);
  const renderer = menu._list.view.renderers.get("suggestion");
  if (renderer === undefined)
    throw new Error("monaco: the suggest widget has no row renderer");
  const render = renderer.renderElement.bind(renderer);
  renderer.renderElement = (element, index, data, ...rest) => {
    render(element, index, data, ...rest);
    const disabled = isDisabledSuggestion(element);
    const row = rowOf(data);
    row.toggleAttribute("data-disabled", disabled);
    if (disabled) row.setAttribute("aria-disabled", "true");
    else row.removeAttribute("aria-disabled");
  };
}

const paddedMenus = new WeakSet<object>();

/**
 * Monaco counts the menu's edge (`borderWidth`) in its height: that edge is the
 * padding above and below the rows, drawn transparent (`suggest.css`), and the
 * list is laid out inside it.
 */
function padMenu(menu: MenuInternals): void {
  if (paddedMenus.has(menu)) return;
  paddedMenus.add(menu);
  const info = menu.getLayoutInfo.bind(menu);
  menu.getLayoutInfo = () => ({
    ...info(),
    borderWidth: MENU_SPACE,
    borderHeight: 2 * MENU_SPACE,
  });
  const resize = menu._resize.bind(menu);
  menu._resize = (width, height) => {
    resize(width, height);
    const size = menu.element.size;
    const { statusBarHeight, borderHeight } = menu.getLayoutInfo();
    const list = size.height - statusBarHeight - borderHeight;
    menu._list.layout(list, size.width);
    menu._listElement.style.height = `${String(list)}px`;
  };
}

/** `SuggestInternals.preselect`, by the suggest widget. */
const preselecting = new WeakMap<object, { on: boolean }>();

export function suggestInternals(
  editor: monaco.editor.ICodeEditor,
): SuggestInternals {
  const controller = SuggestController.get(
    editor,
  ) as SuggestControllerInternals | null;
  if (!controller) throw new Error("monaco: no suggest controller");
  const widget = controller.widget;
  const focused = () =>
    widget.isInitialized ? widget.value.getFocusedItem() : undefined;
  return {
    open: () =>
      controller.model.state !== 0 ||
      (widget.isInitialized && widget.value._state !== 0),
    trigger: (auto, triggerCharacter) => {
      controller.model.trigger({
        auto,
        ...(triggerCharacter === undefined ? {} : { triggerCharacter }),
      });
    },
    focused,
    overwrite: (item) => {
      const info = controller.getOverwriteInfo(item, false);
      return { before: info.overwriteBefore, after: info.overwriteAfter };
    },
    insert: (suggestion) => {
      const { item } = suggestion;
      const late =
        !item.isResolved && item.completion.additionalTextEdits === undefined;
      // An array, even empty, is applied at once: Monaco then waits for no resolve.
      if (late) item.completion.additionalTextEdits = [];
      controller._insertSuggestion(suggestion, NO_UNDO_STOPS);
      return late ? "late" : "whole";
    },
    details: (visible) => {
      padMenu(widget.value as unknown as MenuInternals);
      markDisabledRows(widget.value as unknown as MenuInternals);
      fitDetails(widget.value._details);
      widget.value._setDetailsVisible(visible);
    },
    cancel: () => {
      controller.cancelSuggestWidget();
    },
    put: () => {
      const suggestion = focused();
      const model = editor.getModel();
      const at = editor.getPosition();
      if (!suggestion || !model || !at) return undefined;
      if (isDisabledSuggestion(suggestion.item)) return undefined;
      const info = controller.getOverwriteInfo(suggestion.item, false);
      const range = new monaco.Range(
        at.lineNumber,
        at.column - info.overwriteBefore,
        at.lineNumber,
        at.column + info.overwriteAfter,
      );
      const replaced = model.getValueInRange(range);
      const text = suggestion.item.completion.insertText;
      // The model hears no change: it would filter its items again by the
      // text put, or close on a cursor moved by an edit.
      const suggestModel = controller.model;
      const refilter = suggestModel._refilterCompletionItems;
      const onCursor = suggestModel._onCursorChange;
      suggestModel._refilterCompletionItems = () => undefined;
      suggestModel._onCursorChange = () => undefined;
      try {
        editor.executeEdits("devhub.put", [{ range, text }]);
        editor.setPosition({
          lineNumber: at.lineNumber,
          column: range.startColumn + text.length,
        });
      } finally {
        suggestModel._refilterCompletionItems = refilter;
        suggestModel._onCursorChange = onCursor;
        suggestModel._currentSelection = editor.getSelection();
      }
      return replaced;
    },
    onFocus: (listener) =>
      widget.value.onDidFocus(() => {
        listener();
      }),
    preselect: (on) => {
      const shown = widget.value;
      let flag = preselecting.get(shown);
      if (flag === undefined) {
        flag = { on };
        preselecting.set(shown, flag);
        const show = shown.showSuggestions.bind(shown);
        const state = flag;
        shown.showSuggestions = (model, index, frozen, auto, noFocus) => {
          show(model, index, frozen, auto, noFocus || !state.on);
        };
      }
      flag.on = on;
    },
  };
}

interface InlineModelInternals {
  readonly inlineCompletionState: {
    get():
      | {
          readonly primaryGhostText: { isEmpty(): boolean };
          readonly inlineSuggestion:
            | { getSourceCompletion(): monaco.languages.InlineCompletion }
            | undefined;
        }
      | undefined;
  };
  accept(editor: monaco.editor.ICodeEditor): Promise<void>;
  acceptNextWord(): Promise<void>;
  acceptNextLine(): Promise<void>;
  next(): Promise<void>;
  previous(): Promise<void>;
  stop(reason: "explicitCancel"): void;
  trigger(
    tx: undefined,
    options: { readonly explicit?: boolean },
  ): Promise<void>;
}

/**
 * Each method acts at once (an accept edits before its first `await`), so it
 * runs inside the key's engine call. What it settles later is the provider's
 * answer, or an accepted item's command, which DevHub does not give Monaco.
 */
export interface InlineInternals {
  /** As the provider gave it, at the primary cursor. */
  shown(): monaco.languages.InlineCompletion | undefined;
  accept(part: InlinePart): void;
  /** Asks when none is shown. */
  cycle(by: 1 | -1): void;
  /** Its request on the way too. */
  stop(): void;
  /** From typing: after the provider's debounce, superseding the last. */
  trigger(): void;
}

export function inlineInternals(
  editor: monaco.editor.ICodeEditor,
): InlineInternals {
  const controller = InlineCompletionsController.get(editor) as {
    readonly model: { get(): InlineModelInternals | undefined };
  } | null;
  if (!controller) throw new Error("monaco: no inline completions controller");
  const model = () => controller.model.get();
  const settle = (promise: Promise<void> | undefined) => {
    promise?.catch((error: unknown) => {
      // A request superseded or stopped ends as Monaco's cancellation, which is
      // the rule working. Anything else is Monaco's own failure, said as the
      // page says every unhandled one.
      if (isMonacoCancellation(error)) return;
      throwUnhandled(error);
    });
  };
  return {
    shown: () => {
      const state = model()?.inlineCompletionState.get();
      if (!state || state.primaryGhostText.isEmpty()) return undefined;
      return state.inlineSuggestion?.getSourceCompletion();
    },
    accept: (part) => {
      const now = model();
      settle(
        part === "all"
          ? now?.accept(editor)
          : part === "word"
            ? now?.acceptNextWord()
            : now?.acceptNextLine(),
      );
    },
    cycle: (by) => {
      const now = model();
      settle(by > 0 ? now?.next() : now?.previous());
    },
    stop: () => {
      model()?.stop("explicitCancel");
    },
    trigger: () => {
      settle(model()?.trigger(undefined, {}));
    },
  };
}

export function isMonacoCancellation(reason: unknown): boolean {
  return isCancellationError(reason);
}

/**
 * Monaco leaves some of its cancellations unhandled (`docs/language-servers.md`
 * "Ghost text: Monaco's inline completions"). Call it before the root failure
 * handler is there, which hears every other rejection.
 */
export function ignoreMonacoCancellations(target: Window): void {
  target.addEventListener("unhandledrejection", (event) => {
    if (!isMonacoCancellation(event.reason)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  });
}
