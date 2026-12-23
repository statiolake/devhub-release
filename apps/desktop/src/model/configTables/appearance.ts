import { isValidFontFamily } from "../fontFamily.js";
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
} from "../terminalZoom.js";
import {
  DEFAULT_THEME_SELECTION,
  parseThemeSelection,
} from "../themes/selection.js";
import { setting, type ConfigTable, type TableValues } from "./declare.js";

/** `[appearance]`. */
export const APPEARANCE = {
  name: "appearance",
  docs: "docs/themes.md",
  keys: {
    /**
     * Which appearance DevHub runs in. Not a palette: it is the answer
     * DevHub gives the OS, which decides what Electron reports the system
     * appearance to be, for every native surface and every page in the
     * process, and so which half of `theme` DevHub wears
     * (`main/shell/appearanceMode.ts`).
     */
    mode: setting(
      { type: "enum", values: ["auto", "light", "dark"] },
      {
        default: "auto",
        refused: "invalid_appearance",
        means: "ライトかダーク。auto は OS に従う。",
        example: "dark",
        row: {
          label: "モード",
          name: "外観モード",
          values: { auto: "自動", light: "ライト", dark: "ダーク" },
        },
      },
    ),
    /**
     * The colour theme DevHub wears: one name, or `light:<name>,dark:<name>`
     * as Ghostty spells it. A built-in theme or a `[themes.<name>]` of the
     * file's own (`model/themes/theme.ts`). DevHub's window, its terminals
     * and the Editor are all derived from it. Kept as written;
     * `themeSelectionOf` reads it.
     */
    theme: setting(
      { type: "string" },
      {
        default: DEFAULT_THEME_SELECTION,
        kept: (written) => written.trim(),
        rule: (selection) =>
          "problem" in parseThemeSelection(selection)
            ? { code: "invalid_theme" }
            : undefined,
        means:
          "ウインドウ、ターミナル、エディタの配色テーマ: 組み込みのテーマか [themes.<name>] の表。",
        typeNote: ': "<name>" か "light:<name>,dark:<name>"',
        example: "light:Catppuccin Latte,dark:Catppuccin Mocha",
        row: {
          label: "テーマ",
          name: "カラーテーマ",
          help: "light:<name>,dark:<name> で外観ごとに指定できる。",
          refused: (typed) => {
            const parsed = parseThemeSelection(typed);
            return `テーマ名または light:<name>,dark:<name> を指定してください: ${"problem" in parsed ? parsed.problem : ""}。`;
          },
        },
      },
    ),
    /**
     * The chrome of DevHub's window.
     *
     * `shown` gives DevHub a title bar it draws itself: a full-width band at
     * the top of the window in the Sidebar's own colour, carrying the
     * traffic lights at its leading end and the window's name in its middle.
     * `hidden` is no bar at all: the lights over the Sidebar's top corner,
     * and the Sidebar doubling as the window's handle.
     *
     * The window is built the same way for both. `titleBarStyle:
     * "hiddenInset"` is a transparent native bar with the lights inset and
     * no title text of its own, which is the only shape a bar the *page*
     * paints can live in: a real macOS bar is painted by the window server
     * in the system's colour, and no amount of CSS underneath it will make
     * it the Sidebar's. So the whole of the difference between the two is in
     * the page (`data-title-bar`).
     *
     * Read once, when the window is made, because the geometry of everything
     * else follows from it.
     */
    title_bar: setting(
      { type: "enum", values: ["shown", "hidden"] },
      {
        default: "shown",
        refused: "invalid_appearance",
        means: "ウインドウにタイトルバーを描くか。",
        example: "hidden",
        row: {
          label: "タイトルバー",
          help: "次回の起動時に反映。",
          values: { shown: "表示", hidden: "非表示" },
        },
      },
    ),
    /** A CSS `font-family` value (`model/fontFamily.ts`). */
    terminal_font_family: setting(
      { type: "string" },
      {
        default: "ui-monospace",
        rule: (family) =>
          isValidFontFamily(family)
            ? undefined
            : { code: "invalid_font_family" },
        means:
          "ターミナルとエディタのフォント、DevHub の等幅テキストのフォント。",
        typeNote: "（CSS のフォントファミリーの並び）",
        example: "JetBrains Mono, ui-monospace",
        machine: true,
        row: {
          label: "フォント",
          name: "エージェントペーンのフォントファミリー",
          mono: true,
        },
      },
    ),
    terminal_font_size: setting(
      {
        type: "number",
        minimum: MIN_TERMINAL_FONT_SIZE,
        maximum: MAX_TERMINAL_FONT_SIZE,
      },
      {
        default: 13,
        refused: "invalid_appearance",
        means: "ターミナルとエディタのフォントサイズ（px）。",
        example: 14,
        row: {
          label: "サイズ",
          name: "エージェントペーンのフォントサイズ",
          unit: "pt",
        },
      },
    ),
    /**
     * The row height, as a multiple of the font's own line box.
     *
     * `1` is the font's own line box and it is the default, because the
     * multiplier does not do what it reads like it does. A cell is sized from
     * the font's *bounding box* — `fontBoundingBoxAscent + fontBoundingBoxDescent`
     * — and anything above 1 is half-leading around that box, half above and
     * half below (`shell/grid/cellFont.ts`, `cellMetrics`). A terminal font's bounding box is not symmetric
     * around its ink: measured in Electron at 12px, dpr 2, SauceCodePro Nerd Font
     * Mono reports an ascent of 12 css px against a cap height of 7.9, so 4 px of
     * the box is already empty above the capitals, while the 3 px of descent
     * below the baseline is fully spent by `g`, `y` and `_`.
     *
     * So the leading is not shared evenly by the *text*, and the panes centre
     * the capitals in the row. At 1 the cell is the line box the font itself
     * asks for, and the whitespace is the font's rather than ours to misplace. Raising it is still a viewer's choice; it just is not a
     * choice DevHub makes for them.
     *
     * The Editor takes the same row (`editor/monaco/options.ts`, `fontOptions`): one line height for
     * DevHub's monospace text.
     */
    terminal_line_height: setting(
      { type: "number", minimum: 1, maximum: 2 },
      {
        default: 1,
        refused: "invalid_appearance",
        means:
          "DevHub の等幅テキスト（ターミナル、エディタ、会話のコード・ファイルのプレビュー・差分・コマンド出力）の行の高さ。フォント自身の行の高さの倍数。",
        example: 1.2,
        row: {
          label: "行の高さ",
          name: "エージェントペーンの行の高さ",
          help: "フォント本来の行の高さに対する倍率。",
          unit: "×",
        },
      },
    ),
    /**
     * Draw the grid's glyphs bolder, as Ghostty's `font-thicken` does on
     * macOS.
     *
     * Ghostty asks CoreText for font smoothing (stem darkening), which
     * widens every stroke by a fraction of a device pixel. Chromium's canvas
     * does not expose that, so the painter strokes each run of text in its
     * own colour over the fill (`THICKEN_DEVICE_PX`); the DOM text that is
     * set in the grid's face beside it takes a `-webkit-text-stroke` of the
     * same width. It never changes a cell's metrics: only the ink inside the
     * cell.
     */
    terminal_font_thicken: setting(
      { type: "boolean" },
      {
        default: false,
        means: "ターミナルの文字を少し太く描く。",
        example: true,
        row: { label: "文字を太くする" },
      },
    ),
    /**
     * How far one notch of the wheel, or one flick of the trackpad, scrolls
     * an Agent pane.
     *
     * A multiplier on what the mouse reports, in lines. One report per wheel
     * event is what a terminal gives on its own, so at 1 a trackpad flick
     * moves a single line whether tmux is reading the mouse or DevHub is
     * showing its own scrollback — far heavier than every other terminal on
     * the machine. Zero or less would be a pane that does not scroll at all,
     * which is a setting nobody wants and a bug report DevHub would have to
     * answer for.
     */
    terminal_scroll_sensitivity: setting(
      { type: "number", minimum: 0.1, maximum: 20 },
      {
        default: 3,
        refused: "invalid_appearance",
        means: "ホイール 1 段でターミナルがスクロールする量。",
        example: 1.5,
        row: {
          label: "スクロール速度",
          name: "エージェントペーンのスクロール速度",
          unit: "×",
        },
      },
    ),
    /** The space round a terminal's text; its default is the card's inset (`--inset`). */
    terminal_margin: setting(
      { type: "number", minimum: 0, maximum: 64 },
      {
        default: 8,
        refused: "invalid_appearance",
        means: "ターミナルの文字のまわりの余白。",
        typeNote: "（px）",
        example: 12,
        row: { label: "余白", name: "エージェントペーンの余白", unit: "px" },
      },
    ),
    editor_fast_scroll_speed: {
      removed: `Neovim エディタのホイールの速さでしたが、DevHub に Neovim エディタはもうありません。ファイルはエディタタブで開きます（\`docs/editor.md\`）。`,
    },
    sidebar_density: {
      removed:
        "サイドバーの行の高さはほかのリストと同じ一つだけで、密度は選べません。",
    },
    color_scheme: {
      removed:
        "DevHub の色は `appearance.theme` が指定するテーマです。DevHub 自体のライトとダークは `appearance.mode` で選びます。",
    },
    theme_dark: {
      moved:
        'DevHub のテーマは VS Code のものではなく DevHub 自身のものになりました。`appearance.theme = "light:<name>,dark:<name>"` で、それぞれの外観に組み込みテーマか `[themes.<name>]` テーブルを指定します。',
    },
    theme_light: {
      moved:
        'DevHub のテーマは VS Code のものではなく DevHub 自身のものになりました。`appearance.theme = "light:<name>,dark:<name>"` で、それぞれの外観に組み込みテーマか `[themes.<name>]` テーブルを指定します。',
    },
    terminal_theme: {
      moved:
        "ターミナルは `appearance.theme` が指定するテーマの色を使います。独自の色は `[themes.<name>]` テーブルに書き、そこで指定します。",
    },
  },
} as const satisfies ConfigTable;

export type AppearanceConfig = TableValues<typeof APPEARANCE>;

/** Whether DevHub's window has a title bar: `[appearance] title_bar`. */
export type TitleBarMode = AppearanceConfig["title_bar"];
