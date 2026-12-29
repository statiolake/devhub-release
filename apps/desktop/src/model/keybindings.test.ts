import { aKeybindingSpec } from "./keybindings.testKit.js";
import { describe, expect, it } from "vitest";
import {
  checkKeybindings,
  commandOwner,
  conflicts,
  defaultBindings,
  defaultRows,
  editorKeybindings,
  extensionCommandId,
  extensionCommandOf,
  keysForCommand,
  MainKeymap,
  parseFedKeys,
  keyLines,
  placeTable,
  readKeybindings,
  rebindLine,
  KEY_REGIONS,
  resetLine,
  toPressFirst,
  USER_COMMANDS_REPOSITORY,
  type KeybindingSpec,
  type BindingPlace,
  type KeyRegion,
} from "./keybindings.js";
import { PLATFORMS, type Platform } from "./keyNotation.js";
import { parseKeys, printKeys } from "./vimKeys.js";

const spec = (
  keys: string,
  where: string | string[],
  command: string,
  args: string[] = [],
): KeybindingSpec => ({
  keys,
  in: typeof where === "string" ? [where] : where,
  command,
  args,
});

describe("DevHub's defaults", () => {
  for (const platform of PLATFORMS) {
    it(`are canonical and conflict-free in every place on ${platform}`, () => {
      // `defaultBindings` throws on a default not written canonically.
      const defaults = defaultBindings(platform);
      expect(defaults.length).toBeGreaterThan(0);
      const global = placeTable(defaults, [], "global");
      for (const region of KEY_REGIONS) {
        const seen = [...global, ...placeTable(defaults, [], region)];
        // `conflicts` says only those involving the person; pretend each
        // default is theirs so DevHub's own conflicts show.
        const asTheirs = seen.map((b, at) => ({
          ...b,
          source: ["keybindings", at] as const,
        }));
        expect(conflicts(asTheirs), region).toEqual([]);
      }
    });
  }

  it("bind every command that has a key on one platform on each", () => {
    // The keys may differ by platform (a browser's Control off the Mac);
    // no command is keyless on one of them, but the tree's duplicate:
    // Finder's ⌘D on the Mac, the menu alone off it, where Control's
    // letters are the tree's own (`model/fileTreeCommands.ts`).
    // A terminal's copy is the Edit menu's on the Mac, a key of its own off it.
    const ONE_SIDED = new Set(["files:duplicate", "screen:copy"]);
    const commands = (platform: Platform) =>
      [...new Set(defaultBindings(platform).map((b) => b.command))]
        .filter((command) => !ONE_SIDED.has(command))
        .sort();
    for (const platform of PLATFORMS)
      expect(commands(platform), platform).toEqual(commands("mac"));
    const bound = (command: string) =>
      PLATFORMS.filter((platform) =>
        defaultBindings(platform).some((b) => b.command === command),
      );
    expect(bound("files:duplicate")).toEqual(["mac"]);
    expect(bound("screen:copy")).toEqual(["windows", "linux"]);
  });

  it("are rows of the person's shape from every source, read as theirs are", () => {
    const rows = defaultRows();
    // Each source ships rows of the one table: a command's, a pane line's, the tree's.
    for (const command of ["show_browser", "pane", "files:copy"])
      expect(
        rows.some((row) => row.command === command),
        command,
      ).toBe(true);
    for (const platform of PLATFORMS) {
      const read = readKeybindings(rows, platform);
      expect(read.problems, platform).toEqual([]);
      expect(
        read.bindings.map((b) => ({ ...b, source: "default" as const })),
        platform,
      ).toEqual(defaultBindings(platform));
    }
    // A read binding keeps its row's platforms.
    expect(
      defaultBindings("linux").find(
        (b) => b.command === "browser_reload" && b.place === "browser",
      )?.on,
    ).toEqual(["windows", "linux"]);
  });

  it("are a browser's own keys on each platform", () => {
    const reload = (platform: Platform) =>
      defaultBindings(platform)
        .filter((b) => b.command === "browser_reload" && b.place === "browser")
        .map((b) => printKeys(b.keys));
    expect(reload("mac")).toEqual(["<D-r>", "<D-S-r>"]);
    expect(reload("linux")).toEqual(["<C-r>", "<C-S-r>"]);
    expect(reload("windows")).toEqual(["<C-r>", "<C-S-r>"]);
  });
});

