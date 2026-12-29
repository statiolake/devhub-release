/**
 * The Editor's settings (`docs/editor.md` "Settings"): one declaration each,
 * in the one schema language (`model/schema.ts`), with the scopes it admits.
 * Everything else is derived from this table: the Editor's option entries
 * (`editor/core/options/`), the `[editor]` keys `settings.toml` takes
 * (`configTables/editor.ts`), the signatures of `:set`,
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
 * encoding, its BOM), whose buffer value starts as the file's; one that admits `buffer`
 * admits `language` too (Vim's ftplugins set these).
 *
 * Pure: main, the Settings window and the Editor all read it.
 */

import { BUFFER_SCOPES } from "./settingLayers.js";
import { isOneOf } from "./oneOf.js";
import type { ValueOf } from "./schema.js";
import type { SettingDeclaration } from "./settingLayers.js";
import {
  DEFAULT_FALLBACK_ENCODING,
  encodingLabel,
  FALLBACK_ENCODINGS,
  TEXT_ENCODING_IDS,
} from "./textEncoding.js";

export const NOT_ALL_APPLIED = "エディタの設定の一部を適用できませんでした";

const GLOBAL = ["global"] as const;
const WINDOW = ["global", "window"] as const;
/** A fact of the buffer: its value starts as the file's. */
const FACT = ["buffer"] as const;

const BOOL = { type: "boolean" } as const;
const TEXT = { type: "string" } as const;
const whole = (minimum: number, maximum?: number) =>
  ({
    type: "number",
    integer: true,
    minimum,
    ...(maximum === undefined ? {} : { maximum }),
  }) as const;

/** The width `gq` formats to where `editor.text_width` is 0. */
export const FORMAT_WIDTH = 79;

/** The letters of `editor.which_wrap`, one per key (`options/whichwrap.ts`). */
const WRAP_KEYS = ["b", "s", "h", "l", "<", ">", "~", "[", "]"] as const;
export type WrapKey = (typeof WRAP_KEYS)[number];

/** What `editor.number_formats` takes. */
const NUMBER_FORMATS = ["bin", "hex", "alpha"] as const;

/** Some of `of` in one string, with commas between, as Vim writes a list of flags. */
const words = (of: readonly string[]) => ({ type: "words", of }) as const;

