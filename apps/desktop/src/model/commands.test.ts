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
import { PLATFORMS } from "./keyNotation.js";
import { PAGE_PLACE_NAMES } from "./pagePlaces.js";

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
    for (const platform of PLATFORMS)
      expect(() => defaultBindings(platform), platform).not.toThrow();
  });

  it("never gives one key to two commands in one place", () => {
    for (const platform of PLATFORMS) {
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
        (spec) =>
          typeof spec === "string" ||
          spec.on === undefined ||
          spec.on.includes("mac"),
      );
      expect(keysForCommand(bindings, command.id).length, command.id).toBe(
        keys.length,
      );
    }
  });

  it("puts one command on each of the strokes about the other thing", () => {
    // Command steps to the Workspace's Agent; Shift with it steps out to
    // Scratch and back. The bare `J` moves the pane down.
    expect(commandById("toggle_scratch")?.defaultKeys).toEqual([
      "<D-q><D-S-j>",
    ]);
    const bindings = defaultBindingsMac();
    expect(commandFor(bindings, "<D-S-j>")).toBe("toggle_scratch");
    expect(commandFor(bindings, "J")).toBe("pane");
    expect(commandFor(bindings, "<D-j>")).toBe("toggle_workspace_agent");
  });

  it("puts the Orchestrator on Shift+O, and gives the bare o to the panes", () => {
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
    // The bare `o` is the panes': the next pane of the tab, round (the
    // Orchestrator's two panes are reached with `h` and `l`).
    expect(commandFor(bindings, "o")).toBe("pane");
    // No other command, default or command line, reaches the same stroke.
    const owners = defaultBindingsMac().filter(
      (binding) => printKeys(binding.keys) === "<D-q>O",
    );
    expect(owners.map((binding) => binding.command)).toEqual([
      "toggle_orchestrator",
    ]);
  });

  it("steps the tabs on n and p, bare or with Command, and the Workspaces on the parentheses", () => {
    // `Cmd+Q N` and, with Command still held, `Cmd+Q Cmd+N` are the
    // same step. The shifted letters move the tab; the Workspace step is
    // `)` and `(`.
    expect(commandById("next_tab")?.defaultKeys).toEqual([
      "<D-q>n",
      "<D-q><D-n>",
    ]);
    expect(commandById("previous_tab")?.defaultKeys).toEqual([
      "<D-q>p",
      "<D-q><D-p>",
    ]);
    const bindings = defaultBindingsMac();
    expect(commandFor(bindings, "<D-n>")).toBe("next_tab");
    expect(commandFor(bindings, "n")).toBe("next_tab");
    expect(commandFor(bindings, "<D-p>")).toBe("previous_tab");
    expect(commandFor(bindings, "p")).toBe("previous_tab");
    // Control with the letter is no key now.
    expect(commandFor(bindings, "<C-n>")).toBeUndefined();
    expect(commandFor(bindings, "<C-p>")).toBeUndefined();
    expect(commandFor(bindings, "N")).toBe("pane");
    expect(commandFor(bindings, "P")).toBe("pane");
    expect(commandFor(bindings, ")")).toBe("next_workspace");
    expect(commandFor(bindings, "(")).toBe("previous_workspace");
  });

  it("gives v, s and their capitals to the panes, and leaves Cmd+V and the Sidebar to the command line", () => {
    const bindings = defaultBindingsMac();
    expect(commandFor(bindings, "v")).toBe("pane");
    expect(commandFor(bindings, "<D-v>")).toBeUndefined();
    expect(commandFor(bindings, "<D-t>")).toBe("browser_take_over");
    // エディタ by Command and its letter. レビュー is the Review extension's
    // page now: its `show_page:` is the person's to bind. `Cmd+R` refreshes,
    // as a browser's does; the bare `r` renames.
    expect(commandFor(bindings, "<D-e>")).toBe("show_editor");
    expect(commandFor(bindings, "<D-r>")).toBe("refresh_repositories");
    expect(commandFor(bindings, "r")).toBe("rename_selection");
    expect(isCommandId("show_review")).toBe(false);
    // The other tabs are shown by commands the person binds; none toggles.
    expect(commandById("show_terminal")?.defaultKeys).toEqual([]);
    expect(commandById("show_browser")?.defaultKeys).toEqual(["<D-q><D-b>"]);
    expect(commandFor(bindings, "<D-b>")).toBe("show_browser");
    expect(isCommandId("show_terminal")).toBe(true);
    expect(isCommandId("toggle_terminal")).toBe(false);
    expect(isCommandId("toggle_browser")).toBe(false);
    expect(commandFor(bindings, "e")).toBe("focus_editor");
    // `s` and `S` split below (the same; choosing); `focus_sidebar` stays
    // command line only.
    expect(commandFor(bindings, "s")).toBe("pane");
    expect(commandFor(bindings, "S")).toBe("pane");
    expect(commandById("focus_sidebar")?.defaultKeys).toEqual([]);
    expect([...LINE_ONLY_COMMANDS]).toEqual([
      "focus_sidebar",
      "focus_status_bar",
      "show_terminal",
      "open_log",
      "open_files_privacy_settings",
      "open_full_disk_access_settings",
      "open_recently_closed",
      "preview_color_theme",
      "open_task_manager",
      "open_token_manager",
      "install_cli",
      "restart_terminals",
      "toggle_broadcast",
      "orchestrator_full",
      "orchestrator_saving",
      "orchestrator_off",
      "orchestrator_mode",
      "orchestrator_restart",
      "orchestrator_clean_restart",
      "toggle_terminal_agents",
      "terminal_access_full",
      "terminal_access_text",
      "terminal_access_off",
      "browser_access_full_session",
      "browser_access_private",
      "browser_access_send_files",
      "browser_access_receive_files",
      "browser_access_fill_logins",
      "agent_access_secrets_for_programs",
      "browser_new_full_session_tab",
      "import_from_browser",
      "save_clipboard_as_secret",
      "migrate_secrets",
      "attach_container",
      "detach_container",
      "reopen_in_container",
      "open_container_terminal",
      "toggle_markdown_preview",
      "open_in_builtin_browser",
      "open_in_system_browser",
      "continue_in_terminal",
      "continue_in_gui",
      "toggle_direct_talk",
      "retry_workspace",
      "locate_workspace",
      "toggle_keep_awake",
      "open_developer_tools",
      "open_help",
      "quit",
      "clear_notification_history",
      "orchestrator_start",
      "orchestrator_recheck",
      "orchestrator_memory",
      "delete_task",
      "delete_task_and_worktree",
    ]);
    expect(keysForCommand(bindings, "focus_sidebar")).toEqual([]);
  });

  it("reopens what was closed on Cmd+Shift+T, as a browser does, and leaves t alone", () => {
    const bindings = defaultBindingsMac();
    expect(commandFor(bindings, "<D-S-t>")).toBe("reopen_closed");
    // `T` moves the pane to a tab of its own.
    expect(commandFor(bindings, "T")).toBe("pane");
    // `Cmd+Q T` toggled the workbench's terminal once; it stays unbound.
    expect(commandFor(bindings, "t")).toBeUndefined();
    expect(commandById("reopen_closed")?.label).toBe(
      "閉じたエージェントまたはワークスペースを開き直す",
    );
    expect(keysForCommand(bindings, "open_recently_closed")).toEqual([]);
  });

  it("resizes the pane with the bare arrows", () => {
    const bindings = defaultBindingsMac();
    for (const arrow of ["<Left>", "<Right>", "<Up>", "<Down>"]) {
      expect(commandFor(bindings, arrow), arrow).toBe("pane");
    }
    // The modified arrows stay the row moves.
    expect(commandFor(bindings, "<M-Up>")).toBe("move_entry_up");
    expect(isCommandId("split_terminal_below")).toBe(false);
    expect(isCommandId("focus_pane_left")).toBe(false);
  });

  it("ships exactly this table after the prefix (docs/keybindings.md)", () => {
    // The whole default table: every key that acts on DevHub's UI is one
    // stroke after the prefix, and nothing else is bound there.
    const expected: Record<string, string> = {
      "<D-q>": "forward_prefix",
      h: "pane go left",
      j: "pane go down",
      k: "pane go up",
      l: "pane go right",
      H: "pane move focused left",
      J: "pane move focused down",
      K: "pane move focused up",
      L: "pane move focused right",
      v: "pane split right --choose --focus",
      s: "pane split down --choose --focus",
      V: "pane split right --same --focus",
      S: "pane split down --same --focus",
      c: "pane tab new --choose --focus",
      C: "pane tab new --same --focus",
      n: "next_tab",
      "<D-n>": "next_tab",
      p: "previous_tab",
      "<D-p>": "previous_tab",
      N: "pane tab move next",
      P: "pane tab move prev",
      x: "close_selection",
      X: "pane close focused --scope tab",
      z: "pane zoom",
      T: "pane move focused new-tab",
      o: "pane focus next",
      w: "pane focus --choose",
      m: "pane move focused --choose",
      "=": "pane equalize",
      F: "pane fix toggle",
      "<Left>": "pane resize focused --width -5",
      "<Right>": "pane resize focused --width +5",
      "<Up>": "pane resize focused --height +5",
      "<Down>": "pane resize focused --height -5",
      "<D-x>": "pane swap focused",
      "<D-o>": "pane rotate",
      "<M-o>": "pane rotate --reverse",
      ",": "navigate_back",
      ".": "navigate_forward",
      r: "rename_selection",
      ":": "open_command_line",
      "?": "show_chord_help",
      ")": "next_workspace",
      "(": "previous_workspace",
      "<D-]>": "next_agent",
      "<D-[>": "previous_agent",
      "}": "next_unread_agent",
      "{": "previous_unread_agent",
      "<M-Up>": "move_entry_up",
      "<M-Down>": "move_entry_down",
      g: "open_tab_picker",
      "<D-j>": "toggle_workspace_agent",
      "<D-S-j>": "toggle_scratch",
      O: "toggle_orchestrator",
      "<D-b>": "show_browser",
      "<D-e>": "show_editor",
      "<D-t>": "browser_take_over",
      e: "focus_editor",
      b: "toggle_sidebar",
      "[": "terminal_scroll_mode",
      f: "add_workspace",
      A: "add_agent",
      i: "open_issue_picker",
      a: "send_agent_action",
      u: "mark_agent_unread",
      R: "restart_agent",
      W: "close_workspace",
      M: "toggle_workspace_managed",
      "<D-S-t>": "reopen_closed",
      "<D-r>": "refresh_repositories",
      "<D-s>": "resume_picker",
      D: "dismiss_alert",
      d: "detach_page",
      "<D-m>": "open_notification_history",
      "<lt>": "open_settings",
      "+": "orchestrator_request",
      y: "copy_link",
      Y: "copy_markdown_link",
      ...Object.fromEntries(
        Array.from({ length: 10 }, (_, n) => [
          String(n),
          `select_entry_${String(n)}`,
        ]),
      ),
    };
    for (const platform of PLATFORMS) {
      const actual: Record<string, string> = {};
      for (const binding of defaultBindings(platform)) {
        if (binding.place !== "global") continue;
        expect(binding.keys[0], printKeys(binding.keys)).toBe("<D-q>");
        // One stroke after the prefix: no family of keys under a letter.
        expect(binding.keys.length, printKeys(binding.keys)).toBe(2);
        actual[printKeys(binding.keys.slice(1))] = [
          binding.command,
          ...binding.args,
        ].join(" ");
      }
      expect(actual, platform).toEqual(expected);
    }
  });

  /**
   * The owner's rule: a page gets every key it could want, so a key of
   * DevHub's that is not specific to the page it is pressed in is typed
   * after the prefix (`docs/keybindings.md` "Only the prefix",
   * `docs/design-language.md` "Keys"). Every default without the prefix is
   * named here with why it is the page's own; a new one fails until it is
   * written down, and one only a page's region may carry.
   */
  const PAGE_REGIONS: ReadonlySet<string> = new Set([
    "editor",
    "terminal",
    "agents",
    "conversations",
    "pageHost",
    "browser",
    ...PAGE_PLACE_NAMES,
  ]);
  /**
   * A browser's own keys, over a browser tab's page (`browser`) and its
   * pane's chrome (`pageHost`): Command with the key on the Mac, Control
   * off it, as every browser has them.
   */
  const BROWSER_KEYS: readonly (readonly [
    string,
    string,
    readonly string[],
  ])[] = [
    ["browser_pick_element", "S-c", ["browser", "pageHost"]],
    ["browser_reload", "r", ["browser", "pageHost"]],
    ["browser_reload", "S-r", ["browser", "pageHost"]],
    ["browser_focus_address", "l", ["browser", "pageHost"]],
    ["browser_new_tab", "t", ["browser", "pageHost"]],
    ["browser_new_secret_tab", "S-n", ["browser", "pageHost"]],
    ["browser_close_tab", "w", ["browser", "pageHost"]],
    ["browser_open_in_system_browser", "S-o", ["browser", "pageHost"]],
    ["browser_zoom_in", "=", ["browser", "pageHost"]],
    ["browser_zoom_in", "+", ["browser", "pageHost"]],
    ["browser_zoom_in", "_", ["browser", "pageHost"]],
    ["browser_zoom_out", "-", ["browser", "pageHost"]],
    ["browser_zoom_reset", "0", ["browser", "pageHost"]],
    ["browser_zoom_reset", ")", ["browser", "pageHost"]],
  ];
  const BROWSER_UNPREFIXED: Readonly<Record<string, string>> =
    Object.fromEntries([
      ...BROWSER_KEYS.flatMap(([command, key, places]) =>
        places.flatMap((place) =>
          ["D", "C"].map((mod) => [
            `${place} <${mod}-${key}> ${command}`,
            "a browser's own key, as every browser has it (Cmd on the Mac, Ctrl off it): the browser pane's",
          ]),
        ),
      ),
      ...["browser", "pageHost"].flatMap((place) => [
        [
          `${place} <D-[> browser_back`,
          "a browser's own Back, as Safari's and Chrome's on the Mac (and Super+[ off it)",
        ],
        [
          `${place} <D-]> browser_forward`,
          "a browser's own Forward, as Safari's and Chrome's on the Mac (and Super+] off it)",
        ],
        [
          `${place} <C-Tab> browser_next_tab`,
          "a browser's own next tab, as every browser has it",
        ],
        [
          `${place} <C-S-Tab> browser_previous_tab`,
          "a browser's own previous tab, as every browser has it",
        ],
      ]),
      [
        "browser <M-Left> browser_back",
        "a browser's own Back off the Mac; the page's only (in the address it is word motion, in the strip it moves the tab)",
      ],
      [
        "browser <M-Right> browser_forward",
        "a browser's own Forward off the Mac; the page's only (in the address it is word motion, in the strip it moves the tab)",
      ],
      [
        "browser <Esc> browser_stop",
        "a browser's own stop, over the page only; with nothing under way it is declined and the page has it",
      ],
    ]);
  const UNPREFIXED: Readonly<Record<string, string>> = {
    "agents <D-_> terminal_zoom_in":
      "the terminal page's own text size, as a terminal app's Cmd+Shift+-",
    "agents <D-=> terminal_zoom_in":
      "the terminal page's own text size, as a terminal app's Cmd+=",
    "agents <D-+> terminal_zoom_in":
      "the terminal page's own text size, as a terminal app's Cmd++",
    "agents <D--> terminal_zoom_out":
      "the terminal page's own text size, as a terminal app's Cmd+-",
    "agents <D-0> terminal_zoom_reset":
      "the terminal page's own text size, as a terminal app's Cmd+0",
    "agents <D-)> terminal_zoom_reset":
      "the terminal page's own text size, as a terminal app's Cmd+Shift+0",
    "conversations <D-_> terminal_zoom_in":
      "the conversation is drawn at the terminal's size: its own text size",
    "conversations <D-=> terminal_zoom_in":
      "the conversation is drawn at the terminal's size: its own text size",
    "conversations <D-+> terminal_zoom_in":
      "the conversation is drawn at the terminal's size: its own text size",
    "conversations <D--> terminal_zoom_out":
      "the conversation is drawn at the terminal's size: its own text size",
    "conversations <D-0> terminal_zoom_reset":
      "the conversation is drawn at the terminal's size: its own text size",
    "conversations <D-)> terminal_zoom_reset":
      "the conversation is drawn at the terminal's size: its own text size",
    "terminal <D-_> terminal_zoom_in":
      "the terminal page's own text size, as a terminal app's Cmd+Shift+-",
    "terminal <D-=> terminal_zoom_in":
      "the terminal page's own text size, as a terminal app's Cmd+=",
    "terminal <D-+> terminal_zoom_in":
      "the terminal page's own text size, as a terminal app's Cmd++",
    "terminal <D--> terminal_zoom_out":
      "the terminal page's own text size, as a terminal app's Cmd+-",
    "terminal <D-0> terminal_zoom_reset":
      "the terminal page's own text size, as a terminal app's Cmd+0",
    "terminal <D-)> terminal_zoom_reset":
      "the terminal page's own text size, as a terminal app's Cmd+Shift+0",
    "files a files:newFile":
      "the file tree's own key, as nvim-tree's: read only while the tree has the keys",
    "files A files:newFolder":
      "the file tree's own key, as nvim-tree's: read only while the tree has the keys",
    "files <D-x> files:cut":
      "the file tree's own key, as Finder's: read only while the tree has the keys",
    "files x files:cut":
      "the file tree's own key, as nvim-tree's: read only while the tree has the keys",
    "files <D-c> files:copy":
      "the file tree's own key, as Finder's: read only while the tree has the keys",
    "files c files:copy":
      "the file tree's own key, as nvim-tree's: read only while the tree has the keys",
    "files <D-v> files:paste":
      "the file tree's own key, as Finder's: read only while the tree has the keys",
    "files p files:paste":
      "the file tree's own key, as nvim-tree's: read only while the tree has the keys",
    "files <D-d> files:duplicate":
      "the file tree's own key, as Finder's: read only while the tree has the keys",
    "files r files:rename":
      "the file tree's own key, as nvim-tree's: read only while the tree has the keys",
    "files <F2> files:rename":
      "the file tree's own key, as VS Code's Explorer's: read only while the tree has the keys",
    "files d files:trash":
      "the file tree's own key, as nvim-tree's: read only while the tree has the keys",
    "files <D-BS> files:trash":
      "the file tree's own key, as Finder's: read only while the tree has the keys",
    "files gy files:copyPath":
      "the file tree's own key, as nvim-tree's: read only while the tree has the keys",
    "files Y files:copyRelativePath":
      "the file tree's own key, as nvim-tree's: read only while the tree has the keys",
    "files <Del> files:trash":
      "the file tree's own key, as Windows' Explorer's: read only while the tree has the keys",
    "files ; files:setRoot":
      "the file tree's own key, as nvim-tree's: read only while the tree has the keys",
    "files + files:setRoot":
      "the file tree's own key, as DevHub's tree had it: read only while the tree has the keys",
    "files <D-CR> files:setRoot":
      "the file tree's own key, the Mac's chord on Return: read only while the tree has the keys",
    "files <C-CR> files:setRoot":
      "the file tree's own key, Control's chord on Return off the Mac: read only while the tree has the keys",
    "picker <Down> picker:down":
      "the one picker's own key: read only while a picker has the keys",
    "picker <C-n> picker:down":
      "the one picker's own key: read only while a picker has the keys",
    "picker <Up> picker:up":
      "the one picker's own key: read only while a picker has the keys",
    "picker <C-p> picker:up":
      "the one picker's own key: read only while a picker has the keys",
    "picker <PageDown> picker:pageDown":
      "the one picker's own key: read only while a picker has the keys",
    "picker <PageUp> picker:pageUp":
      "the one picker's own key: read only while a picker has the keys",
    "picker <CR> picker:choose":
      "the one picker's own key: read only while a picker has the keys",
    "picker <D-CR> picker:alternate":
      "the one picker's own key: read only while a picker has the keys",
    "picker <C-CR> picker:alternate":
      "the one picker's own key: read only while a picker has the keys",
    "picker <D-S-CR> picker:split":
      "the one picker's own key: read only while a picker has the keys",
    "picker <C-S-CR> picker:split":
      "the one picker's own key: read only while a picker has the keys",
    "picker <Esc> picker:cancel":
      "the one picker's own key: read only while a picker has the keys",
    "picker <C-c> picker:cancel":
      "the one picker's own key: read only while a picker has the keys",
    "picker <D-l> picker:send":
      "the one picker's own key: read only while a picker has the keys",
    "picker <C-l> picker:send":
      "the one picker's own key: read only while a picker has the keys",
    "field <D-CR> field:submit":
      "a DevHub-drawn text field's own key: read only while the field has the keys",
    "field <C-CR> field:submit":
      "a DevHub-drawn text field's own key: read only while the field has the keys",
    ...BROWSER_UNPREFIXED,
  };

  it("takes no key without the prefix but a page's own, each named with why", () => {
    const seen = new Set<string>();
    for (const platform of PLATFORMS) {
      for (const binding of defaultBindings(platform)) {
        if (binding.keys[0] === "<D-q>") continue;
        const row = `${binding.place} ${printKeys(binding.keys)} ${binding.command}`;
        expect(
          PAGE_REGIONS.has(binding.place),
          `${row}: a key without the prefix outside a page's own region is a key some page loses`,
        ).toBe(true);
        expect(
          UNPREFIXED[row],
          `${row}: not the page's own? put it after <D-q>; if it is, say why in UNPREFIXED`,
        ).toBeDefined();
        seen.add(row);
      }
    }
    // No reason outlives its key (on one platform or another).
    expect([...seen].sort()).toEqual(Object.keys(UNPREFIXED).sort());
  });

  it("walks Back and Forward only after the prefix", () => {
    expect(commandById("navigate_back")?.defaultKeys).toEqual(["<D-q>,"]);
    expect(commandById("navigate_forward")?.defaultKeys).toEqual(["<D-q>."]);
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
