import { describe, expect, it } from "vitest";
import { updateTomlDocument } from "./tomlDocument.js";
import { parseTomlValue } from "./tomlSource.js";
import { type TomlValue, renderValue, TomlSyntaxError } from "./tomlValue.js";

describe("reading", () => {
  it("reads scalars, arrays, tables and arrays of tables", () => {
    const source = [
      "version = 1",
      "",
      "[general]",
      "import_login_environment = true",
      "",
      "[appearance]",
      "terminal_line_height = 1.2",
      'ansi = [ "#aa0000", "#00bb00" ]',
      "",
      "[[agent_profiles]]",
      'id = "codex"',
      "[agent_profiles.env]",
      'TOKEN = "x"',
      "",
    ].join("\n");
    expect(parseTomlValue(source)).toEqual({
      version: 1,
      general: { import_login_environment: true },
      appearance: {
        terminal_line_height: 1.2,
        ansi: ["#aa0000", "#00bb00"],
      },
      agent_profiles: [{ id: "codex", env: { TOKEN: "x" } }],
    });
  });

  it("reports a syntax error rather than a partial document", () => {
    expect(() => parseTomlValue("version = \n")).toThrow(TomlSyntaxError);
  });
});

describe("rendering values", () => {
  it("escapes what has no literal spelling", () => {
    expect(renderValue('a "quoted"\npath\\here')).toBe(
      '"a \\"quoted\\"\\npath\\\\here"',
    );
    expect(renderValue([])).toBe("[]");
    expect(renderValue(["a", "b"])).toBe('[ "a", "b" ]');
    expect(renderValue({})).toBe("{}");
    expect(renderValue(true)).toBe("true");
  });
});

