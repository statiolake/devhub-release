import {
  KNOWN_LANGUAGE_SERVERS,
  serverTable,
} from "../knownLanguageServers.js";
import { describe, expect, it } from "vitest";
import { defaultConfig, parseConfig } from "../config.js";
import {
  asSaid,
  fileOf,
  codeOf,
  MINIMAL,
  refusalOf,
  settings,
  VERSION,
} from "../config.testKit.js";
import { ConfigError } from "../configError.js";
import { checkSettingsText } from "../configReading.js";

describe("[editor] settings", () => {
  it("are empty unless the file says otherwise, and are written back", () => {
    expect(defaultConfig().editor.settings).toEqual({});
    expect(parseConfig(MINIMAL).editor.settings).toEqual({});
    const set = parseConfig(
      settings(
        '[editor]\ntab_width = 2\nignore_case = true\nquote_escape = "\\\\"\n',
      ),
    );
    expect(set.editor.settings).toEqual({
      "editor.tab_width": 2,
      "editor.ignore_case": true,
      "editor.quote_escape": "\\",
    });
    expect(parseConfig(fileOf(set)).editor.settings).toEqual(
      set.editor.settings,
    );
  });

  it("read a namespace's keys from its table, either way TOML writes it, and write them back", () => {
    const set = parseConfig(
      settings(
        '[editor]\ncompletion.auto = true\n[editor.diagnostics]\nvirtual_text = "current_line"\nsigns = false\n',
      ),
    );
    expect(set.editor.settings).toEqual({
      "editor.completion.auto": true,
      "editor.diagnostics.virtual_text": "current_line",
      "editor.diagnostics.signs": false,
    });
    const written = fileOf(set);
    expect(written).toContain("[editor.diagnostics]");
    expect(parseConfig(written).editor.settings).toEqual(set.editor.settings);
  });

  it("refuses a value the setting's schema refuses, a fact of the buffer, and an unknown key", () => {
    for (const bad of [
      "tab_width = 2.5",
      "tab_width = 0",
      "tab_width = [1]",
      'wrap = "yes"',
      "completion.auto = 1",
      'diagnostics.virtual_text = "currentline"',
      // The flag string a namespace was: a table now.
      'diagnostics = "underline,signs"',
    ])
      expect(
        codeOf(() => parseConfig(settings(`[editor]\n${bad}\n`))),
        bad,
      ).toBe("invalid_type");
    for (const bad of [
      "nope = 1",
      'language = "rust"',
      "ts = 2",
      "autocomplete = true",
      'complete_options = "popup"',
      "completion.nope = true",
    ])
      expect(
        codeOf(() => parseConfig(settings(`[editor]\n${bad}\n`))),
        bad,
      ).toBe("unknown_key");
    expect(
      codeOf(() => parseConfig(settings("[editor.options]\nts = 2\n"))),
    ).toBe("unknown_key");
  });

  it("refuses a flag number_formats or which_wrap does not take, at its row, with the ones it takes", () => {
    for (const [table, at] of [
      ["[editor]", "editor.number_formats"],
      ["[language.go.editor]", "language.go.editor.number_formats"],
    ])
      expect(
        refusalOf(settings(`${table}\nnumber_formats = "bin,octal"\n`)),
      ).toMatchObject({
        path: at,
        hint: '書けるのは "bin"、"hex"、"alpha" のカンマ区切りです。',
      });
    expect(refusalOf(settings('[editor]\nwhich_wrap = "b,x"\n'))).toMatchObject(
      { path: "editor.which_wrap" },
    );
    expect(
      parseConfig(
        settings('[editor]\nnumber_formats = ""\nwhich_wrap = "b,[,]"\n'),
      ).editor.settings,
    ).toEqual({ "editor.number_formats": "", "editor.which_wrap": "b,[,]" });
  });
});

