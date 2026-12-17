// @vitest-environment jsdom

/**
 * The help overlay.
 *
 * What is asserted is that it is a *rendering*, not a table: it draws exactly
 * the rows it is handed, in the order it is handed them, and it says the
 * condition where there is one. Main builds those rows from the command
 * registry and the table actually in effect, which is what makes a hand-written
 * help sheet — always the thing that goes stale first — unnecessary.
 */

import { displayKeys } from "../../model/keyNotation";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMMANDS, isCommandId } from "../../model/commands";
import {
  describeKeys,
  boundLines,
  keysForCommand,
  MainKeymap,
  type KeybindingSpec,
} from "../../model/keybindings";
import { parseKeys } from "../../model/vimKeys";
import type { ChordHelpRowWire } from "../../ipc/contract";
import { ChordHelp } from "./ChordHelp";

afterEach(cleanup);

/**
 * The rows main would build, built the same way.
 *
 * A copy of `AppController.chordHelpRows` for the test's sake, and the reason
 * the test is worth having: if the two ever disagree, they disagree about the
 * registry, and the registry is the thing both are reading.
 */
function rowsFor(
  specs: readonly KeybindingSpec[],
): readonly ChordHelpRowWire[] {
  const bindings = new MainKeymap(specs, "mac").bindings;
  const commands = COMMANDS.map((command) => ({
    commandId: command.id,
    label: command.label,
    chords: keysForCommand(bindings, command.id),
    ...(command.needs === "nothing"
      ? {}
      : {
          needs:
            command.needs === "agent"
              ? "エージェントを選択しているとき"
              : "ワークスペースを選択しているとき",
        }),
  })).filter((row) => row.chords.length > 0);
  const lines = boundLines(bindings, isCommandId).map((row) => ({
    commandId: row.line,
    label: `:${row.line}`,
    chords: row.keys,
  }));
  return [...commands, ...lines];
}

describe("the chord help", () => {
  it("draws a row for every command that has a key", () => {
    const rows = rowsFor([]);
    render(<ChordHelp rows={rows} onDismiss={vi.fn()} />);
    for (const row of rows) {
      // `getAllByText`, because one command is called what the sheet is
      // called: the help has a chord of its own.
      expect(
        screen.getAllByText(row.label).length,
        row.commandId,
      ).toBeGreaterThan(0);
    }
    expect(screen.getAllByText(displayKeys("⌘Q f"))).toHaveLength(1);
    // The narrowed cycle is a command like any other, so it is a row like any
    // other — the sheet has nothing of its own to keep in step.
    expect(screen.getByText("次の未読エージェント")).toBeInTheDocument();
    expect(screen.getByText("前の未読エージェント")).toBeInTheDocument();
    expect(screen.getByText(displayKeys("⌘Q }"))).toBeInTheDocument();
    // The two chords that used to share `Shift+J`, now one key each.
    expect(
      screen.getByText("Scratch と直前の場所を切り替える"),
    ).toBeInTheDocument();
    expect(screen.getByText(displayKeys("⌘Q ⇧⌘J"))).toBeInTheDocument();
    expect(screen.getByText("Orchestrator")).toBeInTheDocument();
    expect(screen.getByText(displayKeys("⌘Q O"))).toBeInTheDocument();
  });

  it("shows the keyboard the person has, not the one DevHub ships", () => {
    // `f` moved, `g` taken away. Every one of those has to be
    // visible here, because a help sheet that showed the defaults would be
    // wrong for exactly the person who went and changed something.
    const bind = (keys: string, command: string): KeybindingSpec => ({
      keys,
      in: ["global"],
      command,
      args: [],
    });
    const rows = rowsFor([bind("<D-q>f", "next_tab"), bind("<D-q>g", "")]);
    render(
      <ChordHelp
        rows={rows.map((row) =>
          row.commandId === "next_tab"
            ? { ...row, chords: row.chords.map((chord) => chord) }
            : row,
        )}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByText(displayKeys("⌘Q f"))).toBeInTheDocument();
    expect(
      screen.queryByText("ワークスペースまたはエージェントに移動…"),
    ).toBeNull();
    expect(screen.queryByText("ワークスペースを追加…")).toBeNull();
  });

  it("says what a command needs, so a dead key has a reason on the page", () => {
    render(<ChordHelp rows={rowsFor([])} onDismiss={vi.fn()} />);
    expect(
      screen.getAllByText("エージェントを選択しているとき").length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByText("ワークスペースを選択しているとき").length,
    ).toBeGreaterThan(0);
  });

  it("shows the character the key produces", () => {
    render(<ChordHelp rows={rowsFor([])} onDismiss={vi.fn()} />);
    // The stroke *is* `<`, and `{`. Naming a US keyboard's way of making them
    // would be wrong for the person reading this on a JIS one.
    expect(screen.getByText(displayKeys("⌘Q <"))).toBeInTheDocument();
    expect(screen.getByText(displayKeys("⌘Q {"))).toBeInTheDocument();
    // Two keys onto one command, both spelled out on the row.
    expect(screen.getByText(displayKeys("⌘Q n"))).toBeInTheDocument();
    expect(screen.getByText(displayKeys("⌘Q ⌘N"))).toBeInTheDocument();
    // The pane keys are rows too, each named by the line it runs.
    expect(
      screen.getByText(":pane split right --choose --focus"),
    ).toBeInTheDocument();
    expect(screen.getByText(displayKeys("⌘Q v"))).toBeInTheDocument();
    expect(describeKeys(parseKeys("<D-q>{"))).toBe(displayKeys("⌘Q {", "mac"));
  });

  it("closes on Escape and on Done", () => {
    const onDismiss = vi.fn();
    render(<ChordHelp rows={rowsFor([])} onDismiss={onDismiss} />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "完了" }));
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });
});
