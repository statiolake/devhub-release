import { anAgentProfileId } from "./ids.testKit.js";
import { aBinding } from "./keybindings.testKit.js";
import { taskId } from "./orchestrationIds.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { complete, readLine, whoRuns } from "./commandLine.js";
import {
  commandLineEntries,
  commandLineTable,
  exCommand,
  lineWords,
} from "./commandLineEntries.js";
import {
  agentProfileOf,
  COMMANDS,
  isBoundCommandId,
  showPageCommand,
  pageCommandRepository,
  parseExtensionRowId,
  type CommandId,
} from "./commands.js";

import { defaultBindings, type Binding } from "./keybindings.js";
import { displayKeys } from "./keyNotation.js";
import { settingsPath } from "./menuPath.js";
import { parseKeys, printKeys } from "./vimKeys.js";

const bindings = defaultBindings("mac");

afterEach(() => {
  vi.unstubAllGlobals();
});

/** One of the person's bindings in `global`. */
const bound = (keys: string, command: string): Binding =>
  aBinding({
    keys: parseKeys(keys),
    place: "global",
    command,
    source: ["keybindings", 0],
  });

function entries(available: (id: CommandId) => boolean = () => true) {
  return commandLineEntries({ bindings, available });
}

/** The entries that would do something now: DevHub's others are disabled. */
function enabledEntries(input: Parameters<typeof commandLineEntries>[0]) {
  return commandLineEntries(input).filter((entry) => entry.disabled !== true);
}

describe("the command registry", () => {
  it("gives every command a category and a label", () => {
    for (const command of COMMANDS) {
      expect(command.title.length).toBeGreaterThan(0);
      expect(command.category.length).toBeGreaterThan(0);
    }
  });

  it("binds the command line to the colon character", () => {
    const line = bindings.find(
      (binding) => binding.command === "open_command_line",
    );
    expect(line && printKeys(line.keys)).toBe("<D-q>:");
  });
});