describe("a row for some platforms (on)", () => {
  const on = (row: KeybindingSpec, platforms: string[]): KeybindingSpec => ({
    ...row,
    on: platforms,
  });

  it("binds only on the platforms it names, checked on every one", () => {
    const specs = [
      on(spec("<D-q>9", "global", "show_terminal"), ["linux", "windows"]),
      on(spec("<D-q>8", "global", "teleport"), ["mac"]),
    ];
    const onLinux = readKeybindings(specs, "linux");
    expect(onLinux.bindings.map((b) => b.source)).toEqual([["keybindings", 0]]);
    // A row for the Mac is still read on Linux: its mistake is said here too.
    expect(onLinux.problems.map((p) => [p.code, p.path])).toEqual([
      ["unknown_command", ["keybindings", 1, "command"]],
    ]);
    expect(readKeybindings(specs.slice(0, 1), "mac").bindings).toEqual([]);
  });

  it("refuses a platform DevHub does not know, and none", () => {
    const { problems, bindings } = readKeybindings(
      [
        on(spec("x", "global", "show_terminal"), ["macos"]),
        on(spec("x", "global", "show_terminal"), []),
      ],
      "mac",
    );
    expect(bindings).toEqual([]);
    expect(problems.map((p) => [p.code, p.path])).toEqual([
      ["unknown_platform", ["keybindings", 0, "on"]],
      ["unknown_platform", ["keybindings", 1, "on"]],
    ]);
    expect(problems[0].detail).toMatch(/mac, windows, linux/);
  });

  it("replaces or removes a default on its platforms only, as any row does", () => {
    const person = (platform: Platform) =>
      readKeybindings([on(spec("<C-r>", "browser", ""), ["linux"])], platform)
        .bindings;
    const reloads = (platform: Platform) =>
      placeTable(defaultBindings(platform), person(platform), "browser")
        .filter((b) => b.command === "browser_reload")
        .map((b) => printKeys(b.keys));
    expect(reloads("linux")).toEqual(["<C-S-r>"]);
    expect(reloads("windows")).toEqual(["<C-r>", "<C-S-r>"]);
    expect(reloads("mac")).toEqual(["<D-r>", "<D-S-r>"]);
  });

  it("says a conflict on some platforms naming them; disjoint rows are none", () => {
    // `<C-l>` is the browser's address off the Mac only: `<C-l>x` could
    // never run there.
    const some = checkKeybindings([spec("<C-l>x", "browser", "show_terminal")]);
    expect(some.map((p) => p.code)).toEqual(["conflicting_keys"]);
    expect(some[0].detail).toMatch(/（windows, linux で）$/u);
    expect(
      checkKeybindings([
        on(spec("<D-q>9", "global", "show_terminal"), ["mac"]),
        on(spec("<D-q>9", "global", "show_browser"), ["linux", "windows"]),
      ]),
    ).toEqual([]);
  });
});

describe("commands by shape", () => {
  it("tells whose a command is", () => {
    expect(commandOwner("show_terminal")).toBe("devhub");
    expect(commandOwner("show_page:alice/review-relay")).toBe("devhub");
    expect(commandOwner("ext:o/r:go")).toBe("extension");
    expect(commandOwner("user:copyPath")).toBe("extension");
    expect(commandOwner("keys")).toBe("editor");
    expect(commandOwner("action:undo")).toBe("editor");
    expect(commandOwner("teleport")).toBeUndefined();
    expect(commandOwner("motion:")).toBeUndefined();
  });

  it("names the person's commands by a repository no GitHub one can have", () => {
    expect(extensionCommandOf("user:copyPath")).toEqual({
      repository: USER_COMMANDS_REPOSITORY,
      id: "copyPath",
    });
    expect(extensionCommandId(USER_COMMANDS_REPOSITORY, "copyPath")).toBe(
      "user:copyPath",
    );
    expect(extensionCommandId("o/r", "go")).toBe("ext:o/r:go");
  });
});

