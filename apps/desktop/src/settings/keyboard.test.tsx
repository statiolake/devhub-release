// @vitest-environment jsdom

/**
 * The Keyboard screen.
 *
 * What is asserted is that the screen is *the registry*: a row per command,
 * with the keys the resolver says are in effect. Nothing here is a second
 * table, so a command added to DevHub appears here and one that is not in the
 * registry cannot be bound at all.
 *
 * And that a save writes the person's entries over the defaults. A file that
 * stated the whole table would delete whatever DevHub adds next — the bug
 * `agent_actions` had to be reshaped to fix — so an unbind is an entry with
 * `command = ""` rather than an absence.
 */

import { displayKeys } from "../model/keyNotation";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { COMMANDS } from "../model/commands";
import type { KeybindingSpec } from "../model/keybindings";
import { SettingsApp } from "./SettingsApp";
import { testClient, testConfig, TEST_SAVE_DELAY_MS } from "./testHarness";

afterEach(cleanup);

/** One of the person's entries in `global`. */
function bind(keys: string, command: string): KeybindingSpec {
  return { keys, in: ["global"], command, args: [] };
}

async function open(keybindings: readonly KeybindingSpec[] = []) {
  const harness = testClient(testConfig({ keybindings }));
  render(
    <SettingsApp client={harness.client} saveDelayMs={TEST_SAVE_DELAY_MS} />,
  );
  fireEvent.click(await screen.findByRole("tab", { name: "キーボード" }));
  return harness;
}

/**
 * The recorder button for one command, by the command's own label.
 *
 * By the label it carries rather than by role: a role query computes the role
 * and accessible name of every element on the screen, a row per command, and
 * took 0.4 s a call on a loaded machine, so the cases that ask for a few
 * recorders spent most of a case's 5 s on the lookups alone.
 */
function recorder(label: string): HTMLElement {
  return screen.getByLabelText(`${label} のキーを変更`, {
    selector: "button",
  });
}

