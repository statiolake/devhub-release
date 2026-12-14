/**
 * The Editor's settings (`docs/editor.md` "Settings"): one declaration each,
 * in the one schema language (`model/schema.ts`), with the scopes it admits.
 * Everything else is derived from this table: the Editor's option entries
 * (`editor/core/options/`), the `[editor]` keys `settings.toml` takes
 * (`model/config.ts`, `configReference.ts`), the signatures of `:set`,
 * `:setglobal`, `:setwindow` and `:setbuffer` (`settingCommands`), and the
 * Settings window's controls.
 *
 * **Scopes and the one resolver.** A value is the narrowest scope the
 * setting admits that holds one: the buffer's, the window's, the buffer's
 * language's, the global one; in the two scopes a file holds (the
 * language's, the global), this run's value over the file's
 * (`[language.<id>.editor]` and `[editor]` in `settings.toml`); else the
 * declared default. Every setting admits `global` but those whose value is
 * a fact of the buffer (`buffer` alone: its language, its line ending, its
 * BOM), whose buffer value starts as the file's; one that admits `buffer`
 * admits `language` too (Vim's ftplugins set these).
 *
 * Pure: main, the Settings window and the Editor all read it.
 */

import type { SettingDeclaration } from "./settingLayers.js";

const GLOBAL = ["global"] as const;
const BUFFER = ["global", "language", "buffer"] as const;
const WINDOW = ["global", "window"] as const;
/** A fact of the buffer: its value starts as the file's. */
const FACT = ["buffer"] as const;

const bool = (description: string) =>
  ({ type: "boolean", description }) as const;
const whole = (description: string, minimum: number, maximum?: number) =>
  ({
    type: "number",
    integer: true,
    minimum,
    ...(maximum === undefined ? {} : { maximum }),
    description,
  }) as const;
const text = (description: string) =>
  ({ type: "string", description }) as const;