describe("the command line's entries", () => {
  it("names every command but the forwarded prefix and itself", () => {
    const names = entries().map((entry) => entry.name);
    expect(names).not.toContain("forward_prefix");
    expect(names).not.toContain("open_command_line");
    expect(names).toContain("navigate_back");
    expect(names.length).toBe(COMMANDS.length - 2);
  });

  it("names a command that would do nothing now too, disabled", () => {
    const listed = entries((id) => id !== "navigate_back");
    expect(
      listed.find((entry) => entry.name === "navigate_back"),
    ).toMatchObject({ disabled: true });
    expect(
      listed.find((entry) => entry.name === "navigate_forward")?.disabled,
    ).toBeUndefined();
    // Its completion item is disabled, and the line still reads it: run,
    // it is refused where it runs, saying so (never dropped).
    const table = commandLineTable(listed);
    expect(
      complete(table, "navigate_back", 13, () => []).items.find(
        (item) => item.insert === "navigate_back",
      ),
    ).toMatchObject({ disabled: true });
    expect(readLine(table, "navigate_back").kind).toBe("run");
  });

  it("titles an entry, says where it belongs and gives its keys", () => {
    const add = entries().find((one) => one.name === "add_workspace");
    expect(add?.title).toBe("ワークスペースを追加…");
    expect(add?.category).toBe("ワークスペース");
    expect(add?.keys).toEqual(["⌘Q f"]);
    const back = entries().find((one) => one.name === "navigate_back");
    // Only after the prefix: Back is DevHub's, not the page's.
    expect(back?.keys).toEqual(["⌘Q ,"]);
  });

  it("names each profile the selected Agent can be switched to", () => {
    const listed = enabledEntries({
      bindings,
      available: () => true,
      profiles: [
        { id: anAgentProfileId("claude-work"), label: "Claude (仕事)" },
      ],
    }).find((entry) => entry.name === "agent_profile:claude-work");
    expect(listed).toMatchObject({
      title: "このエージェントのプロファイルを「Claude (仕事)」に切り替える",
      category: "エージェント",
      keys: [],
    });
    expect(agentProfileOf("agent_profile:claude-work")).toBe("claude-work");
    expect(agentProfileOf("restart_agent")).toBeUndefined();
    // None offered: none named.
    expect(
      entries().some((entry) => entry.name.startsWith("agent_profile:")),
    ).toBe(false);
  });

  it("names an extension's page show_page", () => {
    const show = showPageCommand("me/pager");
    expect(isBoundCommandId(show)).toBe(true);
    expect(pageCommandRepository(show)).toBe("me/pager");
    // `close_page:` is no command: a page is closed as its pane is.
    expect(isBoundCommandId("close_page:me/pager")).toBe(false);
    const listed = enabledEntries({
      bindings: [bound("<D-q>x", show)],
      available: () => false,
      pages: [
        { repository: "me/pager", title: "Pager" },
        { repository: "me/always", title: "Always" },
      ],
    });
    expect(listed.map((e) => [e.name, e.category, e.title, e.keys])).toEqual([
      ["show_page:me/pager", "ページ", "Pager", ["⌘Q x"]],
      ["show_page:me/always", "ページ", "Always", []],
    ]);
  });

  it("names an extension that does not run by its info entry, reading why, and completes it from its name", () => {
    const listed = enabledEntries({
      bindings: [],
      available: () => false,
      notRunning: [
        {
          repository: "alice/review-relay",
          reason:
            "Review Relay v0.11.0 はインストール済みですが、まだ許可されていません",
        },
      ],
    });
    expect(listed.map((e) => [e.name, e.category, e.title])).toEqual([
      [
        "extension_info:alice/review-relay",
        "拡張機能",
        `Review Relay v0.11.0 はインストール済みですが、まだ許可されていません（${settingsPath("Extensions")} で使えるようにする）`,
      ],
      [
        "extension_forget:alice/review-relay",
        "拡張機能",
        "alice/review-relay の承認を取り消す",
      ],
    ]);
    const found = complete(commandLineTable(listed), "review", 6, () => []);
    expect(found.items[0]?.insert).toBe("extension_info:alice/review-relay");
  });

  it("finds an extension's page by its title and by its name", () => {
    const listed = enabledEntries({
      bindings: [],
      available: () => false,
      pages: [{ repository: "alice/review-relay", title: "レビュー" }],
    });
    for (const typed of ["レビュー", "review", "show_page"])
      expect(
        complete(commandLineTable(listed), typed, typed.length, () => [])
          .items[0]?.insert,
      ).toBe("show_page:alice/review-relay");
  });

  it("reads a row as its title, then the name typed for it", () => {
    const listed = enabledEntries({
      bindings: [],
      available: () => false,
      pages: [{ repository: "alice/review-relay", title: "レビュー" }],
      extensions: [
        {
          repository: "alice/review-relay",
          title: "Review",
          palette: [{ id: "file", title: "Review: Open Current File" }],
        },
      ],
      user: [{ id: "bare" }],
    });
    const rows = complete(commandLineTable(listed), "", 0, () => []).items;
    const row = (insert: string) => rows.find((one) => one.insert === insert);
    // An Editor completion's row: the name as inserted, the title dim at
    // the right.
    expect(row("show_page:alice/review-relay")).toMatchObject({
      label: "show_page:alice/review-relay",
      detail: "レビュー",
    });
    expect(row("ext:alice/review-relay:file")).toMatchObject({
      label: "ext:alice/review-relay:file",
      detail: "Review: Open Current File",
    });
    // Untitled: the name alone.
    expect(row("user:bare")?.label).toBe("user:bare");
    expect(row("user:bare")?.detail).toBeUndefined();
  });

  it("names an extension's commands as a binding does, and its info and log", () => {
    const listed = enabledEntries({
      bindings: [bound("<D-q>r", "ext:me/rev:file")],
      available: () => false,
      extensions: [
        {
          repository: "me/rev",
          title: "Review Relay",
          palette: [{ id: "file", title: "Review: Open Current File" }],
        },
      ],
      user: [{ id: "greet" }, { id: "wave", title: "手を振る" }],
    });
    expect(
      listed.map((e) => [
        e.name,
        e.category,
        e.title,
        e.keys,
        e.ownLine === true,
      ]),
    ).toEqual([
      [
        "ext:me/rev:file",
        "Review Relay",
        "Review: Open Current File",
        ["⌘Q r"],
        true,
      ],
      [
        "extension_info:me/rev",
        "拡張機能",
        "Review Relay の情報を表示",
        [],
        false,
      ],
      [
        "extension_log:me/rev",
        "拡張機能",
        "Review Relay のログを表示",
        [],
        false,
      ],
      // `devhub --tell extensions forget`'s act, the person's, by name.
      [
        "extension_forget:me/rev",
        "拡張機能",
        "Review Relay の承認を取り消す",
        [],
        false,
      ],
      // A person's command is titled when its `register` gives one.
      ["user:greet", "commands.ts", undefined, [], true],
      ["user:wave", "commands.ts", "手を振る", [], true],
    ]);
    expect(parseExtensionRowId("extension_log:me/rev")).toEqual({
      repository: "me/rev",
      action: { kind: "log" },
    });
    expect(parseExtensionRowId("extension_forget:me/rev")).toEqual({
      repository: "me/rev",
      action: { kind: "forget" },
    });
  });

  it("offers forgetting an extension that does not run, too: a moved tag is why it does not", () => {
    const listed = enabledEntries({
      bindings: [],
      available: () => false,
      notRunning: [
        { repository: "me/rev", reason: "me/rev のタグが移動しました" },
      ],
    });
    expect(listed.map((e) => e.name)).toEqual([
      "extension_info:me/rev",
      "extension_forget:me/rev",
    ]);
  });

  it("names the task entries offered on the task in view, after DevHub's commands", () => {
    const listed = enabledEntries({
      bindings,
      available: (id) => id === "open_settings",
      task: {
        id: taskId(7),
        offers: [
          { repository: "me/rev", entry: { id: "open", title: "差分を開く" } },
        ],
      },
    });
    expect(listed.map((e) => [e.name, e.category, e.title])).toEqual([
      ["open_settings", expect.any(String), expect.any(String)],
      ["task:me/rev:open", "タスク %7", "差分を開く"],
    ]);
    expect(parseExtensionRowId("task:me/rev:open")).toEqual({
      repository: "me/rev",
      action: { kind: "task", id: "open" },
    });
  });
});