describe("keys' argument", () => {
  it("is keys, with <Cmd>…<CR> running a command among them", () => {
    expect(parseFedKeys(">gv")).toEqual([
      { kind: "keys", keys: parseKeys(">gv") },
    ]);
    expect(parseFedKeys("yy<Cmd>user:copyPath a b<CR>p")).toEqual([
      { kind: "keys", keys: parseKeys("yy") },
      { kind: "command", command: "user:copyPath", args: ["a", "b"] },
      { kind: "keys", keys: parseKeys("p") },
    ]);
  });

  it("refuses what it cannot run", () => {
    expect(() => parseFedKeys("")).toThrow(/打つキーが要ります/u);
    expect(() => parseFedKeys("<Cmd><CR>")).toThrow(/コマンドがありません/u);
    expect(() => parseFedKeys("<Cmd>action:undo<CR>")).toThrow(
      /エディタのコマンドは、そのキーを書きます/u,
    );
    expect(() => parseFedKeys("<Ecs>")).toThrow();
  });
});

describe("reading the person's table", () => {
  it("reads one binding per place", () => {
    const read = readKeybindings(
      [spec("Y", ["normal", "visual"], "user:copyPath", ["--line"])],
      "mac",
    );
    expect(read.problems).toEqual([]);
    expect(read.bindings.map((b) => [b.place, b.source])).toEqual([
      ["normal", ["keybindings", 0]],
      ["visual", ["keybindings", 0]],
    ]);
  });

  it("says of a command that went what to bind instead", () => {
    const { problems } = readKeybindings(
      [
        spec("x", "global", "continue_in_terminal"),
        spec("y", "global", "continue_in_gui"),
      ],
      "mac",
    );
    expect(problems.map((p) => p.code)).toEqual([
      "unknown_command",
      "unknown_command",
    ]);
    expect(problems[0]?.detail).toContain("open_cli_in_terminal");
    expect(problems[1]?.detail).toContain("消してください");
  });

  it("refuses each wrong entry, naming its field", () => {
    const { problems, bindings } = readKeybindings(
      [
        spec("<Ecs>", "global", "show_terminal"),
        spec("x", [], "show_terminal"),
        spec("x", "somewhere", "show_terminal"),
        spec("x", "global", "teleport"),
        spec("x", "global", "show_review"),
        spec("x", "shell", "action:undo"),
        spec("x", "normal", "keys"),
        spec("x", "normal", "keys", ["<Cmd><CR>"]),
        spec("x", "global", "show_terminal", ["extra"]),
        spec("x", "global", "", ["extra"]),
      ],
      "mac",
    );
    expect(bindings).toEqual([]);
    expect(problems.map((p) => [p.code, p.path])).toEqual([
      ["invalid_key", ["keybindings", 0, "keys"]],
      ["unknown_place", ["keybindings", 1, "in"]],
      ["unknown_place", ["keybindings", 2, "in"]],
      ["unknown_command", ["keybindings", 3, "command"]],
      ["unknown_command", ["keybindings", 4, "command"]],
      ["misplaced_command", ["keybindings", 5, "in"]],
      ["invalid_args", ["keybindings", 6, "args"]],
      ["invalid_args", ["keybindings", 7, "args"]],
      ["invalid_args", ["keybindings", 8, "args"]],
      ["invalid_args", ["keybindings", 9, "args"]],
    ]);
    // A place is said as the file writes it, and by its name.
    expect(problems[5].detail).toMatch(/[a-zA-Z]+（[^）]+）/u);
    // A retired place says where to write instead.
    expect(
      readKeybindings(
        [
          aKeybindingSpec({
            keys: "<D-y>",
            in: ["agents", "conversations"],
            command: "toggle_sidebar",
          }),
        ],
        "mac",
      ).problems.map((p) => [p.code, p.detail]),
    ).toEqual([["unknown_place", expect.stringContaining("in に agents を")]]);
    // A retired command says what took its place.
    expect(problems[4].detail).toMatch(/show_page:statiolake\/review-relay/);
  });

  it("says where a binding gives a pane command's flag twice", () => {
    const { bindings, problems } = readKeybindings(
      [spec("x", "global", "pane", ["tab", "new", "--cwd=/a", "--cwd=/b"])],
      "mac",
    );
    expect(bindings).toEqual([]);
    expect(problems).toMatchObject([
      { code: "invalid_args", path: ["keybindings", 0, "args"] },
    ]);
    expect(problems[0].detail).toMatch(/--cwd が 2 回以上あります/u);
  });

  it("takes a pane command's text as it is written, whatever it looks like", () => {
    const args = ["type", "focused", "[ -f x ] && echo y"];
    const read = readKeybindings(
      [
        spec("x", "global", "term", args),
        spec("y", "global", "term", ["keys", "focused", "{"]),
        spec("z", "global", "pane", ["tab", "rename", '"[WIP]" fix']),
      ],
      "mac",
    );
    expect(read.problems).toEqual([]);
    expect(read.bindings[0]?.args).toEqual(args);
  });

  it("passes an extension's or the person's command its arguments", () => {
    expect(
      readKeybindings([spec("x", "global", "ext:o/r:go", ["a"])], "mac")
        .problems,
    ).toEqual([]);
  });
});

