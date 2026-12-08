import { describe, expect, it } from "vitest";
import {
  commandPaletteRows,
  filterCommandPaletteRows,
  rememberRecentCommand,
} from "./commandPalette.js";
import { parseChordKey } from "./chordKeys.js";
import {
  COMMANDS,
  defaultKeybindings,
  isBoundCommandId,
  pageCommand,
  pageCommandId,
  resolveBindings,
  extensionRowId,
  parseExtensionRowId,
  type PaletteCommandId,
  type CommandId,
} from "./commands.js";

const { prefix, bindings } = resolveBindings(defaultKeybindings());

function rows(
  recent: readonly CommandId[] = [],
  available: (id: CommandId) => boolean = () => true,
) {
  return commandPaletteRows({ prefix, bindings, recent, available });
}

describe("the command registry", () => {
  it("gives every command a category and a label", () => {
    for (const command of COMMANDS) {
      expect(command.label.length).toBeGreaterThan(0);
      expect(command.category.length).toBeGreaterThan(0);
    }
  });

  it("binds the palette to the colon character", () => {
    expect(
      bindings.find((binding) => binding.commandId === "open_command_palette")
        ?.key.key,
    ).toBe(":");
  });
});

describe("the command palette's rows", () => {
  it("lists every command but the forwarded prefix and itself", () => {
    const ids = rows().map((row) => row.commandId);
    expect(ids).not.toContain("forward_prefix");
    expect(ids).not.toContain("open_command_palette");
    expect(ids).toContain("navigate_back");
    expect(ids.length).toBe(COMMANDS.length - 2);
  });

  it("titles a row by category and shows its chords", () => {
    const row = rows().find((one) => one.commandId === "add_workspace");
    expect(row?.title).toBe("ワークスペース: ワークスペースを追加…");
    expect(row?.chords).toEqual(["⌘Q f"]);
    const back = rows().find((one) => one.commandId === "navigate_back");
    expect(back?.chords).toEqual(["⌘Q h"]);
    const editor = rows().find((one) => one.commandId === "show_editor");
    expect(editor?.title).toBe("ターミナル: 右エリアのエディタタブを表示");
    expect(editor?.chords).toEqual(["⌘Q ⌘E"]);
  });

  it("hides what would do nothing now", () => {
    const ids = rows([], (id) => id !== "rename_agent").map(
      (row) => row.commandId,
    );
    expect(ids).not.toContain("rename_agent");
  });

  it("puts recently used commands first, most recent first", () => {
    const list = rows(["open_settings", "toggle_sidebar"]);
    expect(list.slice(0, 2).map((row) => row.commandId)).toEqual([
      "open_settings",
      "toggle_sidebar",
    ]);
    expect(list[0]?.recent).toBe(true);
    expect(list[2]?.recent).toBe(false);
  });

  it("lists an extension's page as a show_page row, with the chords bound to it", () => {
    const page = pageCommandId("me/pager");
    const rows = commandPaletteRows({
      prefix,
      bindings: [{ key: parseChordKey("y"), commandId: page }],
      recent: [],
      available: () => false,
      pages: [{ repository: "me/pager", title: "Pager" }],
    });
    expect(rows).toEqual([
      {
        commandId: page,
        title: "ページ: Pager",
        chords: ["⌘Q y"],
        recent: false,
      },
    ]);
  });

  it("lists close_page beside show_page for an on_demand page open in view, bindable", () => {
    const close = pageCommandId("me/pager", "close");
    expect(close).toBe("close_page:me/pager");
    expect(isBoundCommandId(close)).toBe(true);
    expect(pageCommand(close)).toEqual({
      action: "close",
      repository: "me/pager",
    });
    const rows = commandPaletteRows({
      prefix,
      bindings: [{ key: parseChordKey("x"), commandId: close }],
      recent: [],
      available: () => false,
      pages: [
        { repository: "me/pager", title: "Pager", closable: true },
        { repository: "me/always", title: "Always", closable: false },
      ],
    });
    expect(rows.map((row) => [row.commandId, row.title, row.chords])).toEqual([
      ["show_page:me/pager", "ページ: Pager", []],
      ["close_page:me/pager", "ページ: Pager を閉じる", ["⌘Q x"]],
      ["show_page:me/always", "ページ: Always", []],
    ]);
  });

  it("lists an extension's palette entries and its info and log rows", () => {
    const rows = commandPaletteRows({
      prefix,
      bindings,
      recent: [extensionRowId("me/rev", { kind: "run", id: "file" })],
      available: () => false,
      extensions: [
        {
          repository: "me/rev",
          title: "Review Relay",
          palette: [{ id: "file", title: "Review: Open Current File" }],
        },
      ],
    });
    expect(rows.map((row) => [row.commandId, row.title, row.recent])).toEqual([
      ["ext:me/rev:run:file", "Review: Open Current File", true],
      ["ext:me/rev:info", "拡張機能: Review Relay の情報を表示", false],
      ["ext:me/rev:log", "拡張機能: Review Relay のログを表示", false],
    ]);
    expect(parseExtensionRowId("ext:me/rev:run:file")).toEqual({
      repository: "me/rev",
      action: { kind: "run", id: "file" },
    });
    expect(parseExtensionRowId("ext:me/rev:log").action).toEqual({
      kind: "log",
    });
  });

  it("lists the task entries offered on the task in view, after DevHub's commands", () => {
    const rows = commandPaletteRows({
      prefix,
      bindings,
      recent: [],
      available: (id) => id === "open_settings",
      task: {
        id: 7,
        offers: [
          { repository: "me/rev", entry: { id: "open", title: "差分を開く" } },
        ],
      },
    });
    expect(rows.map((row) => [row.commandId, row.title])).toEqual([
      ["open_settings", expect.any(String)],
      ["ext:me/rev:task:open", "差分を開く (#7)"],
    ]);
    expect(parseExtensionRowId("ext:me/rev:task:open")).toEqual({
      repository: "me/rev",
      action: { kind: "task", id: "open" },
    });
  });

  it("remembers a run command at the front, once, within the limit", () => {
    let recent: readonly PaletteCommandId[] = [];
    recent = rememberRecentCommand(recent, "open_settings");
    recent = rememberRecentCommand(recent, "toggle_sidebar");
    recent = rememberRecentCommand(recent, "open_settings");
    expect(recent).toEqual(["open_settings", "toggle_sidebar"]);
    expect(
      rememberRecentCommand(
        ["a_1", "a_2"] as unknown as CommandId[],
        "open_settings",
        2,
      ),
    ).toEqual(["open_settings", "a_1"]);
  });
});

describe("filtering the palette", () => {
  it("matches a subsequence of the title, case-insensitively", () => {
    const found = filterCommandPaletteRows(rows(), "tglsdbr").map(
      (row) => row.commandId,
    );
    expect(found).toContain("toggle_sidebar");
    expect(found).not.toContain("open_settings");
  });

  it("matches the command id too", () => {
    const found = filterCommandPaletteRows(rows(), "refresh_repositories");
    expect(found[0]?.commandId).toBe("refresh_repositories");
  });

  it("keeps everything, in order, for an empty query", () => {
    const all = rows();
    expect(filterCommandPaletteRows(all, "")).toEqual(all);
  });

  it("leaves nothing for a query nothing matches", () => {
    expect(filterCommandPaletteRows(rows(), "zzzzqqq")).toEqual([]);
  });
});