describe("a line read against the entries", () => {
  const table = commandLineTable(
    commandLineEntries({
      bindings,
      available: () => true,
      user: [{ id: "greet" }],
    }),
  );

  it("runs a command by its name, and refuses words it does not take", () => {
    const read = readLine(table, "toggle_sidebar");
    expect(read.kind === "run" && read.invocation.command.name).toBe(
      "toggle_sidebar",
    );
    expect(readLine(table, "toggle_sidebar now").kind).toBe("refused");
  });

  it("refuses a name that is no command", () => {
    expect(readLine(table, "frob")).toMatchObject({
      kind: "refused",
      message: "frob というコマンドはありません",
    });
  });

  it("gives a person's command the words after its name, as typed", () => {
    const read = readLine(table, "user:greet  hello 3 --loud");
    expect(read.kind).toBe("run");
    if (read.kind !== "run") return;
    expect(lineWords(read.invocation.text)).toEqual(["hello", "3", "--loud"]);
    expect(lineWords("")).toEqual([]);
  });

  it.each([
    ["Macintosh", "⌘Q f"],
    ["X11; Linux x86_64", "Super+Q f"],
  ])("names a command's keys as the keyboard of %s does", (agent, keys) => {
    vi.stubGlobal("navigator", { userAgent: agent });
    expect(
      complete(table, "add_workspace", 13, () => []).items[0]?.description,
    ).toContain(`キー: \`${keys}\``);
  });

  it("completes a name from what is typed: its title at the right, its help (and keys) beside", () => {
    const found = complete(table, "tglsdbr", 7, () => []);
    expect(found.from).toBe(0);
    expect(found.items[0]?.insert).toBe("toggle_sidebar");
    const add = complete(table, "add_workspace", 13, () => []).items[0];
    expect(add?.label).toBe("add_workspace");
    expect(add?.detail).toBe("ワークスペースを追加…");
    // How it is typed (its signatures) as the details' code line; under
    // it what it does, where it belongs and its keys, from the
    // declaration: what `--help` says.
    expect(add?.signature).toBe(":add_workspace");
    expect(add?.description).toBe(
      `ワークスペースを追加…\n\nAdd Workspace…\n\nワークスペース · キー: \`${displayKeys("⌘Q f")}\``,
    );
    // Matched by what it does as well as by name.
    expect(
      complete(table, "ワークスペースを追加", 10, () => []).items[0]?.insert,
    ).toBe("add_workspace");
  });

  it("an untitled command has nothing at the right: where it belongs is in its details", () => {
    // Where it belongs reads alike on row after row: no column of it.
    const greet = complete(table, "user:greet", 10, () => []).items[0];
    expect(greet?.detail).toBeUndefined();
    expect(greet?.description).toBe("commands.ts");
  });
});