describe("[language.<id>.editor]", () => {
  it("reads a language's values of the settings that admit the language scope, and writes them back", () => {
    const set = parseConfig(
      settings(
        "[editor]\ntab_width = 4\n[language.go.editor]\ntab_width = 8\ninsert_spaces = false\n[language.gitcommit.editor]\ntext_width = 72\n",
      ),
    );
    expect(set.editor.settings).toEqual({ "editor.tab_width": 4 });
    expect(set.editor.languages).toEqual({
      go: { "editor.tab_width": 8, "editor.insert_spaces": false },
      gitcommit: { "editor.text_width": 72 },
    });
    const written = fileOf(set);
    expect(written).toContain("[language.gitcommit.editor]");
    expect(parseConfig(written).editor.languages).toEqual(set.editor.languages);
    expect(defaultConfig().editor.languages).toEqual({});
  });

  it("refuses a setting with no language scope, an unknown key, a bad value, and a section that is not the Editor's", () => {
    const code = (text: string) =>
      codeOf(() => parseConfig(settings(`${text}\n`)));
    // Global or window only: no language value.
    expect(code("[language.go.editor]\nignore_case = true")).toBe(
      "unknown_key",
    );
    expect(code("[language.go.editor]\nwrap = false")).toBe("unknown_key");
    expect(code("[language.go.editor]\nnope = 1")).toBe("unknown_key");
    expect(code("[language.go.editor]\ntab_width = 0")).toBe("invalid_type");
    expect(code("[language.go.terminal]\nx = 1")).toBe("unknown_key");
    expect(code('[language]\ngo = "x"')).toBe("invalid_type");
  });
});