export const EDITOR_SETTINGS = [
  {
    key: "editor.tab_width",
    schema: whole("How many columns a tab takes.", 1),
    default: 4,
    scopes: BUFFER,
    description: "How many columns a tab takes (Vim's 'tabstop').",
  },
  {
    key: "editor.indent_width",
    schema: whole("How many columns an indent level is.", 1),
    default: 4,
    scopes: BUFFER,
    description:
      "How many columns `>>` and auto-indent use (Vim's 'shiftwidth').",
  },
  {
    key: "editor.insert_spaces",
    schema: bool("Indent with spaces."),
    default: true,
    scopes: BUFFER,
    description: "Indent and `<Tab>` insert spaces (Vim's 'expandtab').",
  },
  {
    key: "editor.text_width",
    schema: whole("The column `gq` and typing wrap at; 0: none.", 0),
    default: 0,
    scopes: BUFFER,
    description:
      "The column typing wraps at (0: none) and `gq` formats to (0: 79) (Vim's 'textwidth').",
  },
  // ── Vim's 'formatoptions', one setting per behaviour (`docs/editor.md`
  // "Formatting and joining"); the defaults are Neovim's "tcqj". ──
  {
    key: "editor.auto_wrap_text",
    schema: bool("Typing past the text width breaks the line."),
    default: true,
    scopes: BUFFER,
    description:
      "Typing past `editor.text_width` breaks the line (Vim's 'formatoptions' t).",
  },
  {
    key: "editor.auto_wrap_comments",
    schema: bool("Typing past the text width in a comment breaks it."),
    default: true,
    scopes: BUFFER,
    description:
      "Typing past `editor.text_width` in a line comment breaks it and starts the next line with the comment leader (Vim's 'formatoptions' c).",
  },
  {
    key: "editor.comment_leader_on_enter",
    schema: bool("Enter in a comment continues it."),
    default: false,
    scopes: BUFFER,
    description:
      "`<CR>` in insert mode in a line comment starts the new line with its leader (Vim's 'formatoptions' r).",
  },
  {
    key: "editor.comment_leader_on_open",
    schema: bool("`o` and `O` on a comment continue it."),
    default: false,
    scopes: BUFFER,
    description:
      "`o` and `O` on a line comment start the new line with its leader (Vim's 'formatoptions' o).",
  },
  {
    key: "editor.format_comments",
    schema: bool("`gq` formats comments."),
    default: true,
    scopes: BUFFER,
    description:
      "`gq` and `gw` know line comments: a paragraph keeps its leader, and a change of leader or a leader alone ends it (Vim's 'formatoptions' q).",
  },
  {
    key: "editor.format_numbered_lists",
    schema: bool("`gq` and wrapping indent a numbered list's item."),
    default: false,
    scopes: BUFFER,
    description:
      "A line starting with a number (`1.` `2)` `3:`) starts a paragraph, and its wrapped lines line up with the text after the number (Vim's 'formatoptions' n).",
  },
  {
    key: "editor.format_second_line_indent",
    schema: bool("`gq` indents a paragraph as its second line."),
    default: false,
    scopes: BUFFER,
    description:
      "`gq` and `gw` give a paragraph's lines the indent of its second line, not its first (Vim's 'formatoptions' 2).",
  },
  {
    key: "editor.trailing_blank_continues_paragraph",
    schema: bool("A line ending in a blank continues its paragraph."),
    default: false,
    scopes: BUFFER,
    description:
      "A paragraph goes on while its lines end in a blank; `gq` and wrapping keep that blank (Vim's 'formatoptions' w).",
  },
  {
    key: "editor.auto_wrap_long_lines",
    schema: bool("Typing wraps a line that was already too long."),
    default: true,
    scopes: BUFFER,
    description:
      "Typing wraps the line an insert started on even when it was longer than `editor.text_width` already (off: Vim's 'formatoptions' l).",
  },
  {
    key: "editor.break_at_multibyte",
    schema: bool("Lines may break between CJK characters."),
    default: false,
    scopes: BUFFER,
    description:
      "Wrapping and `gq` may break a line before or after a character above U+00FF, as CJK text needs, keeping the line-break prohibitions (no break before `、` `。` `」`, after `「` `（`) (Vim's 'formatoptions' m).",
  },
  {
    key: "editor.hang_punctuation",
    schema: bool("One closing punctuation may hang past the text width."),
    default: true,
    scopes: BUFFER,
    description:
      "With `editor.break_at_multibyte`, a punctuation a line may not start with (`。` `、`) may stay past `editor.text_width` rather than break the line earlier (off: Vim's 'formatoptions' ]).",
  },
  {
    key: "editor.break_after_one_letter_word",
    schema: bool("Lines may break after a one-letter word."),
    default: true,
    scopes: BUFFER,
    description:
      "Wrapping and `gq` may end a line with a one-letter word (off: Vim's 'formatoptions' 1, which breaks before it).",
  },
  {
    key: "editor.break_after_single_spaced_period",
    schema: bool("Lines may break at one space after a period."),
    default: true,
    scopes: BUFFER,
    description:
      "Wrapping and `gq` may break at a single space after `.` (off: Vim's 'formatoptions' p, for prose with two spaces between sentences).",
  },
  {
    key: "editor.join_removes_comment_leader",
    schema: bool("Joining a comment line drops its leader."),
    default: true,
    scopes: BUFFER,
    description:
      "`J`, `gJ` and `:join` drop the leader of a line comment joined to a line ending in one (Vim's 'formatoptions' j).",
  },
  {
    key: "editor.join_space_at_multibyte",
    schema: {
      type: "enum",
      values: ["always", "unless_both", "unless_either"],
    },
    default: "always",
    scopes: BUFFER,
    description:
      "The space `J` and `gq` put between joined lines where a character above U+00FF meets: `always`; `unless_both` multibyte, or one is CJK punctuation (Vim's 'formatoptions' B); `unless_either` is (Vim's 'formatoptions' M).",
  },
  {
    key: "editor.number_formats",
    schema: text("Comma list of bin, hex, octal, alpha."),
    default: "bin,hex",
    scopes: BUFFER,
    description:
      "What `CTRL-A` and `CTRL-X` take for a number: a comma list of `bin`, `hex`, `octal`, `alpha` (Vim's 'nrformats').",
  },
  {
    key: "editor.quote_escape",
    schema: text("The characters that escape a quote."),
    default: "\\",
    scopes: BUFFER,
    description:
      "The characters that escape a quote inside `i\"` (Vim's 'quoteescape').",
  },
  {
    key: "editor.end_of_line",
    schema: bool("The last line is ended."),
    default: true,
    scopes: FACT,
    description:
      "Whether the file's last line is ended: the file's own, as read (Vim's 'endofline').",
  },
  {
    key: "editor.fix_end_of_line",
    schema: bool("Write the last line ended."),
    default: true,
    scopes: BUFFER,
    description:
      "Write the last line ended whatever `editor.end_of_line` says (Vim's 'fixendofline').",
  },
  {
    key: "editor.language",
    schema: text("A language id."),
    default: "plaintext",
    scopes: FACT,
    description:
      "The buffer's language, as detected from the file (Vim's 'filetype').",
  },
  {
    key: "editor.line_ending",
    schema: { type: "enum", values: ["unix", "dos"] },
    default: "unix",
    scopes: FACT,
    description:
      "The file's line ending, as read; shown, and kept when it is written (Vim's 'fileformat').",
  },
  {
    key: "editor.bom",
    schema: bool("The file starts with a BOM."),
    default: false,
    scopes: FACT,
    description:
      "Whether the file starts with a byte order mark, as read; kept when it is written (Vim's 'bomb').",
  },
  {
    key: "editor.wrap",
    schema: bool("Wrap long lines."),
    default: true,
    scopes: WINDOW,
    description: "Long lines wrap (Vim's 'wrap').",
  },
  {
    key: "editor.line_numbers",
    schema: bool("Show line numbers."),
    default: true,
    scopes: WINDOW,
    description: "Line numbers in the gutter (Vim's 'number').",
  },
  {
    key: "editor.relative_line_numbers",
    schema: bool("Show relative line numbers."),
    default: false,
    scopes: WINDOW,
    description:
      "Line numbers relative to the cursor's (Vim's 'relativenumber').",
  },
  {
    key: "editor.show_whitespace",
    schema: bool("Show tabs and trailing blanks."),
    default: false,
    scopes: WINDOW,
    description: "Tabs, trailing blanks and NBSP are drawn (Vim's 'list').",
  },
  {
    key: "editor.cursor_line",
    schema: bool("Highlight the cursor's line."),
    default: false,
    scopes: WINDOW,
    description: "The cursor's line is highlighted (Vim's 'cursorline').",
  },
  {
    key: "editor.scroll_off",
    schema: whole("Lines kept above and below the cursor.", 0),
    default: 0,
    scopes: WINDOW,
    description:
      "How many lines are kept above and below the cursor (Vim's 'scrolloff').",
  },
  {
    key: "editor.mark_invisibles",
    schema: bool("Mark characters that cannot be seen."),
    default: true,
    scopes: GLOBAL,
    description:
      "Unusual spaces, zero-width characters and controls are marked even without `editor.show_whitespace`.",
  },
  {
    key: "editor.scroll_animation",
    schema: bool("Animate scrolling."),
    default: true,
    scopes: GLOBAL,
    description:
      "Scrolls animate (VS Code's smooth scrolling); the OS's reduce-motion setting turns it off.",
  },
  {
    key: "editor.show_tab_line",
    schema: whole("0: never, 1: with two tabs or more, 2: always.", 0, 2),
    default: 1,
    scopes: GLOBAL,
    description:
      "When the tab line shows: 0 never, 1 with two tab pages or more, 2 always (Vim's 'showtabline').",
  },
  {
    key: "editor.ignore_case",
    schema: bool("Searches ignore case."),
    default: false,
    scopes: GLOBAL,
    description: "Search patterns ignore case (Vim's 'ignorecase').",
  },
  {
    key: "editor.smart_case",
    schema: bool("A pattern with a capital matches case."),
    default: false,
    scopes: GLOBAL,
    description:
      "With `editor.ignore_case`, a pattern with a capital letter matches case (Vim's 'smartcase').",
  },
  {
    key: "editor.wrap_scan",
    schema: bool("Searches wrap around the end."),
    default: true,
    scopes: GLOBAL,
    description:
      "Searches wrap around the end of the buffer (Vim's 'wrapscan').",
  },
  {
    key: "editor.highlight_search",
    schema: bool("Highlight every match of the last search."),
    default: false,
    scopes: GLOBAL,
    description:
      "Every match of the last search is highlighted (Vim's 'hlsearch').",
  },
  {
    key: "editor.incremental_search",
    schema: bool("Show the match while typing."),
    default: true,
    scopes: GLOBAL,
    description:
      "The match is shown while a search is typed (Vim's 'incsearch').",
  },
  {
    key: "editor.incremental_command",
    schema: { type: "enum", values: ["", "nosplit", "split"] },
    default: "nosplit",
    scopes: GLOBAL,
    description:
      "`:s` shows its effect while it is typed: `nosplit` in the buffer, `\"\"` not at all (Neovim's 'inccommand').",
  },
  {
    key: "editor.which_wrap",
    schema: text("Comma list of the keys that cross lines."),
    default: "b,s",
    scopes: GLOBAL,
    description:
      "Which keys move to the previous or next line at its edge (Vim's 'whichwrap').",
  },
  {
    key: "editor.start_of_line",
    schema: bool("Line moves go to the first non-blank."),
    default: false,
    scopes: GLOBAL,
    description:
      "`gg`, `G`, `dd` and their kind move to the first non-blank (Vim's 'startofline').",
  },
  {
    key: "editor.tilde_operator",
    schema: bool("`~` is an operator."),
    default: false,
    scopes: GLOBAL,
    description: "`~` takes a motion (Vim's 'tildeop').",
  },
  {
    key: "editor.join_spaces",
    schema: bool("Join puts two spaces after a period."),
    default: false,
    scopes: GLOBAL,
    description:
      "`J` puts two spaces after `.`, `?` and `!` (Vim's 'joinspaces').",
  },
  {
    key: "editor.completion.auto",
    schema: bool("Open completion while typing."),
    default: false,
    scopes: BUFFER,
    description:
      "Typing in insert mode opens the completion menu (Neovim's 'autocomplete').",
  },
  {
    key: "editor.completion.preselect",
    schema: bool("The menu opens with its first item selected."),
    // Not Neovim's (its 'completeopt' has no `noselect`): nobody wants
    // `:w<CR>` to run the `:wall` the menu shows first (`docs/editor.md` "Settings").
    default: false,
    scopes: BUFFER,
    description:
      "The completion menu opens with its first item selected; off (the default), nothing is selected until `<C-n>` `<C-p>` `<Tab>` select one, so `<CR>` never accepts an item nobody chose (Vim's 'completeopt' without and with `noselect`).",
  },
  {
    key: "editor.completion.documentation",
    schema: bool("The selected item's documentation beside the menu."),
    default: true,
    scopes: BUFFER,
    description:
      "The selected completion item's documentation shows beside the menu (Vim's 'completeopt' `popup`).",
  },
  {
    key: "editor.diagnostics.underline",
    schema: bool("Underline a diagnostic's range."),
    default: true,
    scopes: BUFFER,
    description:
      "A diagnostic's range is underlined in its severity's colour (Neovim's `vim.diagnostic.config` `underline`).",
  },
  {
    key: "editor.diagnostics.signs",
    schema: bool("A line's worst severity in the sign column."),
    default: true,
    scopes: BUFFER,
    description:
      "A line's worst severity as its icon in a column at the window's left, beside the line numbers (Neovim's `vim.diagnostic.config` `signs`).",
  },
  {
    key: "editor.diagnostics.virtual_text",
    schema: { type: "enum", values: ["off", "current_line", "all"] },
    default: "off",
    scopes: BUFFER,
    description:
      "A line's diagnostics after its end: `off`, on the cursor's line alone (`current_line`), or on every line (`all`) (Neovim's `vim.diagnostic.config` `virtual_text`).",
  },
  {
    key: "editor.lsp_trace",
    schema: bool("Record the language servers' conversations from the start."),
    default: false,
    scopes: GLOBAL,
    description:
      "The hosts record every language server's messages from the start, as while `:lsp trace` is open, so a failure while a server starts is in the trace.",
  },
] as const satisfies readonly SettingDeclaration[];

