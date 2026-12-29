// @vitest-environment jsdom

/**
 * The key help: a source of the one picker. What is asserted is that it is
 * a *rendering* of the keys in effect, not a table; that it is grouped by
 * what one does, found by name or by key, worked by the picker's keys; and
 * that a row says what it waits for only where that is missing.
 */

import { aKeybindingSpec } from "../../model/keybindings.testKit";
import { displayKeys } from "../../model/keyNotation";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chordHelpRows } from "../../model/chordHelp";
import {
  describeKeys,
  MainKeymap,
  type KeybindingSpec,
} from "../../model/keybindings";
import { parseKeys } from "../../model/vimKeys";
import { ChordHelp } from "./ChordHelp";

afterEach(cleanup);

const ALL = { workspace: true, agent: true };

/** The rows main hands it, for the keys `specs` bind. */
const rowsFor = (specs: readonly KeybindingSpec[], selected = ALL) =>
  chordHelpRows(new MainKeymap(specs, "mac").bindings, selected);

const drawn = (
  rows = rowsFor([]),
  onDismiss: (chosen?: number) => void = vi.fn(),
) => {
  render(<ChordHelp rows={rows} onDismiss={onDismiss} />);
  return screen.getByRole("textbox");
};
const optionsNow = () => screen.getAllByRole("option");
const type = (query: string) =>
  fireEvent.change(screen.getByRole("textbox"), { target: { value: query } });

describe("the key help", () => {
  it("has a row for every command and line that has a key", () => {
    const rows = rowsFor([]);
    drawn(rows);
    expect(optionsNow().length).toBe(rows.length);
    expect(rows.map((row) => row.label)).toEqual(
      expect.arrayContaining([
        "次の未読エージェント",
        "Scratch と直前の場所を切り替える",
        "右に分ける…",
      ]),
    );
  });

  it("stands in groups, the panes and the tabs first, each group once", () => {
    const rows = rowsFor([]);
    const groups = rows
      .map((row) => row.group)
      .filter((group, at, all) => group !== all[at - 1]);
    expect(groups.slice(0, 3)).toEqual(["ペーン", "タブ", "ワークスペース"]);
    expect(new Set(groups).size).toBe(groups.length);
    drawn(rows);
    for (const group of groups)
      expect(
        screen.getByText(group, { selector: ".mac-list-heading" }),
      ).toBeInTheDocument();
    // What one types across groups is ranked across them.
    type("分ける");
    expect(document.querySelector(".mac-list-heading")).toBeNull();
  });

  it.each([
    ["split right --choose", "右に分ける…"],
    ["右に分ける", "右に分ける…"],
    ["next workspace", "次のワークスペース"],
  ])("finds by a name: %s", (query, label) => {
    drawn();
    type(query);
    expect(optionsNow()[0]).toHaveTextContent(label);
  });

  it("finds by the key", () => {
    drawn();
    type(displayKeys("⌘Q ⇧⌘J"));
    expect(optionsNow()[0]).toHaveTextContent(
      "Scratch と直前の場所を切り替える",
    );
  });

  it("is moved through by keys at once, and Return runs the row", () => {
    const onDismiss = vi.fn();
    const field = drawn(rowsFor([]), onDismiss);
    expect(field).toHaveFocus();
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(optionsNow()[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onDismiss).toHaveBeenCalledWith(1);
  });

  it("shows the keyboard the person has, not the one DevHub ships", () => {
    const bind = (keys: string, command: string): KeybindingSpec =>
      aKeybindingSpec({ keys, in: ["global"], command });
    const rows = rowsFor([bind("<D-q>f", "next_tab"), bind("<D-q>g", "")]);
    expect(
      rows.find((row) => row.command === "next_tab")?.chords,
    ).toContainEqual(parseKeys("<D-q>f"));
    expect(rows.some((row) => row.command === "open_tab_picker")).toBe(false);
  });

  it("says what a row waits for, only where that is missing", () => {
    const missing = rowsFor([], { workspace: true, agent: false });
    expect(new Set(missing.map((row) => row.needs))).toEqual(
      new Set([undefined, "エージェントを選択しているとき"]),
    );
    expect(rowsFor([]).every((row) => row.needs === undefined)).toBe(true);
  });

  it("shows the character the key produces, and every key of a row", () => {
    drawn();
    const caps = [...document.querySelectorAll("kbd")].map(
      (one) => one.textContent,
    );
    expect(caps).toEqual(
      expect.arrayContaining(
        ["⌘Q <", "⌘Q {", "⌘Q n", "⌘Q ⌘N", "⌘Q v"].map((one) =>
          displayKeys(one),
        ),
      ),
    );
    expect(describeKeys(parseKeys("<D-q>{"))).toBe(displayKeys("⌘Q {", "mac"));
  });

  it("names a line of the person's own by the line alone", () => {
    const rows = rowsFor([
      {
        keys: "<D-q>9",
        in: ["global"],
        command: "pane",
        args: ["split", "left", "--focus"],
      },
    ]);
    expect(
      rows.find((row) => row.label === ":pane split left --focus"),
    ).toMatchObject({ group: "ペーン", chords: [parseKeys("<D-q>9")] });
  });

  it("closes on Escape and runs nothing", () => {
    const onDismiss = vi.fn();
    fireEvent.keyDown(drawn(rowsFor([]), onDismiss), { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith();
  });
});
