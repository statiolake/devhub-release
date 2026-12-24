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

import type { EditorSettingKey } from "../../model/editorSettings";
import type { OptionValue } from "../core/context";
import { monaco } from "./load";
import { THEME_NAME } from "./theme";
import { measureFont } from "../../shell/grid/painter";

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

/** The scrollbars' breadth, as DevHub's own (`tokens.css`: the inset, 8px, its thumb inset). */
export const SCROLLBAR_SIZE = 8;

/**
 * A completion row's height: the one row's, `--row-height`
 * (`docs/design-language.md` "Completion menu"), read from the tokens. A
 * document without the stylesheet (a unit test's) has none, and Monaco's
 * own (the line's) stands.
 */
function completionRow(): number | undefined {
  if (typeof document === "undefined") return undefined;
  const px = parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue("--row-height"),
  );
  return Number.isFinite(px) ? px : undefined;
}

/** The Editor's font on a Monaco editor, wherever it is (a window, the
 *  command line, a float, an extension page's view): one fact, from the
 *  theme. Its row is the terminal panes' row for the same font and
 *  `terminal_line_height` (`shell/grid/painter.ts`, `measureFont`), so
 *  DevHub's monospace text has one line height (Monaco rounds it to a whole
 *  pixel). */
export function fontOptions(font: {
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly lineHeight: number;
}): monaco.editor.IEditorOptions {
  const row = measureFont(
    {
      family: font.fontFamily,
      size: font.fontSize,
      lineHeight: font.lineHeight,
    },
    globalThis.devicePixelRatio || 1,
  );
  const completion = completionRow();
  return {
    fontFamily: font.fontFamily,
    fontSize: font.fontSize,
    lineHeight: row.height,
    ...(completion === undefined ? {} : { suggestLineHeight: completion }),
  };
}

/** A window's options, on `model` (its size decides the wrapping, `wrappingFor`). */
export function editorOptions(
  model: monaco.editor.ITextModel | null,
): monaco.editor.IStandaloneEditorConstructionOptions {
  return {
    // A textarea, not the native EditContext: `domReadOnly` makes the
    // textarea `readonly`, and is not applied to an EditContext.
    editContext: false,
    ...inputEditable(false),
    // Features with keys, widgets or menus.
    contextmenu: false,
    // Suggest and inline completions: loaded, and driven only by
    // commands. Nothing opens, accepts or previews by itself: no quick or
    // trigger-character suggestions, no accept on <CR>, <Tab> or a commit
    // character (the engine types through `type` with the keyboard's
    // source, which would fire one), no snippets, no status bar, no preview,
    // ghost text only when asked (`enabled: false` still answers an explicit
    // trigger) and with no toolbar.
    quickSuggestions: false,
    suggestOnTriggerCharacters: false,
    wordBasedSuggestions: "off",
    acceptSuggestionOnEnter: "off",
    acceptSuggestionOnCommitCharacter: false,
    tabCompletion: "off",
    snippetSuggestions: "none",
    suggest: { showStatusBar: false, preview: false, showInlineDetails: true },
    inlineSuggest: { enabled: false, showToolbar: "never" },
    // Markers' squiggles in every mode: Monaco's default draws them only
    // while the editor is editable, and outside insert mode it is readOnly.
    renderValidationDecorations: "on",
    // Semantic tokens from a provider, coloured by the theme's token rules.
    "semanticHighlighting.enabled": true,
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
    // An overlay scrollbar, as a native GUI editor's (Vim's model, a GUI's look and mouse): drawn while the text is taller
    // than the window, faded out until the pointer is over the window or it
    // scrolls; its slider dragged, a press in its track pages. No marks in
    // it: no coloured bars at the side (`overviewRulerLanes: 0`). The
    // horizontal one is `windowOptions`' ('nowrap' alone).
    scrollbar: scrollbarOf("hidden"),
    renderLineHighlight: "none",
    // Sticky scroll is not loaded, but its option, on by default, still has
    // every reveal keep its five lines above the cursor (`ViewLines`'
    // padding for them): `editor.scroll_off` 5 at the top, and a `CTRL-D` that
    // scrolled 12 rows of 17 once the cursor was revealed.
    stickyScroll: { enabled: false },
    // Geometry: wrap points measured in the DOM, so a proportional font wraps
    // where it is drawn (`View`, curswant as a pixel x). Vim's 'wrap' is on
    // and 'breakindent' on: a wrapped row continues at its line's own indent,
    // so a row's x starts where its text does.
    wrappingStrategy: wrappingFor(model),
    wordWrap: "on",
    wrappingIndent: "same",
    // Control characters as their pictures (C0); the rest of the invisible
    // ones are `monaco/invisibles.ts`'. Monaco's own unicode highlighter is
    // off whatever gets loaded: its ambiguous-character check flags
    // ordinary Japanese (the full-width punctuation, the long vowel mark).
    renderControlCharacters: true,
    unicodeHighlight: {
      invisibleCharacters: false,
      ambiguousCharacters: false,
      nonBasicASCII: false,
    },
    // Alt+click adds a cursor, reported to the engine.
    multiCursorModifier: "alt",
    // The middle button does nothing in the text: no X primary-selection
    // paste (`selectionClipboard`, a feature module this page does not
    // load) and no column selection, which Monaco's core makes of a middle
    // drag otherwise. `scrollOnMiddleClick` is what tells the core to leave
    // the press alone; its own feature (`middleScroll`) is not loaded.
    selectionClipboard: false,
    scrollOnMiddleClick: true,
  };
}

