import { describe, expect, it } from "vitest";
import {
  checkKeybindings,
  commandOwner,
  conflicts,
  defaultBindings,
  editorKeybindingsWire,
  extensionCommandId,
  extensionCommandOf,
  keysForCommand,
  MainKeymap,
  parseFedKeys,
  placeTable,
  readKeybindings,
  REGIONS,
  USER_COMMANDS_REPOSITORY,
  type KeybindingSpec,
} from "./keybindings.js";
import { parseKeys } from "./vimKeys.js";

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
  for (const platform of ["mac", "other"] as const) {
    it(`are canonical and conflict-free in every place on ${platform}`, () => {
      // `defaultBindings` throws on a default not written canonically.
      const defaults = defaultBindings(platform);
      expect(defaults.length).toBeGreaterThan(0);
      const global = placeTable(defaults, [], "global");
      for (const region of REGIONS) {
        const seen = [...global, ...placeTable(defaults, [], region)];
        // `conflicts` says only those involving the person; pretend each
        // default is theirs so DevHub's own conflicts show.
        const asTheirs = seen.map((b) => ({ ...b, source: "x" }));
        expect(conflicts(asTheirs), region).toEqual([]);
      }
    });
  }

  it("are the same on both platforms (none is bound on one alone)", () => {
    const keys = (platform: "mac" | "other") =>
      defaultBindings(platform).map(
        (b) => `${b.place} ${b.keys.join("")} ${b.command}`,
      );
    expect(keys("other")).toEqual(keys("mac"));
  });
});

describe("commands by shape", () => {
  it("tells whose a command is", () => {
    expect(commandOwner("show_terminal")).toBe("devhub");
    expect(commandOwner("show_page:statiolake/review-relay")).toBe("devhub");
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
    expect(() => parseFedKeys("")).toThrow(/needs keys/);
    expect(() => parseFedKeys("<Cmd><CR>")).toThrow(/names no command/);
    expect(() => parseFedKeys("<Cmd>action:undo<CR>")).toThrow(/typed as keys/);
    expect(() => parseFedKeys("<Ecs>")).toThrow();
  });
});

describe("reading the person's table", () => {
  it("reads one binding per place", () => {
    const read = readKeybindings([
      spec("Y", ["normal", "visual"], "user:copyPath", ["--line"]),
    ]);
    expect(read.problems).toEqual([]);
    expect(read.bindings.map((b) => [b.place, b.source])).toEqual([
      ["normal", "keybindings[0]"],
      ["visual", "keybindings[0]"],
    ]);
  });

  it("refuses each wrong entry, naming its field", () => {
    const { problems, bindings } = readKeybindings([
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
    ]);
    expect(bindings).toEqual([]);
    expect(problems.map((p) => [p.code, p.path])).toEqual([
      ["invalid_key", "keybindings[0].keys"],
      ["unknown_place", "keybindings[1].in"],
      ["unknown_place", "keybindings[2].in"],
      ["unknown_command", "keybindings[3].command"],
      ["unknown_command", "keybindings[4].command"],
      ["misplaced_command", "keybindings[5].in"],
      ["invalid_args", "keybindings[6].args"],
      ["invalid_args", "keybindings[7].args"],
      ["invalid_args", "keybindings[8].args"],
      ["invalid_args", "keybindings[9].args"],
    ]);
    // A retired command says what took its place.
    expect(problems[4].detail).toMatch(/show_page:statiolake\/review-relay/);
  });

  it("passes an extension's or the person's command its arguments", () => {
    expect(
      readKeybindings([spec("x", "global", "ext:o/r:go", ["a"])]).problems,
    ).toEqual([]);
  });
});

describe("one table: the person's word over DevHub's", () => {
  const defaults = defaultBindings("mac");

  it("replaces the default on the same keys in the same place", () => {
    const person = readKeybindings([
      spec("<D-q><D-j>", "global", "show_browser"),
    ]).bindings;
    const global = placeTable(defaults, person, "global");
    const on = global.filter((b) => b.keys.join() === "<D-q>,<D-j>");
    expect(on.map((b) => [b.command, b.source])).toEqual([
      ["show_browser", "keybindings[0]"],
    ]);
  });

  it('removes it with command = ""', () => {
    const person = readKeybindings([spec("<D-q><D-j>", "global", "")]).bindings;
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
    const person = readKeybindings([spec("<D-0>", "terminal", "")]).bindings;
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
    const problems = checkKeybindings(
      [spec("<D-q>", "shell", "show_terminal")],
      "mac",
    );
    expect(problems.map((p) => p.code)).toContain("conflicting_keys");
    expect(problems[0].path).toBe("keybindings[0].keys");
    expect(problems[0].detail).toMatch(/command = ""/);
  });

  it("says two of the person's own on the same keys in one place", () => {
    const problems = checkKeybindings(
      [
        spec("<D-q>9", "global", "show_terminal"),
        spec("<D-q>9", "global", "show_browser"),
      ],
      "mac",
    );
    // `<D-q>9` is free; the two collide only with each other, said once.
    expect(problems.filter((p) => p.code === "duplicate_key")).toHaveLength(1);
  });

  it("says a global binding shadowing a region's", () => {
    const problems = checkKeybindings(
      [
        spec("<D-k>", "global", "show_terminal"),
        spec("<D-k>", "sidebar", "show_browser"),
      ],
      "mac",
    );
    expect(problems.map((p) => p.code)).toEqual(["conflicting_keys"]);
  });

  it("accepts a table that only replaces and adds", () => {
    expect(
      checkKeybindings(
        [
          spec("<D-q><D-j>", "global", "show_browser"),
          spec("<D-q><D-b>", "global", "show_terminal"),
          spec(">", "visual", "keys", [">gv"]),
        ],
        "mac",
      ),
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

  it("lists each key of a command once, however many places bind it", () => {
    const keymap = new MainKeymap([], "mac");
    // Bound in the Agents, the conversations and a terminal: one key.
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
    const wire = editorKeybindingsWire(specs, new MainKeymap(specs, "mac"));
    expect(wire.bindings).toEqual([
      {
        keys: ">",
        place: "visual",
        command: "keys",
        args: [">gv"],
        source: "keybindings[0]",
      },
    ]);
    const taken = wire.taken.map((t) => t.keys);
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
    const wire = editorKeybindingsWire(specs, new MainKeymap(specs, "mac"));
    const copy = wire.files
      .filter((b) => b.command === "files:copy")
      .map((b) => b.keys);
    expect(copy).toEqual(["c", "y"]);
    expect(wire.files.map((b) => b.keys)).toContain("<D-BS>");
    expect(checkKeybindings(specs, "mac")).toEqual([]);
  });

  it("refuses a file operation elsewhere and another command in files", () => {
    expect(
      checkKeybindings([spec("<D-c>", "normal", "files:copy")], "mac").map(
        (p) => p.code,
      ),
    ).toEqual(["misplaced_command"]);
    expect(
      checkKeybindings([spec("t", "files", "show_terminal")], "mac").map(
        (p) => p.code,
      ),
    ).toEqual(["misplaced_command"]);
    expect(
      checkKeybindings([spec("x", "files", "files:nothing")], "mac").map(
        (p) => p.code,
      ),
    ).toEqual(["unknown_command"]);
  });

  it("says a key main's layer takes first, never reaching the tree", () => {
    expect(
      checkKeybindings([spec("<D-b>", "files", "files:copy")], "mac").map(
        (p) => p.code,
      ),
    ).toEqual(["conflicting_keys"]);
  });
});
