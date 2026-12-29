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

import { aKeybindingSpec } from "../model/keybindings.testKit";
import { displayKeys } from "../model/keyNotation";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { COMMANDS } from "../model/commands";
import type { KeybindingSpec } from "../model/keybindings";
import { PAGE_PLACES } from "../model/pagePlaces";
import { PANE_DEFAULT_KEYS, paneLineTitle } from "../model/paneCommands";
import { openSettings, testClient, testConfig } from "./settings.testKit";

afterEach(cleanup);

/** One of the person's entries in `global`. */
function bind(keys: string, command: string): KeybindingSpec {
  return aKeybindingSpec({ keys, in: ["global"], command });
}

async function open(keybindings: readonly KeybindingSpec[] = []) {
  const harness = testClient(testConfig({ keybindings }));
  await openSettings(harness.client, "キーボード");
  return harness;
}

/**
 * The recorder button for one command, by the command's own label.
 *
 * Read off the attribute it is named by. A query by role or by label works
 * the names out of every element on the screen, a row per command: 0.15 s a
 * call, and ten times that on a loaded machine, most of a case's 5 s.
 */
function recorder(label: string): HTMLElement {
  const found = recorders().filter(
    (one) => one.getAttribute("aria-label") === `${label} のキーを変更`,
  );
  expect(found, `recorders of ${label}`).toHaveLength(1);
  return found[0]!;
}

function recorders(): readonly HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      'button[aria-label$=" のキーを変更"]',
    ),
  ];
}

/** The button of the same row that says `words`. */
function besideRecorder(label: string, words: string): HTMLElement {
  return within(recorder(label).parentElement!).getByText(words, {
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

  it("lists every line of the table once, and nothing else", async () => {
    await open();
    await screen.findByText("次のワークスペース");
    expect(
      recorders()
        .map((button) => button.getAttribute("aria-label"))
        .sort(),
    ).toEqual(
      [
        ...COMMANDS.map((command) => command.title),
        ...PANE_DEFAULT_KEYS.map((one) => paneLineTitle(one.args) ?? ""),
        ...PAGE_PLACES.flatMap(({ commands }) =>
          commands.map((command) => command.title),
        ),
      ]
        .map((name) => `${name} のキーを変更`)
        .sort(),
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
      recorder("ワークスペース、タブ、エージェント、タスクに移動…"),
    ).toHaveTextContent("未割り当て");
  });

  it("groups the lines by the place they work in, by names the person knows", async () => {
    await open();
    await screen.findByText("ファイルツリー");
    for (const heading of [
      "どこでも",
      "ブラウザ",
      "ピッカー、ダイアログ",
      "入力欄",
    ])
      expect(screen.getByText(heading)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/pageHost|\(global\)/u);
  });

  it("records a pane's keys as it does a command's, for that line alone", async () => {
    const harness = await open();
    // Named by what it does, the line under it.
    await screen.findByText("ペーンのズームを切り替える");
    expect(screen.getByText(":pane zoom")).toBeInTheDocument();
    recordAfterPrefix(recorder("ペーンのズームを切り替える"), {
      key: "9",
      code: "Digit9",
    });
    await waitFor(() => {
      expect(harness.saves.at(-1)?.keybindings).toEqual([
        { keys: "<D-q>z", in: ["global"], command: "", args: [] },
        { keys: "<D-q>9", in: ["global"], command: "pane", args: ["zoom"] },
      ]);
    });
  });

  it("takes the first key where one is all there can be, Return too", async () => {
    const harness = await open();
    await screen.findByText("ピッカー、ダイアログ");
    const button = recorder("次の項目へ");
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: "Enter", code: "Enter" });
    await waitFor(() => {
      expect(harness.saves.at(-1)?.keybindings.at(-1)).toEqual({
        keys: "<CR>",
        in: ["picker"],
        command: "picker:down",
        args: [],
      });
    });
    expect(screen.getByText(/に割り当てられていました/u)).toHaveTextContent(
      "選んで決定",
    );
  });

  it("records Option with Return where it arrives, and says why not where Option types", async () => {
    const harness = await open();
    await screen.findByText("ピッカー、ダイアログ");
    const optionReturn = { key: "Enter", code: "Enter", altKey: true };
    const picker = recorder("次の項目へ");
    fireEvent.click(picker);
    fireEvent.keyDown(picker, optionReturn);
    await waitFor(() => {
      expect(harness.saves.at(-1)?.keybindings.at(-1)).toMatchObject({
        keys: "<M-CR>",
        command: "picker:down",
      });
    });
    const saves = harness.saves.length;
    for (const line of ["送信、保存", "次のタブ、またはサイドバーの次の行"]) {
      const button = recorder(line);
      fireEvent.click(button);
      fireEvent.keyDown(button, optionReturn);
      expect(screen.getByText(/は割り当てられません/u)).toHaveTextContent(
        displayKeys("⌥↩"),
      );
      fireEvent.keyDown(button, { key: "Escape", code: "Escape" });
      expect(screen.queryByText(/は割り当てられません/u)).toBeNull();
    }
    expect(harness.saves).toHaveLength(saves);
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
    // Held, the Return that began it does not end it, and a key is one key.
    const held = { repeat: true };
    fireEvent.keyDown(button, { key: "Enter", code: "Enter", ...held });
    fireEvent.keyDown(button, { key: "q", code: "KeyQ", metaKey: true });
    fireEvent.keyDown(button, key);
    fireEvent.keyDown(button, { ...key, ...held });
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

  it("says it of a pane's key too", async () => {
    const harness = await open();
    await screen.findByText("次のタブ、またはサイドバーの次の行");
    recordAfterPrefix(recorder("次のタブ、またはサイドバーの次の行"), {
      key: "z",
      code: "KeyZ",
    });
    expect(
      await screen.findByText(/に割り当てられていました/u),
    ).toHaveTextContent("「ペーンのズームを切り替える」");
    await waitFor(() => {
      expect(savedFor(harness, "<D-q>z")).toBe("next_tab");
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

  it("tells main while it records, whose layer would else take the prefix", async () => {
    const harness = await open();
    await screen.findByText("次のタブ、またはサイドバーの次の行");
    const button = recorder("次のタブ、またはサイドバーの次の行");
    fireEvent.click(button);
    expect(harness.recordings).toEqual([true]);
    fireEvent.keyDown(button, { key: "x", code: "KeyX" });
    fireEvent.keyDown(button, { key: "Enter", code: "Enter" });
    expect(harness.recordings).toEqual([true, false]);
    fireEvent.click(button);
    fireEvent.blur(button);
    expect(harness.recordings).toEqual([true, false, true, false]);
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
    fireEvent.click(besideRecorder("ワークスペースを追加…", "割り当て解除"));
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
    fireEvent.click(besideRecorder("ワークスペースを追加…", "リセット"));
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
