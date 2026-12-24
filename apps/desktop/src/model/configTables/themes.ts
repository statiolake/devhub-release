import { ANSI_COLOURS } from "../themes/color.js";
import {
  formatThemeSelection,
  parseThemeSelection,
} from "../themes/selection.js";
import { firstTwice } from "../twice.js";
import { isHexColor } from "../themes/color.js";
import { completeTheme, type Theme } from "../themes/theme.js";
import {
  setting,
  type ConfigPart,
  type ValueRefusal,
  type ValuesOf,
} from "./declare.js";

const NOT_TAKEN = { code: "invalid_theme" } as const satisfies ValueRefusal;

/** A colour's fields: `#rrggbb` or `#rgb`, the space around it not part of it. */
const COLOR = {
  typeNote: '"#rrggbb"',
  kept: (value: string) => value.trim(),
  rule: (value: string) => (isHexColor(value.trim()) ? undefined : NOT_TAKEN),
} as const;

/** Why `palette`, a list, is not sixteen colours: which of them is not one. */
function paletteRefusal(palette: readonly unknown[]): ValueRefusal | undefined {
  if (palette.length !== ANSI_COLOURS) return NOT_TAKEN;
  const at = palette.findIndex(
    (one) => typeof one !== "string" || !isHexColor(one.trim()),
  );
  return at === -1 ? undefined : { ...NOT_TAKEN, at: [at] };
}

/**
 * `[themes.<name>]`: the person's own colour themes (`docs/themes.md`), as
 * written. The colours one leaves out are filled in where it is used
 * (`completeTheme`), and only what it says is written back.
 */
export const THEMES = {
  name: "themes",
  header: '[themes."<name>"]',
  docs: "docs/themes.md",
  // A name `appearance.theme` could not spell.
  named: (name: string) =>
    [name, formatThemeSelection({ light: name, dark: "x" })].every((text) => {
      const read = parseThemeSelection(text);
      return "light" in read && read.light === name;
    })
      ? undefined
      : NOT_TAKEN,
  each: {
    keys: {
      background: setting(
        { type: "string" },
        {
          ...COLOR,
          required: true,
          means: "テーマの背景。",
          example: "#1e1e2e",
        },
      ),
      foreground: setting(
        { type: "string" },
        {
          ...COLOR,
          required: true,
          means: "テーマの文字色。",
          example: "#cdd6f4",
        },
      ),
      cursor: setting(
        { type: "string" },
        {
          ...COLOR,
          means: "カーソルの色。なし: 文字色。",
          example: "#f5e0dc",
        },
      ),
      cursor_text: setting(
        { type: "string" },
        {
          ...COLOR,
          means: "カーソルの下の文字の色。なし: 背景色。",
          example: "#1e1e2e",
        },
      ),
      selection_background: setting(
        { type: "string" },
        {
          ...COLOR,
          means: "選択範囲の色。なし: 上の 2 つから作る。",
          example: "#585b70",
        },
      ),
      selection_foreground: setting(
        { type: "string" },
        {
          ...COLOR,
          means: "選択した文字の色。なし: 変えない。",
          example: "#cdd6f4",
        },
      ),
      palette: setting(
        { type: "list", of: { type: "string" } },
        {
          required: true,
          refused: (value) =>
            (Array.isArray(value) ? paletteRefusal(value) : undefined) ?? {
              code: "invalid_type",
            },
          rule: paletteRefusal,
          kept: (palette) => palette.map((color) => color.trim()),
          typeNote: `（"#rrggbb" を ${String(ANSI_COLOURS)} 個）`,
          means: "ANSI の 0-15 番の色。",
          // prettier-ignore
          example: ["#45475a","#f38ba8","#a6e3a1","#f9e2af","#89b4fa","#f5c2e7","#94e2d5","#bac2de","#585b70","#f38ba8","#a6e3a1","#f9e2af","#89b4fa","#f5c2e7","#94e2d5","#a6adc8"],
        },
      ),
      neovim_colorscheme: {
        removed:
          "DevHub はもう Neovim を描かないので、テーマに合わせるカラースキームはありません。ターミナルで動かす Neovim は自分の設定を読みます。",
      },
      neovim_plugin: {
        removed:
          "DevHub はもう Neovim を描かないので、テーマと一緒に指定するカラースキームのプラグインはありません。",
      },
    },
  },
} as const satisfies ConfigPart;

/** One of the file's own themes, with its name. */
export type CustomThemeConfig = {
  readonly name: string;
} & ValuesOf<typeof THEMES.each>;

/** The themes of `[themes.*]`, in file order. */
export function themesOf(
  tables: ValuesOf<typeof THEMES>,
): readonly CustomThemeConfig[] {
  return Object.entries(tables).map(([name, theme]) => ({ name, ...theme }));
}

/** `themes` as the file has them, by name. */
export function themeTables(
  themes: readonly CustomThemeConfig[],
): ValuesOf<typeof THEMES> {
  return Object.fromEntries(themes.map(({ name, ...theme }) => [name, theme]));
}

/** Of two themes with one name, which the file could not have: the name. */
export function themeTwice(
  themes: readonly CustomThemeConfig[],
): string | undefined {
  const twice = firstTwice(themes, ({ name }) => name);
  return twice === undefined ? undefined : themes[twice.at]!.name;
}

/** The file's own themes, with what each leaves out filled in. */
export function customThemesOf({
  themes,
}: {
  readonly themes: readonly CustomThemeConfig[];
}): Theme[] {
  return themes.map(completeTheme);
}