describe("the keyboard screen", () => {
  // The screen drawn once before the cases, for as long as that takes. The
  // first draw in a worker is the code's first run (React's, the screen's,
  // the queries'), several times a later one's, and on a loaded machine it
  // took the first case past its 5 s alone (7.6 s, the others 2 s).
  beforeAll(async () => {
    await open();
    await screen.findByText("次のワークスペース");
    cleanup();
  }, 60_000);

  it("lists every command in the registry, and nothing else", async () => {
    await open();
    await screen.findByText("次のワークスペース");
    // The recorders read once, and by their labels (`recorder`).
    const recorders = screen
      .getAllByLabelText(/ のキーを変更$/, { selector: "button" })
      .map((button) => button.getAttribute("aria-label") ?? button.textContent);
    expect([...recorders].sort()).toEqual(
      COMMANDS.map((command) => `${command.label} のキーを変更`).sort(),
    );
  });

  it("shows the keys that are actually in effect, not the shipped ones", async () => {
    // `g` moved to `next_tab`, so the tab picker has nothing left and says so.
    await open([bind("<D-q>g", "next_tab")]);
    await screen.findByText("次のタブ、またはサイドバーの次の行");
    expect(recorder("次のタブ、またはサイドバーの次の行")).toHaveTextContent(
      displayKeys("⌘N"),
    );
    expect(recorder("次のタブ、またはサイドバーの次の行")).toHaveTextContent(
      "g",
    );
    expect(
      recorder("ワークスペースまたはエージェントに移動…"),
    ).toHaveTextContent("未割り当て");
  });

  it("shows the character the key produces", async () => {
    await open();
    await screen.findByText("DevHub の設定…");
    // The stroke *is* `<`. Writing `Shift+,` would be naming a US keyboard's
    // way of making it, which is not what a JIS one does with the same binding.
    expect(recorder("DevHub の設定…")).toHaveTextContent("<");
    expect(recorder("前のエージェント")).toHaveTextContent("[");
    expect(recorder("前の未読エージェント")).toHaveTextContent("{");
    expect(recorder("キーボードショートカット")).toHaveTextContent("?");
  });

  /** The entry the last save gave `command` in `global`, by its keys. */
  function savedFor(
    harness: Awaited<ReturnType<typeof open>>,
    keys: string,
  ): string | undefined {
    return harness.saves
      .at(-1)
      ?.keybindings.find(
        (one) => one.keys === keys && one.in.includes("global"),
      )?.command;
  }

  /** Record `<D-q>` then `key` on a recorder, and confirm with Return. */
  function recordAfterPrefix(
    button: HTMLElement,
    key: {
      readonly key: string;
      readonly code: string;
      readonly shiftKey?: boolean;
    },
  ) {
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: "q", code: "KeyQ", metaKey: true });
    fireEvent.keyDown(button, key);
    fireEvent.keyDown(button, { key: "Enter", code: "Enter" });
  }

  // The same character from the two keys that make it: `}` is Shift and
  // `BracketRight` on a US keyboard and Shift and `Backslash` on a JIS one.
  // Both record the same binding, which is the whole point. A case each.
  it.each(["BracketRight", "Backslash"])(
    "records the character a keypress produced, not where the key sits (%s)",
    async (code) => {
      const harness = await open();
      await screen.findByText("次のタブ、またはサイドバーの次の行");
      recordAfterPrefix(recorder("次のタブ、またはサイドバーの次の行"), {
        key: "}",
        code,
        shiftKey: true,
      });
      await waitFor(() => {
        expect(savedFor(harness, "<D-q>}"), code).toBe("next_tab");
      });
      // Its shipped keys are taken away by entries, not by absence.
      expect(savedFor(harness, "<D-q><D-n>")).toBe("");
    },
  );

  it("says which command a recorded key is being taken from", async () => {
    const harness = await open();
    await screen.findByText("次のタブ、またはサイドバーの次の行");
    // `f` is the workspace picker's. Taking it is allowed; being told is the
    // point, and being told *before* the save is what makes it useful.
    recordAfterPrefix(recorder("次のタブ、またはサイドバーの次の行"), {
      key: "f",
      code: "KeyF",
    });
    expect(
      await screen.findByText(/に割り当てられていました/u),
    ).toHaveTextContent("ワークスペースを追加…");
    await waitFor(() => {
      expect(savedFor(harness, "<D-q>f")).toBe("next_tab");
    });
  });

  it("ignores a modifier pressed on its own while recording", async () => {
    // The same rule main's layer follows: `Shift` is not a key.
    const harness = await open();
    await screen.findByText("次のタブ、またはサイドバーの次の行");
    const button = recorder("次のタブ、またはサイドバーの次の行");
    fireEvent.click(button);
    fireEvent.keyDown(button, {
      key: "Shift",
      code: "ShiftLeft",
      shiftKey: true,
    });
    expect(harness.saves).toHaveLength(0);
    expect(button).toHaveTextContent("キーを押して Return…");
  });

  it("abandons a recording on Escape, saving nothing", async () => {
    const harness = await open();
    await screen.findByText("次のタブ、またはサイドバーの次の行");
    const button = recorder("次のタブ、またはサイドバーの次の行");
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: "x", code: "KeyX" });
    fireEvent.keyDown(button, { key: "Escape", code: "Escape" });
    expect(harness.saves).toHaveLength(0);
  });

  it("unbinds a shipped key by an entry that removes it, never as an absence", async () => {
    const harness = await open();
    await screen.findByText("ワークスペースを追加…");
    fireEvent.click(
      screen.getAllByText("割り当て解除", { selector: "button" })[
        COMMANDS.findIndex((command) => command.id === "add_workspace")
      ],
    );
    await waitFor(() => {
      expect(savedFor(harness, "<D-q>f")).toBe("");
    });
  });

  it("puts a row back by taking everything it said out of the table", async () => {
    const harness = await open([
      bind("<D-q>f", ""),
      bind("<D-q>g", "add_workspace"),
    ]);
    await screen.findByText("ワークスペースを追加…");
    expect(recorder("ワークスペースを追加…")).toHaveTextContent("g");
    fireEvent.click(
      screen.getAllByText("リセット", { selector: "button" })[
        COMMANDS.findIndex((command) => command.id === "add_workspace")
      ],
    );
    await waitFor(() => {
      expect(harness.saves.length).toBeGreaterThan(0);
    });
    expect(savedFor(harness, "<D-q>f")).toBeUndefined();
    expect(savedFor(harness, "<D-q>g")).toBeUndefined();
  });

  it("shows a table's problems rather than leaving a key silently dead", async () => {
    await open([bind("<D-q><Ecs>", "next_tab"), bind("<D-q>h", "teleport")]);
    expect(
      await screen.findByText(/keybindings\[0\]\.keys/u),
    ).toBeInTheDocument();
    expect(screen.getByText(/keybindings\[1\]\.command/u)).toBeInTheDocument();
  });
});