export type EditorSettingKey = (typeof EDITOR_SETTINGS)[number]["key"];

const BY_KEY: ReadonlyMap<string, SettingDeclaration> = new Map(
  EDITOR_SETTINGS.map((s) => [s.key, s]),
);

/** The declaration of an Editor setting, by key. */
export function editorSetting(key: string): SettingDeclaration | undefined {
  return BY_KEY.get(key);
}

/**
 * Where a setting is under `[editor]` in the file: `["tab_width"]`, and a
 * key of a namespace in its table (`editor.completion.auto` is
 * `[editor.completion] auto`).
 */
export function filePath(key: string): readonly string[] {
  return key.slice("editor.".length).split(".");
}

/** The name a setting has under `[editor]` in the file, as a dotted key: `tab_width`, `completion.auto`. */
export function fileName(key: string): string {
  return filePath(key).join(".");
}

/** The settings `[editor]` in `settings.toml` takes: those admitting the global scope. */
export const FILE_SETTINGS: readonly SettingDeclaration[] =
  EDITOR_SETTINGS.filter((s) =>
    (s.scopes as readonly string[]).includes("global"),
  );

/** The settings `[language.<id>.editor]` takes: those admitting the language scope. */
export const LANGUAGE_FILE_SETTINGS: readonly SettingDeclaration[] =
  EDITOR_SETTINGS.filter((s) =>
    (s.scopes as readonly string[]).includes("language"),
  );