describe("editing in place", () => {
  const source = [
    "# DevHub configuration.",
    "version = 1",
    "",
    "[appearance]",
    "# I like it small.",
    "terminal_font_size = 13   # not 14",
    'terminal_font_family = "SF Mono"',
    "",
    "[[agent_profiles]]",
    'id = "codex"',
    'display_name = "Codex"',
    "",
    "[[agent_profiles]]",
    'id = "claude"',
    'display_name = "Claude"',
    "",
  ].join("\n");

  /** The parsed document, in the shape the editor takes back. */
  function documentOf(text: string): Record<string, TomlValue> {
    return parseTomlValue(text) as Record<string, TomlValue>;
  }

  const document = documentOf(source);
  const appearance = document["appearance"] as Record<string, TomlValue>;
  const profiles = document["agent_profiles"] as Record<string, TomlValue>[];

  it("returns the file untouched when nothing changed", () => {
    expect(updateTomlDocument(source, document)).toBe(source);
  });

  it("replaces one value and keeps its comment, spacing and neighbours", () => {
    const next = updateTomlDocument(source, {
      ...document,
      appearance: { ...appearance, terminal_font_size: 15 },
    });
    expect(next).toContain("terminal_font_size = 15   # not 14");
    expect(next).toContain("# I like it small.");
    expect(next).toContain("# DevHub configuration.");
    expect(next).toContain('terminal_font_family = "SF Mono"');
  });

  it("appends a new key under the table it belongs to", () => {
    const next = updateTomlDocument(source, {
      ...document,
      appearance: { ...appearance, title_bar: "hidden" },
    });
    const lines = next.split("\n");
    const table = lines.indexOf("[appearance]");
    const added = lines.indexOf('title_bar = "hidden"');
    expect(added).toBeGreaterThan(table);
    // Still inside `[appearance]`, before the next heading.
    expect(added).toBeLessThan(lines.indexOf("[[agent_profiles]]"));
  });

  it("removes a key with its own line and trailing comment", () => {
    const trimmed = { ...appearance };
    delete trimmed["terminal_font_size"];
    const next = updateTomlDocument(source, {
      ...document,
      appearance: trimmed,
    });
    expect(next).not.toContain("terminal_font_size");
    expect(next).not.toContain("# not 14");
    // The comment on its own line above is about the section, and stays.
    expect(next).toContain("# I like it small.");
  });

  it("adds a whole table for a section the file does not have", () => {
    const next = updateTomlDocument(source, {
      ...document,
      general: { import_login_environment: false },
    });
    expect(next).toContain("[general]");
    expect(next).toContain("import_login_environment = false");
    expect(parseTomlValue(next)["general"]).toEqual({
      import_login_environment: false,
    });
  });

  it("matches array-of-tables entries by id, not by position", () => {
    // Reversed order, and only the second entry's value changed.
    const next = updateTomlDocument(source, {
      ...document,
      agent_profiles: [
        { ...profiles[1] },
        { ...profiles[0], display_name: "Codex CLI" },
      ],
    });
    expect(next).toContain('display_name = "Codex CLI"');
    expect(next).toContain('display_name = "Claude"');
    // Two blocks, still two blocks.
    expect(next.match(/\[\[agent_profiles\]\]/g)).toHaveLength(2);
  });

  it("removes an array-of-tables entry with its own block only", () => {
    const next = updateTomlDocument(source, {
      ...document,
      agent_profiles: [profiles[0]],
    });
    expect(next.match(/\[\[agent_profiles\]\]/g)).toHaveLength(1);
    expect(next).toContain('id = "codex"');
    expect(next).not.toContain('id = "claude"');
    expect(next).toContain("# I like it small.");
  });

  it("removes the last entry of a one-entry array and writes the empty array", () => {
    const one = [
      "version = 1",
      "",
      "# The only profile.",
      "[[agent_profiles]]",
      'id = "codex"',
      'display_name = "Codex"',
      "[agent_profiles.env]",
      'TOKEN = "x"',
      "",
    ].join("\n");
    const next = updateTomlDocument(one, {
      ...documentOf(one),
      agent_profiles: [],
    });
    expect(next).not.toContain("[[agent_profiles]]");
    expect(next).not.toContain("[agent_profiles.env]");
    expect(next).toContain("agent_profiles = []");
    expect(parseTomlValue(next)).toEqual({ version: 1, agent_profiles: [] });
  });

  it("removes the last of two entries, then re-adds one, re-parsing each time", () => {
    const emptied = updateTomlDocument(source, {
      ...document,
      agent_profiles: [],
    });
    expect(emptied).not.toContain("[[agent_profiles]]");
    expect(emptied).toContain("agent_profiles = []");
    // The rest of the file is untouched.
    expect(emptied).toContain("# I like it small.");
    expect(emptied).toContain("terminal_font_size = 13   # not 14");
    expect(parseTomlValue(emptied)).toEqual({
      ...document,
      agent_profiles: [],
    });

    const refilled = updateTomlDocument(emptied, {
      ...documentOf(emptied),
      agent_profiles: [profiles[1]],
    });
    // The empty marker gave way to the block spelling rather than joining it.
    expect(refilled).not.toContain("agent_profiles = []");
    expect(refilled.match(/\[\[agent_profiles\]\]/g)).toHaveLength(1);
    expect(parseTomlValue(refilled)).toEqual({
      ...document,
      agent_profiles: [profiles[1]],
    });
  });

  it("keeps an inline array of tables inline", () => {
    const inline =
      'version = 1\nagent_profiles = [ { id = "codex" } ]\nworkspace_sources = []\n';
    const next = updateTomlDocument(inline, {
      ...documentOf(inline),
      agent_profiles: [{ id: "codex", display_name: "Codex" }],
    });
    expect(next).toBe(
      'version = 1\nagent_profiles = [ { id = "codex", display_name = "Codex" } ]\nworkspace_sources = []\n',
    );
  });

  it("appends an array-of-tables entry the file does not have", () => {
    const next = updateTomlDocument(source, {
      ...document,
      agent_profiles: [
        ...profiles,
        { id: "extra", display_name: "Extra", kind: "codex" },
      ],
    });
    const parsed = parseTomlValue(next)["agent_profiles"] as unknown[];
    expect(parsed).toHaveLength(3);
    expect(next).toContain('id = "extra"');
  });

  it("keeps an inline table inline", () => {
    const inline = "version = 1\nappearance = { terminal_font_size = 13 }\n";
    const value = documentOf(inline);
    const next = updateTomlDocument(inline, {
      ...value,
      appearance: { terminal_font_size: 15 },
    });
    expect(next).toBe(
      "version = 1\nappearance = { terminal_font_size = 15 }\n",
    );
  });

  it("replaces a table that became a value, headings and sub-tables alike", () => {
    const headed = [
      "[appearance]",
      "size = 13",
      "",
      "[appearance.theme]",
      "",
      "[appearance.theme.light]",
      'background = "#FFFFFF"',
      "",
      "[appearance.theme.dark]",
      'background = "#000000"',
      "",
      "[agents]",
      "on = true",
      "",
    ].join("\n");
    const next = updateTomlDocument(headed, {
      appearance: { size: 13, theme: "vscode" },
      agents: { on: true },
    });
    expect(next).toBe(
      '[appearance]\nsize = 13\ntheme = "vscode"\n\n[agents]\non = true\n',
    );
    // Only the sub-tables, with no heading of the key's own.
    const implied = [
      "[appearance]",
      "size = 13",
      "",
      "[appearance.theme.light]",
      'background = "#FFFFFF"',
      "",
    ].join("\n");
    expect(
      parseTomlValue(
        updateTomlDocument(implied, {
          appearance: { size: 13, theme: "vscode" },
        }),
      ),
    ).toEqual({ appearance: { size: 13, theme: "vscode" } });
  });

  it("leaves an empty sub-table's heading to spell it, not a second definition", () => {
    const withEmptyEnv = [
      "version = 1",
      "",
      "[[agent_profiles]]",
      'id = "codex"',
      'kind = "codex"',
      "",
      "[agent_profiles.env]",
      "",
      "[[agent_profiles]]",
      'id = "claude"',
      'kind = "claude"',
      "",
      "[agent_profiles.env]",
      "",
    ].join("\n");
    const value = documentOf(withEmptyEnv);
    const next = updateTomlDocument(withEmptyEnv, {
      ...value,
      agent_profiles: [
        { id: "codex", kind: "codex", env: {} },
        { id: "claude", kind: "custom", command: "my-agent", env: {} },
      ],
    });
    expect(next).not.toContain("env = {}");
    expect(next.match(/\[agent_profiles\.env\]/g)).toHaveLength(2);
    expect(parseTomlValue(next)).toEqual({
      version: 1,
      agent_profiles: [
        { id: "codex", kind: "codex", env: {} },
        { id: "claude", kind: "custom", command: "my-agent", env: {} },
      ],
    });
  });

  it("empties a sub-table's contents and keeps its heading", () => {
    const withEnv = [
      "version = 1",
      "",
      "[[agent_profiles]]",
      'id = "codex"',
      "",
      "[agent_profiles.env]",
      'TOKEN = "x"',
      "",
    ].join("\n");
    const next = updateTomlDocument(withEnv, {
      ...documentOf(withEnv),
      agent_profiles: [{ id: "codex", env: {} }],
    });
    expect(next).toContain("[agent_profiles.env]");
    expect(next).not.toContain("env = {}");
    expect(parseTomlValue(next)).toEqual({
      version: 1,
      agent_profiles: [{ id: "codex", env: {} }],
    });
  });

  it("leaves an empty top-level table's heading alone", () => {
    const withEmptyGeneral = "version = 1\n\n[general]\n";
    const next = updateTomlDocument(withEmptyGeneral, {
      version: 1,
      general: {},
    });
    expect(next).toBe(withEmptyGeneral);
  });

  it("writes an empty table the document does not have as its own heading", () => {
    // A heading with nothing under it, never `general = {}`. The one-line
    // spelling reads better right up until somebody wants to put something
    // under it: a `[general]` added by hand beneath `general = {}` defines the
    // same key twice, which is not TOML at all.
    const next = updateTomlDocument("version = 1\n", {
      version: 1,
      general: {},
    });
    expect(next).toContain("[general]");
    expect(next).not.toContain("general = {}");
    expect(parseTomlValue(next)).toEqual({ version: 1, general: {} });
  });

  it("fills an empty inline table where it stands", () => {
    const written =
      'version = 1\n\n[keybindings]\nprefix = "Cmd+q"\nchords = {} # none\n';
    const withChords = (chords: Record<string, TomlValue>) => ({
      version: 1,
      keybindings: { prefix: "Cmd+q", chords },
    });
    expect(updateTomlDocument(written, withChords({}))).toBe(written);
    expect(updateTomlDocument(written, withChords({ a: "b" }))).toBe(
      written.replace("{}", '{ a = "b" }'),
    );
  });

  it("gives a last line without an end one, before another follows it", () => {
    expect(updateTomlDocument("size = 1 # one", { size: 1, wide: 2 })).toBe(
      "size = 1 # one\nwide = 2\n",
    );
  });

  it("leaves a dotted key that does not change, whatever else does", () => {
    const dotted = 'agents.claude.model = "opus" # one line\nsize = 1\n';
    expect(
      updateTomlDocument(dotted, {
        agents: { claude: { model: "opus" } },
        size: 2,
      }),
    ).toBe(dotted.replace("size = 1", "size = 2"));
  });

  it("writes a new table's heading where it has a key or nothing at all, not over tables alone", () => {
    expect(
      updateTomlDocument("version = 1\n", {
        version: 1,
        agent_actions: { issue: { mine: { template: "x" } }, always: {} },
      }),
    ).toBe(
      'version = 1\n\n[agent_actions.issue.mine]\ntemplate = "x"\n\n[agent_actions.always]\n',
    );
  });

  it("keeps an inline table the person actually spelled inline", () => {
    // Non-empty is a spelling somebody chose, and that still wins.
    const chosen =
      "version = 1\ngeneral = { import_login_environment = true }\n";
    const next = updateTomlDocument(chosen, {
      version: 1,
      general: { import_login_environment: false },
    });
    expect(next).toContain("general = { import_login_environment = false }");
    expect(next).not.toContain("[general]");
  });

  it("empties an inline table without re-spelling it as a block", () => {
    const inlineEnv = 'version = 1\nagent_profiles = [ { id = "codex" } ]\n';
    const next = updateTomlDocument(inlineEnv, {
      ...documentOf(inlineEnv),
      agent_profiles: [{ id: "codex", env: {} }],
    });
    expect(parseTomlValue(next)).toEqual({
      version: 1,
      agent_profiles: [{ id: "codex", env: {} }],
    });
  });

  /**
   * A key that stops being an array of tables.
   *
   * `agent_actions` was `[[agent_actions]]` and is now
   * `[agent_actions.<trigger>.<id>]`, so the first save over a file written
   * before the change has to take the old blocks out. Leaving them defined the
   * key twice in one document, and a document that defines a key twice does
   * not parse — which is how the first save from Settings failed outright.
   */
  it("takes out the blocks of a key that is no longer an array of tables", () => {
    const legacy = [
      "version = 1",
      "",
      "[[agent_actions]]",
      'id = "issue_assignment"',
      'template = "mine"',
      "",
    ].join("\n");
    const next = updateTomlDocument(legacy, {
      version: 1,
      agent_actions: { issue: { issue_assignment: { template: "mine" } } },
    });
    expect(next).not.toContain("[[agent_actions]]");
    expect(parseTomlValue(next)).toEqual({
      version: 1,
      agent_actions: { issue: { issue_assignment: { template: "mine" } } },
    });
  });

  it("round-trips whatever it produced", () => {
    const next = updateTomlDocument(source, {
      ...document,
      appearance: {
        ...appearance,
        terminal_font_size: 15,
        title_bar: "hidden",
      },
      general: { import_login_environment: false },
    });
    expect(parseTomlValue(next)).toEqual({
      ...document,
      appearance: {
        ...appearance,
        terminal_font_size: 15,
        title_bar: "hidden",
      },
      general: { import_login_environment: false },
    });
  });
});

