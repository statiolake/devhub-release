/**
 * The options every Editor window's Monaco editor is created with
 * (`docs/editor.md` "Keys: what reaches Monaco", "The view: Monaco").
 *
 * Monaco is the view and the text model, and nothing else: it owns no keys,
 * no widgets and no menus. The keys never reach it (the page's capture
 * listener takes them first) and the features that would bring their own are
 * not loaded (`load.ts`); the options below turn off what is left in the core,
 * and keep the ones a loaded feature would read off as well, so importing a
 * feature later never brings its keys or widgets back with it.
 */

import { monaco } from "./load";

/** Outside insert and replace mode the input cannot be edited: the IME switch. */
export function inputEditable(editable: boolean): monaco.editor.IEditorOptions {
  return { readOnly: !editable, domReadOnly: !editable };
}

/**
 * The text a window wraps by the DOM's measure (`wrappingStrategy:
 * "advanced"`), at most: Monaco measures every line of the model when the
 * editor takes it (some 100 µs a line), so past this the lines wrap by
 * Monaco's character count (`"simple"`, VS Code's default; exact for a
 * monospace font but for the odd wide glyph). A model Monaco treats as large
 * (`isTooLargeForTokenization`) is not wrapped at all.
 */
export const DOM_WRAP_MAX_LINES = 2_000;
export const DOM_WRAP_MAX_LENGTH = 256 * 1024;

/**
 * Monaco's large-file mode, as `TextModel` decides it when it makes a
 * model (`LARGE_FILE_SIZE_THRESHOLD`, `LARGE_FILE_LINE_COUNT_THRESHOLD`):
 * past 20M characters or 300K lines, no tokens, no wrapping, no folding.
 */
export const LARGE_MODEL_LENGTH = 20 * 1024 * 1024;
export const LARGE_MODEL_LINES = 300_000;

/** How a text of `lines` lines and `length` characters is shown: Monaco's large-file mode, or wrapped by the DOM or by count. */
export function sizeClass(
  lines: number,
  length: number,
): "large" | "simple" | "advanced" {
  if (length > LARGE_MODEL_LENGTH || lines > LARGE_MODEL_LINES) return "large";
  return lines <= DOM_WRAP_MAX_LINES && length <= DOM_WRAP_MAX_LENGTH
    ? "advanced"
    : "simple";
}

/** How `model`'s lines are wrapped (`DOM_WRAP_MAX_LINES`). */
export function wrappingFor(
  model: monaco.editor.ITextModel | null,
): "advanced" | "simple" {
  return model === null ||
    (model.getLineCount() <= DOM_WRAP_MAX_LINES &&
      model.getValueLength() <= DOM_WRAP_MAX_LENGTH)
    ? "advanced"
    : "simple";
}

/** A window's options, on `model` (its size decides the wrapping, `wrappingFor`). */
export function editorOptions(
  model: monaco.editor.ITextModel | null,
): monaco.editor.IStandaloneEditorConstructionOptions {
  return {
    // A textarea, not the native EditContext: `domReadOnly` makes the
    // textarea `readonly`, and is not applied to an EditContext (the spike).
    editContext: false,
    ...inputEditable(false),
    // Features with keys, widgets or menus.
    contextmenu: false,
    quickSuggestions: false,
    suggestOnTriggerCharacters: false,
    wordBasedSuggestions: "off",
    parameterHints: { enabled: false },
    hover: { enabled: "off" },
    links: false,
    codeLens: false,
    lightbulb: { enabled: monaco.editor.ShowLightbulbIconMode.Off },
    dragAndDrop: false,
    tabFocusMode: false,
    find: { seedSearchStringFromSelection: "never" },
    // Folding is Monaco's indentation folding, driven by the engine
    // (`zo zc …`): no gutter chevrons, no highlight, no click targets.
    folding: true,
    foldingStrategy: "indentation",
    showFoldingControls: "never",
    foldingHighlight: false,
    unfoldOnClickAfterEndOfLine: false,
    // Vim: no auto-pairs by default (open question 4).
    autoClosingBrackets: "never",
    autoClosingQuotes: "never",
    autoSurround: "never",
    // No coloured bars at the side.
    glyphMargin: false,
    overviewRulerLanes: 0,
    overviewRulerBorder: false,
    hideCursorInOverviewRuler: true,
    minimap: { enabled: false },
    // No scrollbars, as Vim's windows have none: the status line says where
    // the cursor is. A visible one is a 14px band down the window's right
    // edge whose slider stops short of the status line (`scrollBeyondLastLine`
    // makes the content taller than the window). The wheel still scrolls.
    scrollbar: {
      vertical: "hidden",
      horizontal: "hidden",
      verticalScrollbarSize: 0,
      horizontalScrollbarSize: 0,
      useShadows: false,
    },
    renderLineHighlight: "none",
    // Geometry: wrap points measured in the DOM, so a proportional font wraps
    // where it is drawn (`View`, curswant as a pixel x). Vim's 'wrap' is on
    // and 'breakindent' off: a wrapped row starts at the window's left edge,
    // so a row's x starts where its text does.
    wrappingStrategy: wrappingFor(model),
    wordWrap: "on",
    wrappingIndent: "none",
    // Alt+click adds a cursor, reported to the engine.
    multiCursorModifier: "alt",
  };
}

/** A window's options (`core/options/window.ts`) as its editor's. */
export interface WindowOptionValues {
  readonly wrap: boolean;
  readonly number: boolean;
  readonly relativenumber: boolean;
  readonly list: boolean;
  readonly cursorline: boolean;
  readonly scrolloff: number;
}

/**
 * `wrap` `number` `relativenumber` `list` `cursorline` `scrolloff` as
 * Monaco's options. `relativenumber` is Monaco's `relative`, which shows
 * the cursor line's own number (Vim's `nu rnu`; with `rnu` alone Vim shows
 * 0 there). `scrolloff` is `cursorSurroundingLines`, kept for every reveal
 * of the cursor ("all"), as Vim's is.
 */
export function windowOptions(
  o: WindowOptionValues,
): monaco.editor.IEditorOptions {
  return {
    wordWrap: o.wrap ? "on" : "off",
    lineNumbers: o.relativenumber ? "relative" : o.number ? "on" : "off",
    // Without 'list', VS Code's look: the whitespace of a selection.
    renderWhitespace: o.list ? "all" : "selection",
    renderLineHighlight: o.cursorline ? "line" : "none",
    cursorSurroundingLines: o.scrolloff,
    cursorSurroundingLinesStyle: "all",
  };
}