/** The Editor's scrollbars; `horizontal` is there only when lines do not wrap. */
const scrollbarOf = (
  horizontal: "hidden" | "auto",
): monaco.editor.IEditorScrollbarOptions => ({
  vertical: "auto",
  horizontal,
  verticalScrollbarSize: SCROLLBAR_SIZE,
  horizontalScrollbarSize: SCROLLBAR_SIZE,
  useShadows: false,
  scrollByPage: true,
});

/** A text shown in the Editor's look and never typed in (a picker's preview, a page's code): no wrapping, no cursor's line. */
export function readingOptions(
  font: Parameters<typeof fontOptions>[0],
): monaco.editor.IStandaloneEditorConstructionOptions {
  return {
    ...editorOptions(null),
    ...fontOptions(font),
    theme: THEME_NAME,
    wordWrap: "off",
    scrollbar: scrollbarOf("auto"),
    scrollBeyondLastLine: false,
  };
}

/**
 * A window's settings (`core/options/window.ts`), read with `get`, as
 * Monaco's options. `editor.relative_line_numbers` is Monaco's `relative`, which shows
 * the cursor line's own number (Vim's `nu rnu`; with `rnu` alone Vim shows
 * 0 there). `editor.scroll_off` is `cursorSurroundingLines`, kept for every reveal
 * of the cursor ("all"), as Vim's is. `editor.scroll_animation` (off
 * under the OS's reduce-motion, `still`) is `smoothScrolling`: Monaco's smooth
 * wheel (a physical wheel's notches; a trackpad scrolls as it is moved)
 * and its `ScrollType.Smooth`, which every engine scroll asks for
 * (`view.ts`); off, those are immediate.
 */
export function windowOptions(
  get: (key: EditorSettingKey) => OptionValue,
  still: boolean,
): monaco.editor.IEditorOptions {
  const wrap = get("editor.wrap") === true;
  return {
    wordWrap: wrap ? "on" : "off",
    // A horizontal scrollbar only when lines do not wrap ('nowrap').
    scrollbar: scrollbarOf(wrap ? "hidden" : "auto"),
    lineNumbers:
      get("editor.relative_line_numbers") === true
        ? "relative"
        : get("editor.line_numbers") === true
          ? "on"
          : "off",
    // Without `editor.show_whitespace`, VS Code's look: the whitespace of a selection.
    renderWhitespace:
      get("editor.show_whitespace") === true ? "all" : "selection",
    renderLineHighlight: get("editor.cursor_line") === true ? "line" : "none",
    cursorSurroundingLines: Number(get("editor.scroll_off")),
    cursorSurroundingLinesStyle: "all",
    smoothScrolling: get("editor.scroll_animation") === true && !still,
  };
}