describe("a list, entry by entry", () => {
  const blocks = [
    "version = 1",
    "",
    "# my key for the sidebar",
    "[[keybindings]]",
    'command = "toggle_sidebar" # comment on the line',
    'keys = "<D-1>"',
    "",
    "# my other key",
    "[[keybindings]]",
    'keys = "<D-2>"',
    'command = "next_agent"',
    "",
    "[general]",
    "notice_seconds = 8",
    "",
  ].join("\n");
  const sidebar = { keys: "<D-1>", command: "toggle_sidebar" };
  const next = { keys: "<D-2>", command: "next_agent" };
  const saved = (keybindings: readonly Record<string, TomlValue>[]): string =>
    updateTomlDocument(blocks, {
      version: 1,
      keybindings,
      general: { notice_seconds: 8 },
    });

  it("leaves entries without an id as they are, comments included, when another key changes", () => {
    expect(
      updateTomlDocument(blocks, {
        version: 1,
        keybindings: [sidebar, next],
        general: { notice_seconds: 9 },
      }),
    ).toBe(blocks.replace("notice_seconds = 8", "notice_seconds = 9"));
  });

  it("changes an entry without an id where it is", () => {
    expect(saved([sidebar, { ...next, command: "previous_agent" }])).toBe(
      blocks.replace("next_agent", "previous_agent"),
    );
  });

  it("removes an entry without an id with its own comment only", () => {
    const text = saved([next]);
    expect(text).not.toContain("toggle_sidebar");
    expect(text).not.toContain("# my key for the sidebar");
    expect(text).toContain(blocks.slice(blocks.indexOf("# my other key")));
  });

  it("puts a new entry after the one it follows", () => {
    const added = { keys: "<D-3>", command: "next_workspace" };
    const text = saved([sidebar, added, next]);
    expect(parseTomlValue(text)["keybindings"]).toEqual([sidebar, added, next]);
    expect(text).toContain("# my key for the sidebar\n[[keybindings]]");
    expect(text).toContain("# comment on the line");
    expect(text.indexOf("next_workspace")).toBeLessThan(
      text.indexOf("# my other key"),
    );
  });

  it("moves an entry with its own text", () => {
    const text = saved([next, sidebar]);
    expect(parseTomlValue(text)["keybindings"]).toEqual([next, sidebar]);
    for (const own of [
      '# my key for the sidebar\n[[keybindings]]\ncommand = "toggle_sidebar" # comment on the line\nkeys = "<D-1>"\n',
      '# my other key\n[[keybindings]]\nkeys = "<D-2>"\ncommand = "next_agent"\n',
    ])
      expect(text).toContain(own);
  });

  const lines = [
    "projects = [",
    '  "org/7", # ours',
    "",
    "  # the big one",
    '  "org/8",',
    '  "org/9" # theirs',
    "]",
    "",
  ].join("\n");
  const projects = (...wanted: string[]): string =>
    updateTomlDocument(lines, { projects: wanted });

  it("keeps the lines and comments of an array over several lines", () => {
    expect(projects("org/7", "org/8", "org/9")).toBe(lines);
    expect(projects("org/7", "org/9")).toBe(
      lines.replace('\n  # the big one\n  "org/8",\n', ""),
    );
    expect(projects("org/7", "org/1", "org/9")).toBe(
      lines.replace("org/8", "org/1"),
    );
    expect(projects("org/7", "org/8", "org/9", "org/10")).toBe(
      lines.replace('"org/9" # theirs\n', '"org/9", # theirs\n  "org/10"\n'),
    );
  });

  it("moves an element with its comments", () => {
    const text = projects("org/8", "org/7", "org/9");
    expect(parseTomlValue(text)).toEqual({
      projects: ["org/8", "org/7", "org/9"],
    });
    expect(text).toContain('"org/7", # ours\n');
    expect(text).toContain('  # the big one\n  "org/8",\n');
  });
});