describe("one table: the person's word over DevHub's", () => {
  const defaults = defaultBindings("mac");

  it("replaces the default on the same keys in the same place", () => {
    const person = readKeybindings(
      [spec("<D-q><D-j>", "global", "show_browser")],
      "mac",
    ).bindings;
    const global = placeTable(defaults, person, "global");
    const on = global.filter((b) => b.keys.join() === "<D-q>,<D-j>");
    expect(on.map((b) => [b.command, b.source])).toEqual([
      ["show_browser", ["keybindings", 0]],
    ]);
  });

  it('removes it with command = ""', () => {
    const person = readKeybindings(
      [spec("<D-q><D-j>", "global", "")],
      "mac",
    ).bindings;
    const global = placeTable(defaults, person, "global");
    expect(global.some((b) => b.command === "toggle_workspace_agent")).toBe(
      false,
    );
    expect(
      placeTable(defaults, [], "global").some(
        (b) => b.command === "toggle_workspace_agent",
      ),
    ).toBe(true);
  });

  it("leaves the default in other places alone", () => {
    const person = readKeybindings(
      [spec("<D-0>", "terminal", "")],
      "mac",
    ).bindings;
    expect(
      placeTable(defaults, person, "agents").some(
        (b) => b.command === "terminal_zoom_reset" && b.keys[0] === "<D-0>",
      ),
    ).toBe(true);
    expect(
      placeTable(defaults, person, "terminal").some(
        (b) => b.command === "terminal_zoom_reset" && b.keys[0] === "<D-0>",
      ),
    ).toBe(false);
  });
});

describe("conflicts", () => {
  it("says a binding that is a prefix of a default, naming the way out", () => {
    const problems = checkKeybindings([
      spec("<D-q>", "shell", "show_terminal"),
    ]);
    expect(problems.map((p) => p.code)).toContain("conflicting_keys");
    expect(problems[0].path).toEqual(["keybindings", 0, "keys"]);
    expect(problems[0].detail).toMatch(/command = ""/);
  });

  it("says two of the person's own on the same keys in one place", () => {
    const problems = checkKeybindings([
      spec("<D-q>9", "global", "show_terminal"),
      spec("<D-q>9", "global", "show_browser"),
    ]);
    // `<D-q>9` is free; the two collide only with each other, said once.
    expect(problems.filter((p) => p.code === "duplicate_key")).toHaveLength(1);
  });

  it("says a global binding shadowing a region's", () => {
    const problems = checkKeybindings([
      spec("<D-k>", "global", "show_terminal"),
      spec("<D-k>", "sidebar", "show_browser"),
    ]);
    expect(problems.map((p) => p.code)).toEqual(["conflicting_keys"]);
  });

  it("accepts a table that only replaces and adds", () => {
    expect(
      checkKeybindings([
        spec("<D-q><D-j>", "global", "show_browser"),
        spec("<D-q><D-b>", "global", "show_terminal"),
        spec(">", "visual", "keys", [">gv"]),
      ]),
    ).toEqual([]);
  });
});

