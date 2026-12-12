import { describe, expect, it } from "vitest";
import {
  COMMANDS,
  commandById,
  isCommandId,
  isSelectEntryCommand,
  LINE_ONLY_COMMANDS,
} from "./commands.js";
import {
  defaultBindings,
  keysForCommand,
  type Binding,
} from "./keybindings.js";
import { parseKeys, printKeys } from "./vimKeys.js";

describe("the registry itself", () => {
  /** Which command a key after the prefix reaches in DevHub's defaults, in the window's ground. */
  function commandFor(
    bindings: readonly Binding[],
    key: string,
  ): string | undefined {
    const wanted = printKeys(parseKeys(`<D-q>${key}`));
    return bindings.find(
      (binding) =>
        binding.place === "global" && printKeys(binding.keys) === wanted,
    )?.command;
  }
  const defaultBindingsMac = () => defaultBindings("mac");

  it("gives every command an id nothing else has", () => {
    const ids = COMMANDS.map((command) => command.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("spells every default key in the notation the config uses, canonically", () => {
    // The defaults go through the same parser the file does, so DevHub
    // cannot ship a key a person could not have written, and what Settings,
    // the help and an override show is one string. Every command ships at
    // least one key, except the ones named command line only.
    for (const command of COMMANDS) {
      if (LINE_ONLY_COMMANDS.has(command.id)) {
        expect(command.defaultKeys, command.id).toEqual([]);
      } else {
        expect(command.defaultKeys.length, command.id).toBeGreaterThan(0);
      }
      for (const spec of command.defaultKeys) {
        const text = typeof spec === "string" ? spec : spec.keys;
        expect(printKeys(parseKeys(text)), command.id).toBe(text);
      }
    }
    expect(() => defaultBindings("mac")).not.toThrow();
    expect(() => defaultBindings("other")).not.toThrow();
  });

  it("never gives one key to two commands in one place", () => {
    for (const platform of ["mac", "other"] as const) {
      const seen = new Map<string, string>();
      for (const binding of defaultBindings(platform)) {
        const id = `${binding.place} ${printKeys(binding.keys)}`;
        expect(seen.get(id), `${id} is bound twice`).toBeUndefined();
        seen.set(id, binding.command);
      }
    }
  });

  it("does give one command two keys where two habits reach it", () => {
    const bindings = defaultBindings("mac");
    for (const command of COMMANDS) {
      // One key bound in several places is one key to the person.
      const keys = command.defaultKeys.filter(
        (spec) => typeof spec === "string" || spec.on !== "other",
      );
      expect(keysForCommand(bindings, command.id).length, command.id).toBe(
        keys.length,
      );
    }
  });

  it("puts one command on each of the three strokes about the other thing", () => {
    // `Z` is the multiplexer's `zoom`, so the split keeps it and gives up the
    // second key it had. That frees the physical J for two commands rather
    // than three: Command steps between the halves of a split, Shift steps out
    // to Scratch and back.
    expect(commandById("toggle_split")?.defaultKeys).toEqual(["<D-q>z"]);
    expect(commandById("toggle_scratch")?.defaultKeys).toEqual(["<D-q>J"]);
    const bindings = defaultBindingsMac();
    expect(commandFor(bindings, "z")).toBe("toggle_split");
    expect(commandFor(bindings, "J")).toBe("toggle_scratch");
    expect(commandFor(bindings, "<D-j>")).toBe("toggle_workspace_agent");
  });

  it("puts the Orchestrator on Shift+O, and leaves the bare o to the panes", () => {
    expect(commandById("toggle_orchestrator")).toMatchObject({
      label: "Orchestrator",
      category: "Navigate",
      needs: "nothing",
      defaultKeys: ["<D-q>O"],
    });
    const bindings = defaultBindingsMac();
    expect(commandFor(bindings, "O")).toBe("toggle_orchestrator");
    // The multiplexer's `Shift+o` spelling is the same key.
    expect(commandFor(bindings, "<S-o>")).toBe("toggle_orchestrator");
    expect(commandFor(bindings, "o")).toBe("swap_split_focus");
    // No other command, default or command line, reaches the same stroke.
    const owners = defaultBindingsMac().filter(
      (binding) => printKeys(binding.keys) === "<D-q>O",
    );
    expect(owners.map((binding) => binding.command)).toEqual([
      "toggle_orchestrator",
    ]);
  });

  it("lets the sidebar step take the bare letter as well as the Command one", () => {
    // `Cmd+Q Cmd+N` is the multiplexer habit; `Cmd+Q N` is the one hand that
    // has already let go of Command. Both are the same step, and the shifted
    // letters stay the Workspace step, so the bare ones were free to take.
    expect(commandById("next_tab")?.defaultKeys).toEqual([
      "<D-q><D-n>",
      "<D-q>n",
    ]);
    expect(commandById("previous_tab")?.defaultKeys).toEqual([
      "<D-q><D-p>",
      "<D-q>p",
    ]);
    const bindings = defaultBindingsMac();
    expect(commandFor(bindings, "<D-n>")).toBe("next_tab");
    expect(commandFor(bindings, "n")).toBe("next_tab");
    expect(commandFor(bindings, "<D-p>")).toBe("previous_tab");
    expect(commandFor(bindings, "p")).toBe("previous_tab");
    expect(commandFor(bindings, "N")).toBe("next_workspace");
    expect(commandFor(bindings, "P")).toBe("previous_workspace");
  });

  it("puts the right area on V and its other tab on Cmd+V, and leaves S and the Sidebar to the command line", () => {
    const bindings = defaultBindingsMac();
    expect(commandFor(bindings, "v")).toBe("toggle_side_area");
    expect(commandFor(bindings, "<D-v>")).toBe("switch_side_tab");
    expect(commandFor(bindings, "<D-t>")).toBe("browser_take_over");
    // エディタ by Command and its letter. レビュー is the Review extension's
    // page now: its `show_page:` is the person's to bind, so Cmd+r is free.
    expect(commandFor(bindings, "<D-e>")).toBe("show_editor");
    expect(commandFor(bindings, "<D-r>")).toBeUndefined();
    expect(isCommandId("show_review")).toBe(false);
    // The other tabs are shown by commands the person binds; none toggles.
    expect(commandById("show_terminal")?.defaultKeys).toEqual([]);
    expect(commandById("show_browser")?.defaultKeys).toEqual([]);
    expect(isCommandId("show_terminal")).toBe(true);
    expect(isCommandId("toggle_terminal")).toBe(false);
    expect(isCommandId("toggle_browser")).toBe(false);
    expect(commandFor(bindings, "e")).toBe("focus_editor");
    // `S` is unbound: the terminal split below went with the pane tree, and
    // `focus_sidebar` stays command line only.
    expect(commandFor(bindings, "s")).toBeUndefined();
    expect(commandFor(bindings, "S")).toBeUndefined();
    expect(commandById("focus_sidebar")?.defaultKeys).toEqual([]);
    expect([...LINE_ONLY_COMMANDS]).toEqual([
      "focus_sidebar",
      "show_terminal",
      "show_browser",
      "open_log",
      "open_recently_closed",
      "preview_color_theme",
      "open_task_manager",
      "open_token_manager",
      "install_cli",
      "restart_terminals",
      "orchestrator_full",
      "orchestrator_saving",
      "orchestrator_off",
      "orchestrator_restart",
      "orchestrator_clean_restart",
      "toggle_browser_agents",
      "browser_pick_element",
      "attach_container",
      "detach_container",
      "reopen_in_container",
      "open_container_terminal",
      "toggle_markdown_preview",
      "open_in_builtin_browser",
      "open_in_system_browser",
    ]);
    expect(keysForCommand(bindings, "focus_sidebar")).toEqual([]);
  });

  it("reopens what was closed on Shift+T, as a browser does, and leaves T alone", () => {
    const bindings = defaultBindingsMac();
    expect(commandFor(bindings, "T")).toBe("reopen_closed");
    expect(commandFor(bindings, "<S-t>")).toBe("reopen_closed");
    // `Cmd+Q T` toggled the workbench's terminal once; it stays unbound.
    expect(commandFor(bindings, "t")).toBeUndefined();
    expect(commandById("reopen_closed")?.label).toBe(
      "閉じたエージェントまたはワークスペースを開き直す",
    );
    expect(keysForCommand(bindings, "open_recently_closed")).toEqual([]);
  });

  it("moves between panes with O, and gives the bare arrows nothing", () => {
    const bindings = defaultBindingsMac();
    expect(commandFor(bindings, "o")).toBe("swap_split_focus");
    for (const arrow of ["<Left>", "<Right>", "<Up>", "<Down>"]) {
      expect(commandFor(bindings, arrow), arrow).toBeUndefined();
    }
    // The modified arrows stay the row moves.
    expect(commandFor(bindings, "<M-Up>")).toBe("move_entry_up");
    expect(isCommandId("split_terminal_below")).toBe(false);
    expect(isCommandId("focus_pane_left")).toBe(false);
  });

  it("knows its own ids and nobody else's", () => {
    expect(isCommandId("next_workspace")).toBe(true);
    expect(isCommandId("nope")).toBe(false);
    expect(commandById("nope")).toBeUndefined();
  });

  it("marks exactly the ten digit commands as digit commands", () => {
    const digits = COMMANDS.filter((command) =>
      isSelectEntryCommand(command.id),
    );
    expect(digits.map((command) => command.id)).toEqual([
      "select_entry_0",
      "select_entry_1",
      "select_entry_2",
      "select_entry_3",
      "select_entry_4",
      "select_entry_5",
      "select_entry_6",
      "select_entry_7",
      "select_entry_8",
      "select_entry_9",
    ]);
    expect(digits.map((command) => command.ordinal)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
  });
});