describe("the import from Chrome or Edge", () => {
  it.each([
    "import",
    "cookie",
    "password",
    "chrome",
    "取り込",
    "パスワード",
    "ブラウザ",
    "import_from_browser",
  ])("is listed for %s", (typed) => {
    const { items } = complete(
      commandLineTable(entries()),
      typed,
      typed.length,
      () => [],
    );
    expect(items.map((one) => one.insert)).toContain("import_from_browser");
  });
});

describe("one table: DevHub's commands and the Editor's", () => {
  const entries = commandLineEntries({ bindings, available: () => true });
  const editor = [
    {
      name: "write",
      title: "ファイルに書き込む",
      english: "Write to the file",
      abbreviation: "w",
      range: true,
    },
    {
      name: "substitute",
      title: "パターンに一致する部分を置き換える",
      english: "Replace what matches a pattern",
      abbreviation: "s",
      range: true,
    },
    {
      name: "setlanguage",
      title: "設定を言語で変える",
      english: "Change a setting for a language",
      range: false,
    },
  ];
  const inEditor = commandLineTable(
    entries,
    editor.map((one) => exCommand(one, true)),
  );
  const inSheet = commandLineTable(
    entries,
    editor.map((one) => exCommand(one, false)),
  );

  it("names both, wherever it is typed; where there is no Editor, its item is disabled", () => {
    for (const table of [inEditor, inSheet]) {
      const names = complete(table, "", 0, () => []).items.map((i) => i.insert);
      expect(names).toContain("toggle_sidebar");
      expect(names).toContain("setlanguage");
    }
    const item = (table: typeof inEditor) =>
      complete(table, "setlang", 7, () => []).items.find(
        (i) => i.insert === "setlanguage",
      );
    // What it does (its `defineEx`'s title) at the right; its usage as the
    // details' code line, what it does and where it belongs under it.
    expect(item(inEditor)?.detail).toBe("設定を言語で変える");
    expect(item(inEditor)?.kind).toBe("method");
    expect(item(inEditor)?.signature).toBe(":setlanguage …");
    expect(item(inEditor)?.description).toBe(
      "設定を言語で変える\n\nChange a setting for a language\n\nエディタ",
    );
    // Where there is no Editor it is the same item, disabled.
    expect(item(inSheet)?.description).toBe(
      "設定を言語で変える\n\nChange a setting for a language\n\nエディタ",
    );
    expect(item(inSheet)?.disabled).toBe(true);
    expect(item(inEditor)?.disabled).toBeUndefined();
    const write = complete(inEditor, "write", 5, () => []).items.find(
      (i) => i.insert === "write",
    );
    expect(write?.signature).toBe(":[range]w[rite] …");
    expect(write?.description).toBe(
      "ファイルに書き込む\n\nWrite to the file\n\nエディタ",
    );
  });

  it("who runs a line is its head's: DevHub's command main, any other the Editor", () => {
    expect(whoRuns(inEditor, "toggle_sidebar", true)).toEqual({
      kind: "devhub",
    });
    expect(whoRuns(inSheet, "toggle_sidebar", false)).toEqual({
      kind: "devhub",
    });
    expect(whoRuns(inEditor, "%s/a/b/g", true)).toEqual({ kind: "editor" });
    expect(whoRuns(inEditor, "w", true)).toEqual({ kind: "editor" });
    // a range alone, a command the table does not name: the Editor reads it
    expect(whoRuns(inEditor, "5", true)).toEqual({ kind: "editor" });
    expect(whoRuns(inEditor, "frob", true)).toEqual({ kind: "editor" });
  });

  it("the window commands are every pane's: with no Editor, DevHub runs them on the focused pane", () => {
    const windows = [
      ["split", "sp"],
      ["vsplit", "vs"],
      ["tabnew", "tabnew"],
      ["quit", "q"],
      ["only", "on"],
      ["tabclose", "tabc"],
      ["tabnext", "tabn"],
      ["tabprevious", "tabp"],
      ["terminal", "ter"],
    ].map(([name, abbreviation]) => ({
      name: name!,
      title: name!,
      english: name!,
      abbreviation: abbreviation!,
      range: true,
    }));
    const inEditor = commandLineTable(
      entries,
      [...editor, ...windows].map((one) => exCommand(one, true)),
    );
    const inSheet = commandLineTable(
      entries,
      [...editor, ...windows].map((one) => exCommand(one, false)),
    );
    // In an Editor they are the Editor's, counts and files and all.
    expect(whoRuns(inEditor, "vsplit", true)).toEqual({ kind: "editor" });
    expect(whoRuns(inEditor, "vs notes.md", true)).toEqual({ kind: "editor" });
    const pane = (line: string) => whoRuns(inSheet, line, false);
    expect(pane("split")).toEqual({
      kind: "devhub",
      line: "pane split down --same --focus",
    });
    expect(pane("vs")).toEqual({
      kind: "devhub",
      line: "pane split right --same --focus",
    });
    expect(pane("tabnew")).toEqual({
      kind: "devhub",
      line: "pane tab new --same --focus",
    });
    expect(pane("q")).toEqual({ kind: "devhub", line: "pane close focused" });
    expect(pane("q!")).toEqual({
      kind: "devhub",
      line: "pane close focused --force",
    });
    expect(pane("tabclose")).toEqual({
      kind: "devhub",
      line: "pane close focused --scope tab",
    });
    expect(pane("ter")).toEqual({
      kind: "devhub",
      line: "pane split down --focus",
    });
    expect(pane("tabnext")).toEqual({ kind: "devhub", line: "pane tab next" });
    expect(pane("tabprevious")).toEqual({
      kind: "devhub",
      line: "pane tab prev",
    });
    // A file, a count, a bang where none forces: the Editor's, so refused.
    for (const line of ["vs notes.md", "2split", "split!", "tabnext 3"])
      expect(pane(line), line).toMatchObject({
        kind: "refused",
        message: expect.stringContaining("ここにエディタはありません"),
      });
  });

  it("where there is no Editor, an Editor's line is refused with why", () => {
    expect(whoRuns(inSheet, "w", false)).toEqual({
      kind: "refused",
      message: "write はエディタのコマンドです: ここにエディタはありません",
    });
    expect(whoRuns(inSheet, "%s/a/b/", false)).toMatchObject({
      kind: "refused",
      message:
        "substitute はエディタのコマンドです: ここにエディタはありません",
    });
    expect(whoRuns(inSheet, "frob", false)).toEqual({
      kind: "refused",
      message: "frob というコマンドはありません",
    });
  });
});