describe("main's layer", () => {
  it("looks a sequence up in global, then the focused region", () => {
    const keymap = new MainKeymap(
      [spec("<D-k>", "sidebar", "show_browser")],
      "mac",
    );
    expect(keymap.lookup(parseKeys("<D-q>"), "shell").kind).toBe("prefix");
    const found = keymap.lookup(parseKeys("<D-q><D-j>"), "shell");
    expect(found.kind === "binding" && found.binding.command).toBe(
      "toggle_workspace_agent",
    );
    expect(keymap.lookup(parseKeys("<D-k>"), "terminal").kind).toBe("none");
    const there = keymap.lookup(parseKeys("<D-k>"), "sidebar");
    expect(there.kind === "binding" && there.binding.command).toBe(
      "show_browser",
    );
    // A page that is not the window's document has global only.
    expect(keymap.lookup(parseKeys("<D-k>"), undefined).kind).toBe("none");
  });

  it("looks a key up in a Markdown preview's rows, then in its Editor's", () => {
    const at = (
      specs: KeybindingSpec[],
      keys: string,
      region: KeyRegion,
      platform: Platform = "linux",
    ) => {
      const found = new MainKeymap(specs, platform).lookup(
        parseKeys(keys),
        region,
      );
      return found.kind === "binding" ? found.binding.command : found.kind;
    };
    expect(at([], "<C-f>", "preview")).toBe("find_in_page");
    expect(at([], "<D-f>", "preview", "mac")).toBe("find_in_page");
    // On the Mac it pages down, as Vim's; in an Editor's text it always does.
    expect(at([], "<C-f>", "preview", "mac")).toBe("none");
    expect(at([], "<C-f>", "editor")).toBe("none");
    // The person's word reaches it, and the Editor's keys are its as well.
    const own = [
      spec("<M-f>", "preview", "find_in_page"),
      spec("<M-n>", "editor", "find_in_page_next"),
      spec("<C-f>", "editor", "toggle_sidebar"),
    ];
    expect(checkKeybindings(own)).toEqual([]);
    expect(at(own, "<M-f>", "preview")).toBe("find_in_page");
    expect(at(own, "<M-f>", "editor")).toBe("none");
    expect(at(own, "<M-n>", "preview")).toBe("find_in_page_next");
    expect(at(own, "<C-f>", "preview")).toBe("find_in_page");
    // One that is the start of the other: one of them would never work.
    expect(
      checkKeybindings([
        spec("<M-f>", "editor", "toggle_sidebar"),
        spec("<M-f>x", "preview", "find_in_page"),
      ]),
    ).toMatchObject([
      { detail: expect.stringContaining("どちらかは動きません") },
    ]);
  });

  it("reads out first the key that works where the person is", () => {
    const first = (
      command: string,
      place?: KeyRegion,
      specs: KeybindingSpec[] = [],
    ) =>
      keysForCommand(
        toPressFirst(new MainKeymap(specs, "linux").bindings, place),
        command,
      )[0];
    // A platform's own key before one of every platform's.
    expect(first("find_in_page", "agents")).toBe("⌃F");
    expect(first("find_in_page", "preview")).toBe("⌃F");
    expect(first("find_in_page", "terminal")).toBe("⌃⇧F");
    // The person's before both, only where it works.
    const own = [spec("<M-f>", "agents", "find_in_page")];
    expect(first("find_in_page", "agents", own)).toBe("⌥F");
    expect(first("find_in_page", undefined, own)).toBe("⌥F");
    expect(first("find_in_page", "terminal", own)).toBe("⌃⇧F");
    // One that works everywhere before another place's.
    const anywhere = [spec("<D-q><M-f>", "global", "find_in_page")];
    expect(first("find_in_page", "sidebar", anywhere)).toBe("⌘Q ⌥F");
    // The lines keep their order: only a line's own keys move.
    const lines = (
      bindings: readonly { command: string; args: readonly string[] }[],
    ) => [...new Set(bindings.map((b) => [b.command, ...b.args].join(" ")))];
    const table = new MainKeymap(own, "linux").bindings;
    expect(lines(toPressFirst(table, "agents"))).toEqual(lines(table));
  });

  it("lists each key of a command once, however many places bind it", () => {
    const keymap = new MainKeymap([], "mac");
    // Bound in the Agents and a terminal: one key.
    expect(keysForCommand(keymap.bindings, "terminal_zoom_out")).toEqual([
      "⌘-",
    ]);
  });
});

