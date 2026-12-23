import { describe, expect, it } from "vitest";
import { parseConfig, themeSelectionOf } from "../config.js";
import { fileOf, codeOf, refusalOf, pathOf } from "../config.testKit.js";
import { configOntoDocument } from "../configWriting.js";
import { CONFIG_SCHEMA_VERSION } from "./index.js";
import { customThemesOf } from "./themes.js";

describe("the colour theme, as [appearance] theme and [themes.*] say", () => {
  const version = `version = ${String(CONFIG_SCHEMA_VERSION)}`;
  const palette = Array.from(
    { length: 16 },
    (_, i) => `"#${(i * 16).toString(16).padStart(2, "0").repeat(3)}"`,
  ).join(", ");

  it("is DevHub's own pair when the file says nothing", () => {
    const config = parseConfig(`${version}\n`);
    expect(config.appearance.theme).toBe("light:DevHub Light,dark:DevHub Dark");
    expect(themeSelectionOf(config)).toEqual({
      light: "DevHub Light",
      dark: "DevHub Dark",
    });
    expect(config.themes).toEqual([]);
  });

  it("reads one name, or a light/dark pair, and writes it back as written", () => {
    const one = parseConfig(`${version}\n[appearance]\ntheme = "Nord"\n`);
    expect(themeSelectionOf(one)).toEqual({ light: "Nord", dark: "Nord" });
    const pair = parseConfig(
      `${version}\n[appearance]\ntheme = "dark: Catppuccin Mocha , light:Catppuccin Latte"\n`,
    );
    expect(themeSelectionOf(pair)).toEqual({
      light: "Catppuccin Latte",
      dark: "Catppuccin Mocha",
    });
    expect(fileOf(pair)).toContain(
      'theme = "dark: Catppuccin Mocha , light:Catppuccin Latte"',
    );
  });

  it("refuses a theme value it cannot read, at its key", () => {
    for (const value of [
      "",
      "light:Nord",
      "light:A,light:B",
      "light:A,dusk:B",
    ]) {
      const source = `${version}\n[appearance]\ntheme = "${value}"\n`;
      expect(codeOf(() => parseConfig(source))).toBe("invalid_theme");
      expect(pathOf(() => parseConfig(source))).toBe("appearance.theme");
    }
  });

  it("reads a custom theme, fills what it leaves out where it is used, and writes back only what it said", () => {
    const source = [
      version,
      "[appearance]",
      'theme = "Mine"',
      "",
      '[themes."Mine"]',
      'background = "#101010"',
      'foreground = "#EEE"',
      `palette = [${palette}]`,
      "",
    ].join("\n");
    const config = parseConfig(source);
    expect(config.themes).toEqual([
      {
        name: "Mine",
        background: "#101010",
        foreground: "#EEE",
        palette: expect.any(Array) as unknown,
      },
    ]);
    const [mine] = customThemesOf(config);
    expect(mine?.foreground).toBe("#eeeeee");
    expect(mine?.cursor).toBe("#eeeeee");
    expect(mine?.cursorText).toBe("#101010");
    expect(mine?.selectionBackground).toMatch(/^#[0-9a-f]{6}$/);
    const saved = fileOf(config);
    expect(saved).toContain("[themes.Mine]");
    expect(saved).not.toContain("cursor_text");
    expect(parseConfig(saved).themes).toEqual(config.themes);
    const over = configOntoDocument(source, config);
    expect(over).toContain(
      '[themes."Mine"]\nbackground = "#101010"\nforeground = "#EEE"',
    );
    expect(parseConfig(over).themes).toEqual(config.themes);
  });

  it("refuses a custom theme's retired Neovim colorscheme and plugin, by name", () => {
    const source = [
      version,
      '[themes."Min Dark"]',
      'background = "#1f1f1f"',
      'foreground = "#bbbbbb"',
      `palette = [${palette}]`,
      'neovim_colorscheme = "min-dark"',
      'neovim_plugin = "alice/min-theme.nvim"',
      "",
    ].join("\n");
    // Both at once, so one edit clears them.
    expect(refusalOf(source)).toMatchObject({
      code: "retired_key",
      path: 'themes."Min Dark".neovim_colorscheme',
      hint: expect.stringMatching(
        /^themes\."Min Dark"\.neovim_colorscheme は使われなくなりました。DevHub はもう Neovim を描かないので.*このキーは削除してください。themes\."Min Dark"\.neovim_plugin は使われなくなりました。/u,
      ),
    });
  });

  it("refuses a custom theme's bad field by its path", () => {
    const theme = (lines: string[]) =>
      [version, '[themes."Mine"]', ...lines, ""].join("\n");
    const cases: [string[], string, string][] = [
      [
        [`foreground = "#fff"`, `palette = [${palette}]`],
        "missing_required_field",
        "themes.Mine.background",
      ],
      [
        [
          `background = "black"`,
          `foreground = "#fff"`,
          `palette = [${palette}]`,
        ],
        "invalid_theme",
        "themes.Mine.background",
      ],
      [
        [`background = "#000"`, `foreground = "#fff"`, `palette = ["#000"]`],
        "invalid_theme",
        "themes.Mine.palette",
      ],
      [
        [
          `background = "#000"`,
          `foreground = "#fff"`,
          `palette = [${palette.replace('"#000000"', '"red"')}]`,
        ],
        "invalid_theme",
        "themes.Mine.palette[0]",
      ],
      [
        [
          `background = "#000"`,
          `foreground = "#fff"`,
          `palette = [${palette}]`,
          `bold = "#fff"`,
        ],
        "unknown_key",
        "themes.Mine.bold",
      ],
    ];
    for (const [lines, code, path] of cases) {
      expect(codeOf(() => parseConfig(theme(lines)))).toBe(code);
      expect(pathOf(() => parseConfig(theme(lines)))).toBe(path);
    }
  });

  it("refuses a file that still names the VS Code theme keys, saying what replaced them", () => {
    for (const line of [
      'theme_dark = "Dark 2026"',
      'theme_light = "Light 2026"',
      'terminal_theme = "vscode"',
    ])
      expect(refusalOf(`${version}\n[appearance]\n${line}\n`)).toMatchObject({
        code: "retired_key",
        path: `appearance.${line.split(" ")[0] ?? ""}`,
        hint: expect.stringContaining("[themes.<name>]"),
      });
  });
});