/** The documents below, as their tests change them. */
interface Changing {
  readonly agents: {
    readonly claude: {
      model: string;
      effort?: string;
      limits?: { hour: number; day: { soft: number } };
      env?: { A: string };
    };
  };
  readonly box: { wide: number; readonly tall: { min: number; max?: number } };
  readonly line: { a?: number; b: string; c?: boolean };
}

describe("a key, however its path is spelled", () => {
  /** `text` once `change` was made to what it says. */
  function changed(text: string, change: (document: Changing) => void): string {
    const document = parseTomlValue(text);
    // eslint-disable-next-line no-restricted-syntax -- the shape of the text of these tests, which no parser can say
    change(document as unknown as Changing);
    const next = updateTomlDocument(
      text,
      document as Record<string, TomlValue>,
    );
    expect(parseTomlValue(next)).toEqual(document);
    return next;
  }

  const dotted = [
    "# models",
    "[agents]",
    "# the big one",
    'claude . "model" = "opus"   # mine',
    'claude.env.A = "1" # a',
    'codex.model = "o3" # theirs',
    "",
  ].join("\n");

  it("changes a key written with dots where it stands", () => {
    expect(
      changed(dotted, ({ agents }) => {
        agents.claude.model = "sonnet";
      }),
    ).toBe(dotted.replace("opus", "sonnet"));
  });

  it("writes a new key with the dots of the ones beside it, and takes out one with its line", () => {
    expect(
      changed(dotted, ({ agents }) => {
        agents.claude.effort = "high";
        agents.claude.limits = { hour: 1, day: { soft: 2 } };
        delete agents.claude.env;
      }),
    ).toBe(
      dotted.replace(
        'claude.env.A = "1" # a\n',
        'claude.effort = "high"\nclaude.limits.hour = 1\nclaude.limits.day.soft = 2\n',
      ),
    );
  });

  it("changes, adds and takes out keys between braces, comments kept", () => {
    const inline = [
      "box = {",
      "  # how wide",
      "  wide = 1, # cells",
      "  tall.min = 2 # rows",
      "} # the box",
      "line = { a = 1, b = 'x' } # both",
      "",
    ].join("\n");
    expect(
      changed(inline, ({ box, line }) => {
        box.wide = 3;
        box.tall.max = 4;
        line.a = 2;
        line.c = true;
      }),
    ).toBe(
      [
        "box = {",
        "  # how wide",
        "  wide = 3, # cells",
        "  tall.min = 2, # rows",
        "  tall.max = 4",
        "} # the box",
        "line = { a = 2, b = 'x', c = true } # both",
        "",
      ].join("\n"),
    );
    expect(
      changed(inline, ({ line }) => {
        delete line.a;
      }),
    ).toBe(inline.replace("a = 1, ", ""));
  });

  it("changes an array on one line element by element", () => {
    const text = "projects = ['org/7', 'org/8'] # ours\n";
    const projects = (...wanted: string[]) =>
      updateTomlDocument(text, { projects: wanted });
    expect(projects("org/8", "org/9")).toBe(
      "projects = ['org/8', \"org/9\"] # ours\n",
    );
    expect(projects()).toBe("projects = [] # ours\n");
  });

  it("keeps the comments of nobody in a list that is empty now", () => {
    const text =
      'projects = [\n  # what we work on\n\n  # the big one\n  "org/8", # ours\n]\n';
    expect(updateTomlDocument(text, { projects: [] })).toBe(
      "projects = [\n  # what we work on\n\n]\n",
    );
  });
});