describe("what the Editor resolves", () => {
  it("is the person's bindings in its modes and the keys main takes first", () => {
    const specs = [
      spec(">", "visual", "keys", [">gv"]),
      spec("<D-k>", "editor", "show_browser"),
      spec("<D-l>", "terminal", "show_browser"),
    ];
    const wire = editorKeybindings(specs, new MainKeymap(specs, "mac"));
    expect(wire.bindings).toEqual([
      {
        keys: [">"],
        place: "visual",
        command: "keys",
        args: [">gv"],
        source: ["keybindings", 0],
      },
    ]);
    const taken = wire.taken.map((t) => printKeys(t.keys));
    expect(taken).toContain("<D-k>");
    expect(taken).toContain("<D-q><D-j>");
    expect(taken).not.toContain("<D-l>");
  });
});

describe("the file tree's place (files)", () => {
  it("holds DevHub's file operations, the person's word over them", () => {
    const specs = [
      spec("<D-c>", "files", ""),
      spec("y", "files", "files:copy"),
    ];
    const wire = editorKeybindings(specs, new MainKeymap(specs, "mac"));
    const copy = wire.places.files
      .filter((b) => b.command === "files:copy")
      .map((b) => printKeys(b.keys));
    expect(copy).toEqual(["c", "y"]);
    expect(wire.places.files.map((b) => printKeys(b.keys))).toContain("<D-BS>");
    expect(checkKeybindings(specs)).toEqual([]);
  });

  it("has the platform's keys: Command's on the Mac, Delete off it", () => {
    const linux = editorKeybindings([], new MainKeymap([], "linux"));
    const keys = linux.places.files.map(
      (b) => `${printKeys(b.keys)} ${b.command}`,
    );
    expect(keys).toContain("<Del> files:trash");
    expect(keys).toContain("x files:cut");
    expect(keys.some((k) => k.startsWith("<D-"))).toBe(false);
  });
});