describe("editor.language_servers", () => {
  const server = settings(
    '[editor.language_servers.rust-analyzer]\ncommand = ["rust-analyzer"]\nlanguages = ["rust"]\nroot_markers = ["Cargo.toml", ".git"]\ninit_options_section = "rust-analyzer"\n',
  );
  const code = (text: string) => codeOf(() => parseConfig(text));
  const pathOf = (text: string) => refusalOf(text)?.path;

  it("has none by default", () => {
    expect(defaultConfig().editor.language_servers).toEqual({});
    expect(parseConfig(MINIMAL).editor.language_servers).toEqual({});
  });

  it("reads a valid table and writes it back", () => {
    const config = parseConfig(server);
    expect(config.editor.language_servers["rust-analyzer"]).toEqual({
      command: ["rust-analyzer"],
      languages: ["rust"],
      root_markers: ["Cargo.toml", ".git"],
      root_required: false,
      disable: [],
      init_options_section: "rust-analyzer",
    });
    expect(parseConfig(fileOf(config))).toEqual(config);
  });

  it("takes every table DevHub can add, each language in one", () => {
    const base = defaultConfig();
    const language_servers = Object.fromEntries(
      KNOWN_LANGUAGE_SERVERS.map((one) => [one.name, serverTable(one)]),
    );
    const config = { ...base, editor: { ...base.editor, language_servers } };
    expect(parseConfig(fileOf(config)).editor.language_servers).toEqual(
      language_servers,
    );
    const languages = KNOWN_LANGUAGE_SERVERS.flatMap((one) => one.languages);
    expect(new Set(languages).size).toBe(languages.length);
  });

  it("defaults root_markers", () => {
    const config = parseConfig(
      settings(
        '[editor.language_servers.gopls]\ncommand = ["gopls", "serve"]\nlanguages = ["go"]\n',
      ),
    );
    expect(config.editor.language_servers["gopls"]).toEqual({
      command: ["gopls", "serve"],
      languages: ["go"],
      root_markers: [],
      root_required: false,
      disable: [],
    });
  });

  it("refuses init_options, which are a section of editor-settings.toml (decision 24)", () => {
    let error: unknown;
    try {
      parseConfig(
        settings(
          '[editor.language_servers.csharp_ls]\ncommand = ["csharp-ls"]\nlanguages = ["csharp"]\ninit_options = { AutomaticWorkspaceInit = true }\n',
        ),
      );
    } catch (caught) {
      error = caught;
    }
    expect(asSaid((error as ConfigError).diagnostic)).toMatchObject({
      code: "retired_key",
      path: "editor.language_servers.csharp_ls.init_options",
    });
    expect((error as ConfigError).message).toMatch(
      /`init_options_section = "csharp_ls"` と、そちらの `\[csharp_ls\]` テーブル/u,
    );
  });

  it("loads a server with person_only, which nothing reads any more, and says so once however many hold it", () => {
    const read = checkSettingsText(
      settings(
        '[editor.language_servers.a]\ncommand = ["a"]\nlanguages = ["go"]\nperson_only = ["a.env"]\n[editor.language_servers.b]\ncommand = ["b"]\nlanguages = ["c"]\nperson_only = ["b.env"]\n',
      ),
    );
    expect(read.leftOut).toEqual([
      expect.stringContaining("信頼しているときだけ読む"),
    ]);
  });

  it("refuses every empty table a past DevHub wrote, at once, naming each to delete", () => {
    // What `configDocument` of a past DevHub wrote for every server and
    // extension, empty or not.
    const diagnostic = refusalOf(
      [
        VERSION,
        "[editor.language_servers.gopls]",
        'command = ["gopls"]',
        'languages = ["go"]',
        "[editor.language_servers.gopls.init_options]",
        '[editor.language_servers."ts.ls"]',
        'command = ["typescript-language-server", "--stdio"]',
        'languages = ["typescript"]',
        '[editor.language_servers."ts.ls".init_options]',
        '[extensions."o/r.x"]',
        'version = "v1"',
        '[extensions."o/r.x".settings]',
        "",
      ].join("\n"),
    );
    expect(diagnostic).toMatchObject({
      code: "retired_key",
      path: "editor.language_servers.gopls.init_options",
    });
    // Each kind's keys once, then its sentences once; a name with a dot
    // is one part of its path.
    expect(diagnostic?.hint).toContain(
      '[editor.language_servers.gopls.init_options]、[editor.language_servers."ts.ls".init_options] の内容は別の場所に移りました。サーバーの `initializationOptions` は',
    );
    expect(diagnostic?.hint?.split("initializationOptions")).toHaveLength(2);
    expect(diagnostic?.hint).toContain('`init_options_section = "gopls"`');
    expect(diagnostic?.hint).toContain(
      '[extensions."o/r.x".settings] の内容は別の場所に移りました。拡張機能の設定は',
    );
    expect(diagnostic?.hint).toMatch(
      /これらのキーは削除してください。.*このキーは削除してください。$/u,
    );
  });

  it("refuses several kinds of retired key at once, each kind said once", () => {
    const diagnostic = refusalOf(
      [
        VERSION,
        "[orchestrator]",
        'profile = "claude"',
        "[editor.language_servers.gopls]",
        'command = ["gopls"]',
        'languages = ["go"]',
        "[editor.language_servers.gopls.init_options]",
        "",
      ].join("\n"),
    );
    expect(diagnostic).toMatchObject({
      code: "retired_key",
      path: "orchestrator.profile",
    });
    expect(diagnostic?.hint).toMatch(
      /^orchestrator\.profile は使われなくなりました。Orchestrator はいつも Claude Code で動きます。.*このキーは削除してください。\[editor\.language_servers\.gopls\.init_options\] の内容は別の場所に移りました。.*このキーは削除してください。$/u,
    );
  });

  it("refuses a moved key of a name with a dot in it, saying where it went", () => {
    expect(
      refusalOf(
        settings(
          '[editor.language_servers."ts.ls"]\ncommand = ["x"]\nlanguages = ["typescript"]\ninit_options = { a = 1 }\n',
        ),
      ),
    ).toMatchObject({
      code: "retired_key",
      path: 'editor.language_servers."ts.ls".init_options',
      hint: expect.stringContaining('`init_options_section = "ts.ls"`'),
    });
    expect(
      refusalOf(
        settings(
          '[extensions."o/r.x"]\nversion = "v1"\nsettings = { a = 1 }\n',
        ),
      ),
    ).toMatchObject({
      code: "retired_key",
      path: 'extensions."o/r.x".settings',
      hint: expect.stringContaining("拡張機能の設定は"),
    });
  });

  it("refuses settings, which are in editor-settings.toml (decision 24)", () => {
    let error: unknown;
    try {
      parseConfig(
        settings(
          '[editor.language_servers.gopls]\ncommand = ["gopls"]\nlanguages = ["go"]\n[editor.language_servers.gopls.settings.gopls]\nstaticcheck = true\n',
        ),
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect(asSaid((error as ConfigError).diagnostic)).toMatchObject({
      code: "retired_key",
      path: "editor.language_servers.gopls.settings",
    });
    expect((error as ConfigError).message).toMatch(
      /サーバーのオプションは設定ツリー、DevHub の設定ファイルの隣の `editor-settings\.toml`/u,
    );
  });

  it("reads glob root markers, root_required and disable, and writes them back", () => {
    const config = parseConfig(
      settings(
        '[editor.language_servers.denols]\ncommand = ["deno", "lsp"]\nlanguages = ["typescript"]\nroot_markers = ["deno.json", "*.csproj", "{a,b}.sln"]\nroot_required = true\ndisable = ["semanticTokens", "inlayHint", "codeLens", "documentHighlight"]\n',
      ),
    );
    expect(config.editor.language_servers["denols"]).toMatchObject({
      root_markers: ["deno.json", "*.csproj", "{a,b}.sln"],
      root_required: true,
      disable: ["semanticTokens", "inlayHint", "codeLens", "documentHighlight"],
    });
    expect(parseConfig(fileOf(config))).toEqual(config);
  });

  it("refuses a glob with a slash, root_required without markers, and an unknown or repeated feature", () => {
    const head = settings(
      '[editor.language_servers.ls]\ncommand = ["x"]\nlanguages = ["a"]\n',
    );
    expect(code(`${head}root_markers = ["src/*.csproj"]\n`)).toBe(
      "invalid_language_server",
    );
    expect(pathOf(`${head}root_markers = ["src/*.csproj"]\n`)).toBe(
      "editor.language_servers.ls.root_markers",
    );
    // a plain marker may still name a path
    expect(code(`${head}root_markers = [".vim/"]\n`)).toBeUndefined();
    expect(code(`${head}root_required = true\n`)).toBe(
      "invalid_language_server",
    );
    expect(pathOf(`${head}root_required = true\n`)).toBe(
      "editor.language_servers.ls.root_required",
    );
    expect(code(`${head}root_required = "yes"\n`)).toBe("invalid_type");
    expect(code(`${head}disable = ["semanticToken"]\n`)).toBe(
      "invalid_language_server",
    );
    expect(pathOf(`${head}disable = ["semanticToken"]\n`)).toBe(
      "editor.language_servers.ls.disable",
    );
    expect(code(`${head}disable = ["hover", "hover"]\n`)).toBe(
      "invalid_language_server",
    );
    expect(code(`${head}disable = "hover"\n`)).toBe("invalid_type");
  });

  it("takes a mason-registry package, with or without a command", () => {
    const config = parseConfig(
      settings(
        '[editor.language_servers.lua]\npackage = "lua-language-server"\nversion = "3.19.2"\nlanguages = ["lua"]\n',
      ),
    );
    expect(config.editor.language_servers["lua"]).toMatchObject({
      command: [],
      package: "lua-language-server",
      version: "3.19.2",
    });
    const head = settings('[editor.language_servers.ls]\nlanguages = ["a"]\n');
    // Its version names a folder: a `/` may be in it, a way out may not.
    for (const version of ["..", "../../x", "/x", "a/../../b"])
      expect(
        code(`${head}package = "p"\nversion = "${version}"\n`),
        version,
      ).toBe("invalid_language_server");
    expect(
      parseConfig(`${head}package = "p"\nversion = "p/v1.2"\n`).editor
        .language_servers["ls"]?.version,
    ).toBe("p/v1.2");
    expect(code(`${head}version = "1"\ncommand = ["x"]\n`)).toBe(
      "invalid_language_server",
    );
    expect(code(`${head}package = "a b"\n`)).toBe("invalid_language_server");
    expect(code(`${head}package = 1\n`)).toBe("invalid_type");
  });

  it("says each error with its field", () => {
    const head = settings("[editor.language_servers.ls]\n");
    // Without a package it says what to run; its rule says when it may not.
    expect(code(`${head}languages = ["a"]\n`)).toBe("invalid_language_server");
    expect(pathOf(`${head}languages = ["a"]\n`)).toBe(
      "editor.language_servers.ls.command",
    );
    expect(code(`${head}command = ["x"]\n`)).toBe("missing_required_field");
    expect(code(`${head}command = "x"\nlanguages = ["a"]\n`)).toBe(
      "invalid_type",
    );
    expect(code(`${head}command = []\nlanguages = ["a"]\n`)).toBe(
      "invalid_language_server",
    );
    expect(code(`${head}command = [""]\nlanguages = ["a"]\n`)).toBe(
      "invalid_language_server",
    );
    expect(code(`${head}command = ["x"]\nlanguages = []\n`)).toBe(
      "invalid_language_server",
    );
    expect(code(`${head}command = ["x"]\nlanguages = ["a"]\nnope = 1\n`)).toBe(
      "unknown_key",
    );
    expect(
      code(`${head}command = ["x"]\nlanguages = ["a"]\nsettings = 1\n`),
    ).toBe("retired_key");
    expect(
      code(
        settings(
          '[editor.language_servers."a b"]\ncommand = ["x"]\nlanguages = ["a"]\n',
        ),
      ),
    ).toBe("invalid_language_server");
  });
});