describe("an entry that moved or got another id", () => {
  const sources = [
    "# the first",
    "[[sources]]",
    'id = "a" # a',
    'path = "~/a" # where',
    "",
    "# the second",
    "[[sources]]",
    'id = "b"',
    'path = "~/b"',
    "",
    "# the third",
    "[[sources]]",
    'id = "c"',
    'path = "~/c"',
    "",
  ].join("\n");
  const source = (id: string, path = `~/${id}`) => ({ id, path });

  it("keeps its text and comments when it changed as well", () => {
    const text = updateTomlDocument(sources, {
      sources: [source("b"), source("c"), source("a", "~/z")],
    });
    expect(text).toBe(
      `${sources.slice(sources.indexOf("# the second"))}\n${sources
        .slice(0, sources.indexOf("\n\n# the second") + 1)
        .replace("~/a", "~/z")}`,
    );
  });

  it("is the same entry under another id", () => {
    expect(
      updateTomlDocument(sources, {
        sources: [source("z", "~/a"), source("b"), source("c")],
      }),
    ).toBe(sources.replace('id = "a"', 'id = "z"'));
  });

  it("takes the sub-tables written apart from it with it", () => {
    const text = [
      "[[things]]",
      'id = "a"',
      "",
      "[[things]]",
      'id = "b"',
      "",
      "[box]",
      "wide = 1",
      "",
      "# of b",
      "[things.env]",
      'A = "1" # a',
      "",
      "[[things]]",
      'id = "c"',
      "",
    ].join("\n");
    const box = { wide: 1 };
    const moved: Record<string, TomlValue> = {
      things: [
        { id: "a" },
        { id: "c" },
        { id: "b", env: { A: "2" }, more: { x: 1 } },
      ],
      box,
    };
    const next = updateTomlDocument(text, moved);
    expect(parseTomlValue(next)).toEqual(moved);
    expect(next).toContain('# of b\n[things.env]\nA = "2" # a\n');
    expect(updateTomlDocument(text, { things: [], box })).toBe(
      "things = []\n\n[box]\nwide = 1\n\n",
    );
  });
});

