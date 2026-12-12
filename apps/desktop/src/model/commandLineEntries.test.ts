import { describe, expect, it } from "vitest";
import { complete, readLine } from "./commandLine.js";
import {
  commandLineEntries,
  commandLineTable,
  lineWords,
} from "./commandLineEntries.js";
import {
  COMMANDS,
  isBoundCommandId,
  pageCommand,
  pageCommandId,
  parseExtensionRowId,
  type CommandId,
} from "./commands.js";

import { defaultBindings, type Binding } from "./keybindings.js";
import { parseKeys, printKeys } from "./vimKeys.js";

const bindings = defaultBindings("mac");

/** One of the person's bindings in `global`. */
const bound = (keys: string, command: string): Binding => ({
  keys: parseKeys(keys),
  place: "global",
  command,
  args: [],
  source: "keybindings[0]",
});

function entries(available: (id: CommandId) => boolean = () => true) {
  return commandLineEntries({ bindings, available });
}

describe("the command registry", () => {
  it("gives every command a category and a label", () => {
    for (const command of COMMANDS) {
      expect(command.label.length).toBeGreaterThan(0);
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

  it("titles an entry by category and gives its keys", () => {
    const add = entries().find((one) => one.name === "add_workspace");
    expect(add?.title).toBe("ワークスペース: ワークスペースを追加…");
    expect(add?.keys).toEqual(["⌘Q f"]);
    const back = entries().find((one) => one.name === "navigate_back");
    // `⌘[` once, though it is bound in each region whose history it walks.
    expect(back?.keys).toEqual(["⌘Q h", "⌘["]);
  });

  it("leaves out what would do nothing now", () => {
    const names = entries((id) => id !== "rename_agent").map((e) => e.name);
    expect(names).not.toContain("rename_agent");
  });

  it("names an extension's page show_page, and close_page for an on_demand one open in view", () => {
    const close = pageCommandId("me/pager", "close");
    expect(isBoundCommandId(close)).toBe(true);
    expect(pageCommand(close)).toEqual({
      action: "close",
      repository: "me/pager",
    });
    const listed = commandLineEntries({
      bindings: [bound("<D-q>x", close)],
      available: () => false,
      pages: [
        { repository: "me/pager", title: "Pager", closable: true },
        { repository: "me/always", title: "Always", closable: false },
      ],
    });
    expect(listed.map((e) => [e.name, e.title, e.keys])).toEqual([
      ["show_page:me/pager", "ページ: Pager", []],
      ["close_page:me/pager", "ページ: Pager を閉じる", ["⌘Q x"]],
      ["show_page:me/always", "ページ: Always", []],
    ]);
  });

  it("names an extension's commands as a binding does, and its info and log", () => {
    const listed = commandLineEntries({
      bindings: [bound("<D-q>r", "ext:me/rev:file")],
      available: () => false,
      extensions: [
        {
          repository: "me/rev",
          title: "Review Relay",
          palette: [{ id: "file", title: "Review: Open Current File" }],
        },
      ],
      user: ["greet"],
    });
    expect(listed.map((e) => [e.name, e.title, e.keys, e.words])).toEqual([
      ["ext:me/rev:file", "Review: Open Current File", ["⌘Q r"], true],
      [
        "extension_info:me/rev",
        "拡張機能: Review Relay の情報を表示",
        [],
        false,
      ],
      [
        "extension_log:me/rev",
        "拡張機能: Review Relay のログを表示",
        [],
        false,
      ],
      ["user:greet", "commands.ts: greet", [], true],
    ]);
    expect(parseExtensionRowId("extension_log:me/rev")).toEqual({
      repository: "me/rev",
      action: { kind: "log" },
    });
  });

  it("names the task entries offered on the task in view, after DevHub's commands", () => {
    const listed = commandLineEntries({
      bindings,
      available: (id) => id === "open_settings",
      task: {
        id: 7,
        offers: [
          { repository: "me/rev", entry: { id: "open", title: "差分を開く" } },
        ],
      },
    });
    expect(listed.map((e) => [e.name, e.title])).toEqual([
      ["open_settings", expect.any(String)],
      ["task:me/rev:open", "差分を開く (#7)"],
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
      user: ["greet"],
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
      message: "frob is no command",
    });
  });

  it("gives a person's command the words after its name, as typed", () => {
    const read = readLine(table, "user:greet  hello 3 --loud");
    expect(read.kind).toBe("run");
    if (read.kind !== "run") return;
    expect(lineWords(read.invocation.text)).toEqual(["hello", "3", "--loud"]);
    expect(lineWords("")).toEqual([]);
  });

  it("completes a name from what is typed, its keys in the detail", () => {
    const found = complete(table, "tglsdbr", 7, () => []);
    expect(found.from).toBe(0);
    expect(found.items[0]?.insert).toBe("toggle_sidebar");
    const add = complete(table, "add_workspace", 13, () => []).items[0];
    expect(add?.detail).toBe("ワークスペース: ワークスペースを追加… (⌘Q f)");
  });
});