describe("the picker's and a field's places", () => {
  it("are the page places' tables, by platform", () => {
    const mac = editorKeybindings([], new MainKeymap([], "mac"));
    const pc = editorKeybindings([], new MainKeymap([], "windows"));
    const of = (wire: typeof mac, place: "picker" | "field", command: string) =>
      wire.places[place]
        .filter((b) => b.command === command)
        .map((b) => printKeys(b.keys));
    expect(of(mac, "picker", "picker:alternate")).toEqual(["<D-CR>"]);
    expect(of(pc, "picker", "picker:alternate")).toEqual(["<C-CR>"]);
    expect(of(pc, "picker", "picker:send")).toEqual(["<C-l>"]);
    expect(of(mac, "field", "field:submit")).toEqual(["<D-CR>"]);
    expect(of(pc, "field", "field:submit")).toEqual(["<C-CR>"]);
  });

  it("take one key: a sequence there is refused", () => {
    expect(
      checkKeybindings([spec("gg", "picker", "picker:down")]).map(
        (p) => p.code,
      ),
    ).toEqual(["invalid_key"]);
  });

  it("hold their own commands only", () => {
    expect(
      checkKeybindings([spec("<C-k>", "field", "picker:up")]).map(
        (p) => p.code,
      ),
    ).toEqual(["misplaced_command"]);
  });

  it("refuses a file operation elsewhere and another command in files", () => {
    expect(
      checkKeybindings([spec("<D-c>", "normal", "files:copy")]).map(
        (p) => p.code,
      ),
    ).toEqual(["misplaced_command"]);
    expect(
      checkKeybindings([spec("t", "files", "show_terminal")]).map(
        (p) => p.code,
      ),
    ).toEqual(["misplaced_command"]);
    expect(
      checkKeybindings([spec("x", "files", "files:nothing")]).map(
        (p) => p.code,
      ),
    ).toEqual(["unknown_command"]);
  });

  it("says a key main's layer takes first, never reaching the tree", () => {
    // `<D-q>g` is main's (`open_tab_picker`), taken before the tree sees it.
    expect(
      checkKeybindings([spec("<D-q>g", "files", "files:copy")]).map(
        (p) => p.code,
      ),
    ).toEqual(["conflicting_keys"]);
  });
});