describe("a list of tables in an entry of another", () => {
  it("moves with it, its own entries moved and changed as well", () => {
    const text = [
      "[[things]]",
      'id = "a"',
      "",
      "[[things]]",
      'id = "b"',
      "# one",
      "[[things.rows]]",
      "n = 1",
      'text = "p" # p',
      "# two",
      "[[things.rows]]",
      "n = 2 # n",
      "",
      "[[things]]",
      'id = "c"',
      "",
    ].join("\n");
    expect(
      updateTomlDocument(text, {
        things: [
          { id: "a" },
          { id: "c" },
          { id: "b", rows: [{ n: 2 }, { n: 1, text: "longer" }] },
        ],
      }),
    ).toBe(
      [
        "[[things]]",
        'id = "a"',
        "",
        "[[things]]",
        'id = "c"',
        "",
        "[[things]]",
        'id = "b"',
        "# two",
        "[[things.rows]]",
        "n = 2 # n",
        "",
        "# one",
        "[[things.rows]]",
        "n = 1",
        'text = "longer" # p',
        "",
      ].join("\n"),
    );
  });
});

describe("a document from nothing", () => {
  it("puts scalars first, then tables, then arrays of tables", () => {
    const text = updateTomlDocument("", {
      version: 1,
      general: { import_login_environment: true },
      agent_profiles: [{ id: "codex", env: { TOKEN: "x" } }],
    });
    expect(parseTomlValue(text)).toEqual({
      version: 1,
      general: { import_login_environment: true },
      agent_profiles: [{ id: "codex", env: { TOKEN: "x" } }],
    });
    expect(text.indexOf("version")).toBeLessThan(text.indexOf("[general]"));
  });
});