export const EDITOR_SETTINGS = [
  {
    key: "editor.tab_width",
    schema: whole(1),
    default: 4,
    scopes: BUFFER_SCOPES,
    description: "タブが占める桁数（Vim の 'tabstop'）。",
  },
  {
    key: "editor.indent_width",
    schema: whole(1),
    default: 4,
    scopes: BUFFER_SCOPES,
    description: "`>>` と自動インデントが使う桁数（Vim の 'shiftwidth'）。",
  },
  {
    key: "editor.insert_spaces",
    schema: BOOL,
    default: true,
    scopes: BUFFER_SCOPES,
    description:
      "インデントと `<Tab>` がスペースを入れる（Vim の 'expandtab'）。",
  },
  {
    key: "editor.text_width",
    schema: whole(0),
    default: 0,
    scopes: BUFFER_SCOPES,
    description: `入力で折り返す桁（0: 折り返さない）と \`gq\` で整える桁（0: ${String(FORMAT_WIDTH)}）（Vim の 'textwidth'）。`,
  },
  // ── Vim's 'formatoptions', one setting per behaviour (`docs/editor.md`
  // "Formatting and joining"); the defaults are Neovim's "tcqj". ──
  {
    key: "editor.auto_wrap_text",
    schema: BOOL,
    default: true,
    scopes: BUFFER_SCOPES,
    description:
      "`editor.text_width` を超えて入力すると行を折る（Vim の 'formatoptions' t）。",
  },
  {
    key: "editor.auto_wrap_comments",
    schema: BOOL,
    default: true,
    scopes: BUFFER_SCOPES,
    description:
      "行コメントで `editor.text_width` を超えて入力すると折り、次の行をコメントの先頭記号で始める（Vim の 'formatoptions' c）。",
  },
  {
    key: "editor.comment_leader_on_enter",
    schema: BOOL,
    default: false,
    scopes: BUFFER_SCOPES,
    description:
      "挿入モードで行コメント内の `<CR>` は、新しい行をその先頭記号で始める（Vim の 'formatoptions' r）。",
  },
  {
    key: "editor.comment_leader_on_open",
    schema: BOOL,
    default: false,
    scopes: BUFFER_SCOPES,
    description:
      "行コメント上の `o` と `O` は、新しい行をその先頭記号で始める（Vim の 'formatoptions' o）。",
  },
  {
    key: "editor.format_comments",
    schema: BOOL,
    default: true,
    scopes: BUFFER_SCOPES,
    description:
      "`gq` と `gw` は行コメントを理解する: 段落は先頭記号を保ち、先頭記号が変わるか先頭記号だけの行で段落が終わる（Vim の 'formatoptions' q）。",
  },
  {
    key: "editor.format_numbered_lists",
    schema: BOOL,
    default: false,
    scopes: BUFFER_SCOPES,
    description:
      "番号（`1.` `2)` `3:`）で始まる行は段落を始め、折り返した行は番号のあとの文字にそろう（Vim の 'formatoptions' n）。",
  },
  {
    key: "editor.format_second_line_indent",
    schema: BOOL,
    default: false,
    scopes: BUFFER_SCOPES,
    description:
      "`gq` と `gw` は段落の行に、1 行目ではなく 2 行目の字下げを与える（Vim の 'formatoptions' 2）。",
  },
  {
    key: "editor.trailing_blank_continues_paragraph",
    schema: BOOL,
    default: false,
    scopes: BUFFER_SCOPES,
    description:
      "行が空白で終わる間は段落が続き、`gq` と折り返しはその空白を保つ（Vim の 'formatoptions' w）。",
  },
  {
    key: "editor.auto_wrap_long_lines",
    schema: BOOL,
    default: true,
    scopes: BUFFER_SCOPES,
    description:
      "挿入を始めた行が既に `editor.text_width` より長くても、入力で折り返す（オフ: Vim の 'formatoptions' l）。",
  },
  {
    key: "editor.break_at_multibyte",
    schema: BOOL,
    default: false,
    scopes: BUFFER_SCOPES,
    description:
      "折り返しと `gq` は、CJK の文章に要るとおり U+00FF より上の文字の前後で行を折ってよい。禁則は守る（`、` `。` `」` の前、`「` `（` のあとでは折らない）（Vim の 'formatoptions' m）。",
  },
  {
    key: "editor.hang_punctuation",
    schema: BOOL,
    default: true,
    scopes: BUFFER_SCOPES,
    description:
      "`editor.break_at_multibyte` のとき、行頭に置けない句読点（`。` `、`）は、手前で行を折る代わりに `editor.text_width` からはみ出してよい（オフ: Vim の 'formatoptions' ]）。",
  },
  {
    key: "editor.break_after_one_letter_word",
    schema: BOOL,
    default: true,
    scopes: BUFFER_SCOPES,
    description:
      "折り返しと `gq` は 1 文字の語で行を終えてよい（オフ: Vim の 'formatoptions' 1。その語の前で折る）。",
  },
  {
    key: "editor.break_after_single_spaced_period",
    schema: BOOL,
    default: true,
    scopes: BUFFER_SCOPES,
    description:
      "折り返しと `gq` は `.` のあとの 1 つのスペースで折ってよい（オフ: Vim の 'formatoptions' p。文の間にスペースを 2 つ置く文章のため）。",
  },
  {
    key: "editor.join_removes_comment_leader",
    schema: BOOL,
    default: true,
    scopes: BUFFER_SCOPES,
    description:
      "`J`、`gJ`、`:join` は、行コメントで終わる行に連結した行コメントの先頭記号を消す（Vim の 'formatoptions' j）。",
  },
  {
    key: "editor.join_space_at_multibyte",
    schema: {
      type: "enum",
      values: ["always", "unless_both", "unless_either"],
    },
    default: "always",
    scopes: BUFFER_SCOPES,
    description:
      "`J` と `gq` が連結した行の間、U+00FF より上の文字が接するところに入れるスペース: `always` はいつも。`unless_both` は両方がマルチバイトか、片方が CJK の句読点なら入れない（Vim の 'formatoptions' B）。`unless_either` は片方がマルチバイトなら入れない（Vim の 'formatoptions' M）。",
  },
  {
    key: "editor.number_formats",
    // Vim's `octal` and `unsigned` do nothing here, so they are refused rather than ignored.
    schema: words(NUMBER_FORMATS),
    default: "bin,hex",
    scopes: BUFFER_SCOPES,
    description: `\`CTRL-A\` と \`CTRL-X\` が数として扱うもの: ${NUMBER_FORMATS.map((one) => `\`${one}\``).join("、")} のカンマ区切り（Vim の 'nrformats'）。`,
  },
  {
    key: "editor.quote_escape",
    schema: TEXT,
    default: "\\",
    scopes: BUFFER_SCOPES,
    description:
      "`i\"` の中で引用符をエスケープする文字（Vim の 'quoteescape'）。",
  },
  {
    key: "editor.end_of_line",
    schema: BOOL,
    default: true,
    scopes: FACT,
    description:
      "ファイルの最終行が改行で終わっているか: 読んだときのファイルのもの（Vim の 'endofline'）。",
  },
  {
    key: "editor.fix_end_of_line",
    schema: BOOL,
    default: true,
    scopes: BUFFER_SCOPES,
    description:
      "`editor.end_of_line` によらず最終行を改行で終えて書く（Vim の 'fixendofline'）。",
  },
  {
    key: "editor.language",
    schema: TEXT,
    default: "plaintext",
    scopes: FACT,
    description: "ファイルから判定したバッファの言語（Vim の 'filetype'）。",
  },
  {
    key: "editor.line_ending",
    schema: { type: "enum", values: ["unix", "dos"] },
    default: "unix",
    scopes: FACT,
    description:
      "読んだときのファイルの改行コード。表示され、書くときも保つ（Vim の 'fileformat'）。",
  },
  {
    key: "editor.bom",
    schema: BOOL,
    default: false,
    scopes: FACT,
    description:
      "読んだときのファイルがバイトオーダーマークで始まるか。書くときも保つ（Vim の 'bomb'）。",
  },
  {
    key: "editor.encoding",
    schema: { type: "enum", values: TEXT_ENCODING_IDS },
    default: "utf-8",
    scopes: FACT,
    description:
      "読んだときのファイルのエンコーディング。表示され、書くときもこれで書く。変えると次の書き込みからそのエンコーディングになる（Vim の 'fileencoding'）。別のエンコーディングで読み直すのは `:reopen`。",
  },
  {
    key: "editor.fallback_encoding",
    schema: { type: "enum", values: FALLBACK_ENCODINGS },
    default: DEFAULT_FALLBACK_ENCODING,
    scopes: GLOBAL,
    description: `BOM がなく UTF-8 でもないファイルが ${FALLBACK_ENCODINGS.map(encodingLabel).join(" としても ")} としても読めるとき、どちらで開くか。開いたことはページの通知で言う。`,
  },
  {
    key: "editor.wrap",
    schema: BOOL,
    default: true,
    scopes: WINDOW,
    description: "長い行を折り返して表示する（Vim の 'wrap'）。",
  },
  {
    key: "editor.line_numbers",
    schema: BOOL,
    default: true,
    scopes: WINDOW,
    description: "ガターに行番号を出す（Vim の 'number'）。",
  },
  {
    key: "editor.relative_line_numbers",
    schema: BOOL,
    default: false,
    scopes: WINDOW,
    description: "カーソルの行からの相対行番号（Vim の 'relativenumber'）。",
  },
  {
    key: "editor.show_whitespace",
    schema: BOOL,
    default: false,
    scopes: WINDOW,
    description: "タブ、行末の空白、NBSP を描く（Vim の 'list'）。",
  },
  {
    key: "editor.cursor_line",
    schema: BOOL,
    default: false,
    scopes: WINDOW,
    description: "カーソルの行を強調する（Vim の 'cursorline'）。",
  },
  {
    key: "editor.scroll_off",
    schema: whole(0),
    default: 0,
    scopes: WINDOW,
    description: "カーソルの上下に何行残すか（Vim の 'scrolloff'）。",
  },
  {
    key: "editor.mark_invisibles",
    schema: BOOL,
    default: true,
    scopes: GLOBAL,
    description:
      "珍しいスペース、幅ゼロの文字、制御文字に、`editor.show_whitespace` がなくても印を付ける。",
  },
  {
    key: "editor.scroll_animation",
    schema: BOOL,
    default: true,
    scopes: GLOBAL,
    description:
      "スクロールを滑らかに動かす（VS Code のスムーズスクロール）。OS の「視差効果を減らす」設定でオフになる。",
  },
  {
    key: "editor.ignore_case",
    schema: BOOL,
    default: false,
    scopes: GLOBAL,
    description:
      "検索パターンで大文字と小文字を区別しない（Vim の 'ignorecase'）。",
  },
  {
    key: "editor.smart_case",
    schema: BOOL,
    default: false,
    scopes: GLOBAL,
    description:
      "`editor.ignore_case` のとき、大文字を含むパターンは大文字と小文字を区別する（Vim の 'smartcase'）。",
  },
  {
    key: "editor.wrap_scan",
    schema: BOOL,
    default: true,
    scopes: GLOBAL,
    description: "検索がバッファの末尾で先頭に戻る（Vim の 'wrapscan'）。",
  },
  {
    key: "editor.highlight_search",
    schema: BOOL,
    default: false,
    scopes: GLOBAL,
    description:
      "最後の検索に一致したものをすべて強調する（Vim の 'hlsearch'）。",
  },
  {
    key: "editor.incremental_search",
    schema: BOOL,
    default: true,
    scopes: GLOBAL,
    description: "検索を入力している間に一致を表示する（Vim の 'incsearch'）。",
  },
  {
    key: "editor.incremental_command",
    schema: { type: "enum", values: ["", "nosplit", "split"] },
    default: "nosplit",
    scopes: GLOBAL,
    description:
      "`:s` を入力している間に結果を見せる: `nosplit` はバッファ内に（`split` も同じで、別のウインドウは開かない）、`\"\"` は見せない（Neovim の 'inccommand'）。",
  },
  {
    key: "editor.which_wrap",
    schema: words(WRAP_KEYS),
    default: "b,s",
    scopes: GLOBAL,
    description: "行の端で前後の行へ移るキー（Vim の 'whichwrap'）。",
  },
  {
    key: "editor.start_of_line",
    schema: BOOL,
    default: false,
    scopes: GLOBAL,
    description:
      "`gg`、`G`、`50%`、`dd`、`>>`、`:25`、`:m`、画面のスクロールなどが、移った行の最初の空白でない文字へ行く。オフのときは列を保つ（Vim の 'startofline'）。",
  },
  {
    key: "editor.tilde_operator",
    schema: BOOL,
    default: false,
    scopes: GLOBAL,
    description: "`~` がモーションを取る（Vim の 'tildeop'）。",
  },
  {
    key: "editor.join_spaces",
    schema: BOOL,
    default: false,
    scopes: GLOBAL,
    description:
      "`J` は `.`、`?`、`!` のあとにスペースを 2 つ置く（Vim の 'joinspaces'）。",
  },
  {
    key: "editor.completion.auto",
    schema: BOOL,
    default: false,
    scopes: BUFFER_SCOPES,
    description:
      "挿入モードで入力すると補完メニューを開く（Neovim の 'autocomplete'）。",
  },
  {
    key: "editor.completion.preselect",
    schema: BOOL,
    // Not Neovim's (its 'completeopt' has no `noselect`): nobody wants
    // `:w<CR>` to run the `:wall` the menu shows first (`docs/editor.md` "Settings").
    default: false,
    scopes: BUFFER_SCOPES,
    description:
      "補完メニューを最初の項目を選んだ状態で開く。オフなら `<C-n>` `<C-p>` `<Tab>` で選ぶまで何も選ばれず、誰も選んでいない項目を `<CR>` が確定することはない（Vim の 'completeopt' で `noselect` なしとあり）。",
  },
  {
    key: "editor.completion.documentation",
    schema: BOOL,
    default: true,
    scopes: BUFFER_SCOPES,
    description:
      "選んだ補完項目の説明をメニューの横に出す（Vim の 'completeopt' `popup`）。",
  },
  {
    key: "editor.diagnostics.underline",
    schema: BOOL,
    default: true,
    scopes: BUFFER_SCOPES,
    description:
      "診断の範囲に、その重大度の色で下線を引く（Neovim の `vim.diagnostic.config` `underline`）。",
  },
  {
    key: "editor.diagnostics.signs",
    schema: BOOL,
    default: true,
    scopes: BUFFER_SCOPES,
    description:
      "行のいちばん重い重大度を、ウインドウの左、行番号の横の列にアイコンで出す（Neovim の `vim.diagnostic.config` `signs`）。",
  },
  {
    key: "editor.diagnostics.virtual_text",
    schema: { type: "enum", values: ["off", "current_line", "all"] },
    default: "off",
    scopes: BUFFER_SCOPES,
    description:
      "行の診断を行末のあとに出す: `off`、カーソルの行だけ（`current_line`）、すべての行（`all`）（Neovim の `vim.diagnostic.config` `virtual_text`）。",
  },
  {
    key: "editor.lsp_trace",
    schema: BOOL,
    default: false,
    scopes: GLOBAL,
    description:
      "`:lsp trace` を開いているときと同じく、ホストがすべての言語サーバーのメッセージを最初から記録する。サーバーの起動中の失敗もトレースに残る。",
  },
] as const satisfies readonly SettingDeclaration[];

export type EditorSettingKey = (typeof EDITOR_SETTINGS)[number]["key"];

/** What the setting is, as it is declared. */
export type EditorSettingValue<K extends EditorSettingKey> = ValueOf<
  Extract<(typeof EDITOR_SETTINGS)[number], { readonly key: K }>["schema"]
>;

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
  EDITOR_SETTINGS.filter((s) => isOneOf(s.scopes, "global"));

/** The settings `[language.<id>.editor]` takes: those admitting the language scope. */
export const LANGUAGE_FILE_SETTINGS: readonly SettingDeclaration[] =
  EDITOR_SETTINGS.filter((s) => isOneOf(s.scopes, "language"));