describe("an edit in Settings on one platform", () => {
  const keysOf = (
    specs: readonly KeybindingSpec[],
    command: string,
    platform: Platform,
  ) =>
    new MainKeymap(specs, platform).bindings
      .filter((b) => b.command === command)
      .map((b) => `${b.place} ${printKeys(b.keys)}`);
  const lineOf = (
    specs: readonly KeybindingSpec[],
    command: string,
    platform: Platform,
    ...args: string[]
  ) => {
    const found = keyLines(specs, platform).find(
      (one) => [one.command, ...one.args].join() === [command, ...args].join(),
    );
    if (found === undefined) throw new Error(`no line ${command}`);
    return found;
  };
  const rebind = (
    specs: readonly KeybindingSpec[],
    command: string,
    keys: string | undefined,
    platform: Platform,
    places?: readonly BindingPlace[],
  ) => {
    const line = lineOf(specs, command, platform);
    return rebindLine(
      specs,
      places === undefined ? line : { ...line, places },
      keys === undefined ? undefined : parseKeys(keys),
      platform,
    );
  };
  const reset = (
    specs: readonly KeybindingSpec[],
    command: string,
    platform: Platform,
  ) => resetLine(specs, lineOf(specs, command, platform), platform);

  it("of a binding for some platforms changes it on that platform alone", () => {
    const specs = rebind([], "browser_reload", "<D-q>9", "mac", ["global"]);
    expect(specs.every((row) => row.on?.join() === "mac")).toBe(true);
    expect(keysOf(specs, "browser_reload", "mac")).toEqual(["global <D-q>9"]);
    expect(keysOf(specs, "browser_reload", "linux")).toEqual(
      keysOf([], "browser_reload", "linux"),
    );
    expect(checkKeybindings(specs)).toEqual([]);
  });

  it("of a binding for every platform writes rows for every one, as before", () => {
    const specs = rebind([], "next_tab", "<D-q>9", "mac");
    expect(specs.length).toBeGreaterThan(1);
    expect(specs.every((row) => row.on === undefined)).toBe(true);
    for (const platform of PLATFORMS)
      expect(keysOf(specs, "next_tab", platform), platform).toEqual([
        "global <D-q>9",
      ]);
  });

  it("keeps the person's row and the defaults on the other platforms", () => {
    const mine: KeybindingSpec = {
      ...spec("<D-q>9", "global", "next_tab"),
      on: ["mac", "linux"],
    };
    const shipped = (platform: Platform) => keysOf([], "next_tab", platform);
    const specs = rebind([mine], "next_tab", undefined, "mac");
    // The defaults are stopped on the Mac alone.
    expect(
      specs.filter((row) => row.command === "").map((row) => row.on),
    ).toEqual(shipped("mac").map(() => ["mac"]));
    expect(keysOf(specs, "next_tab", "mac")).toEqual([]);
    expect(keysOf(specs, "next_tab", "linux")).toEqual([
      ...shipped("linux"),
      "global <D-q>9",
    ]);
    expect(keysOf(specs, "next_tab", "windows")).toEqual(shipped("windows"));
    // Reset on the Mac gives it back its defaults, Linux's row untouched.
    const back = reset(specs, "next_tab", "mac");
    expect(keysOf(back, "next_tab", "mac")).toEqual(shipped("mac"));
    expect(keysOf(back, "next_tab", "linux")).toEqual([
      ...shipped("linux"),
      "global <D-q>9",
    ]);
  });

  it("resets a removal for some platforms on that platform alone", () => {
    // Only a row removing a default names platforms: the command still
    // differs by platform, so a reset on the Mac keeps Linux's removal.
    const removal: KeybindingSpec = {
      ...spec("<D-q>n", "global", ""),
      on: ["mac", "linux"],
    };
    const back = reset([removal], "next_tab", "mac");
    expect(back).toEqual([{ ...removal, on: ["linux"] }]);
    expect(keysOf(back, "next_tab", "mac")).toEqual(
      keysOf([], "next_tab", "mac"),
    );
    expect(keysOf(back, "next_tab", "linux")).not.toContain("global <D-q>n");
  });

  it("resets on that platform alone", () => {
    const onMac = rebind([], "browser_reload", "<D-q>9", "mac", ["global"]);
    const both = rebind(onMac, "browser_reload", "<D-q>8", "linux", ["global"]);
    const back = reset(both, "browser_reload", "mac");
    expect(keysOf(back, "browser_reload", "mac")).toEqual(
      keysOf([], "browser_reload", "mac"),
    );
    expect(keysOf(back, "browser_reload", "linux")).toEqual(["global <D-q>8"]);
  });

  it("writes the keys where the line's own are", () => {
    const specs = rebind([], "browser_reload", "<D-q>9", "mac");
    expect(keysOf(specs, "browser_reload", "mac")).toEqual([
      "pageHost <D-q>9",
      "browser <D-q>9",
    ]);
    // A command of a page place, which main's layer never sees.
    const files = rebind([], "files:rename", "<D-e>", "mac");
    expect(
      lineOf(files, "files:rename", "mac").bindings.map(
        (b) => `${b.place} ${printKeys(b.keys)}`,
      ),
    ).toEqual(["files <D-e>"]);
  });

  it("of a line with arguments leaves the command's other lines alone", () => {
    const zoom = lineOf([], "pane", "mac", "zoom");
    expect(zoom.places).toEqual(["global"]);
    const specs = rebindLine([], zoom, parseKeys("<D-q>9"), "mac");
    expect(
      lineOf(specs, "pane", "mac", "zoom").bindings.map((b) =>
        printKeys(b.keys),
      ),
    ).toEqual(["<D-q>9"]);
    expect(lineOf(specs, "pane", "mac", "equalize").bindings).toEqual(
      lineOf([], "pane", "mac", "equalize").bindings,
    );
    expect(
      resetLine(specs, lineOf(specs, "pane", "mac", "zoom"), "mac"),
    ).toEqual([]);
  });

  it("is not refused for a conflict only on platforms its row is not for", () => {
    // `<C-l>` is the browser's address off the Mac: a row for the Mac on it
    // conflicts nowhere, one for every platform conflicts on those.
    expect(
      checkKeybindings(
        rebind([], "browser_reload", "<C-l>", "mac", ["global"]),
      ),
    ).toEqual([]);
    // `browser` and `pageHost` both have it: a problem for each.
    const everywhere = checkKeybindings(rebind([], "next_tab", "<C-l>", "mac"));
    expect(everywhere.length).toBeGreaterThan(0);
    for (const problem of everywhere) {
      expect(problem.code).toBe("conflicting_keys");
      expect(problem.detail).toMatch(/（windows, linux で）$/u);
    }
  });
});
