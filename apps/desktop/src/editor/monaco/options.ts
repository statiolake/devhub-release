/**
 * The options of the Editor's Monaco editors: `docs/editor.md` "Keys: what
 * reaches Monaco" (what is off, and why) and "The view: Monaco".
 */

import type { SettingValue } from "../../model/settingLayers";
import { LARGE_MODEL_LENGTH, LARGE_MODEL_LINES } from "./largeModel";
import { rootProperty, screenDensity } from "../../shell/cssZoom";
import { PANE_INSET } from "../../model/windowLayout";
import type { MonospaceFont } from "../../model/fontFamily";
import type { EditorSettingKey } from "../../model/editorSettings";
import { monaco } from "./load";
import { THEME_NAME } from "./theme";
import { measureFont } from "../../shell/grid/painter";

/** `docs/editor.md` "IME and Japanese input". */
export function inputEditable(editable: boolean): monaco.editor.IEditorOptions {
  return { readOnly: !editable, domReadOnly: !editable };
}

/**
 * Past either, a text wraps by Monaco's character count: for the DOM's measure
 * Monaco measures every line of the model when the editor takes it, some 100 µs
 * a line.
 */
export const DOM_WRAP_MAX_LINES = 2_000;
export const DOM_WRAP_MAX_LENGTH = 256 * 1024;

/**
 * How a text is shown: in Monaco's large-file mode, or wrapped by character
 * count or by the DOM's measure.
 */
export type SizeClass = "large" | "simple" | "advanced";

export function sizeClass(lines: number, length: number): SizeClass {
  if (length > LARGE_MODEL_LENGTH || lines > LARGE_MODEL_LINES) return "large";
  return lines <= DOM_WRAP_MAX_LINES && length <= DOM_WRAP_MAX_LENGTH
    ? "advanced"
    : "simple";
}

export function isLargeModel(model: monaco.editor.ITextModel): boolean {
  return (
    model as unknown as { isTooLargeForTokenization(): boolean }
  ).isTooLargeForTokenization();
}

export function wrappingFor(
  model: monaco.editor.ITextModel | null,
): "advanced" | "simple" {
  return model === null ||
    sizeClass(model.getLineCount(), model.getValueLength()) === "advanced"
    ? "advanced"
    : "simple";
}

/** As DevHub's own scrollbars (`tokens.css`). */
const SCROLLBAR_SIZE = PANE_INSET;

/**
 * `undefined` in a document without the stylesheet (a unit test's), where
 * Monaco's own stands.
 */
function completionRow(): number | undefined {
  const px = parseFloat(rootProperty("--row-height"));
  return Number.isFinite(px) ? px : undefined;
}

/**
 * The same wherever Monaco is. Its row is the terminal panes' for the same font
 * and `terminal_line_height`, so DevHub's monospace text has one line height
 * (which Monaco rounds to a whole pixel).
 */
export function fontOptions(font: MonospaceFont): monaco.editor.IEditorOptions {
  const row = measureFont(font, screenDensity());
  const completion = completionRow();
  return {
    fontFamily: font.family,
    fontSize: font.size,
    lineHeight: row.height,
    ...(completion === undefined ? {} : { suggestLineHeight: completion }),
  };
}

export function editorOptions(
  model: monaco.editor.ITextModel | null,
): monaco.editor.IStandaloneEditorConstructionOptions {
  return {
    // `docs/editor.md` "IME and Japanese input".
    editContext: false,
    ...inputEditable(false),
    contextmenu: false,
    // `docs/language-servers.md` "Completion: Monaco's widget", as far as
    // `renderValidationDecorations`.
    quickSuggestions: false,
    suggestOnTriggerCharacters: false,
    wordBasedSuggestions: "off",
    acceptSuggestionOnEnter: "off",
    acceptSuggestionOnCommitCharacter: false,
    tabCompletion: "off",
    snippetSuggestions: "none",
    suggest: { showStatusBar: false, preview: false, showInlineDetails: true },
    inlineSuggest: { enabled: false, showToolbar: "never" },
    renderValidationDecorations: "on",
    "semanticHighlighting.enabled": true,
    parameterHints: { enabled: false },
    hover: { enabled: "off" },
    links: false,
    codeLens: false,
    lightbulb: { enabled: monaco.editor.ShowLightbulbIconMode.Off },
    dragAndDrop: false,
    tabFocusMode: false,
    find: { seedSearchStringFromSelection: "never" },
    folding: true,
    foldingStrategy: "indentation",
    showFoldingControls: "never",
    foldingHighlight: false,
    unfoldOnClickAfterEndOfLine: false,
    autoClosingBrackets: "never",
    autoClosingQuotes: "never",
    autoSurround: "never",
    glyphMargin: false,
    overviewRulerLanes: 0,
    overviewRulerBorder: false,
    hideCursorInOverviewRuler: true,
    minimap: { enabled: false },
    scrollbar: scrollbarOf("hidden"),
    renderLineHighlight: "none",
    // Sticky scroll is not loaded, but its option, on by default, still has
    // every reveal keep its five lines above the cursor (`ViewLines`'
    // padding for them): `editor.scroll_off` 5 at the top, and a `CTRL-D` that
    // scrolled 12 rows of 17 once the cursor was revealed.
    stickyScroll: { enabled: false },
    wrappingStrategy: wrappingFor(model),
    wordWrap: "on",
    wrappingIndent: "same",
    renderControlCharacters: true,
    unicodeHighlight: {
      invisibleCharacters: false,
      ambiguousCharacters: false,
      nonBasicASCII: false,
    },
    multiCursorModifier: "alt",
    // The middle button: `scrollOnMiddleClick` tells Monaco's core to leave the
    // press alone, which would make a column selection of a middle drag
    // otherwise. Neither its feature (`middleScroll`) nor
    // `selectionClipboard`'s is loaded.
    selectionClipboard: false,
    scrollOnMiddleClick: true,
  };
}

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

/** For a text never typed in (a picker's preview, a page's code). */
export function readingOptions(
  font: MonospaceFont,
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

/** `still`: the OS asks for reduced motion. */
export function windowOptions(
  get: (key: EditorSettingKey) => SettingValue,
  still: boolean,
): monaco.editor.IEditorOptions {
  const wrap = get("editor.wrap") === true;
  return {
    wordWrap: wrap ? "on" : "off",
    scrollbar: scrollbarOf(wrap ? "hidden" : "auto"),
    // Monaco's `relative` shows the cursor line's own number, as Vim's
    // `nu rnu`: with `rnu` alone Vim shows 0 there.
    lineNumbers:
      get("editor.relative_line_numbers") === true
        ? "relative"
        : get("editor.line_numbers") === true
          ? "on"
          : "off",
    // Else as VS Code: the whitespace of a selection.
    renderWhitespace:
      get("editor.show_whitespace") === true ? "all" : "selection",
    renderLineHighlight: get("editor.cursor_line") === true ? "line" : "none",
    cursorSurroundingLines: get("editor.scroll_off") as number,
    cursorSurroundingLinesStyle: "all",
    smoothScrolling: get("editor.scroll_animation") === true && !still,
  };
}
