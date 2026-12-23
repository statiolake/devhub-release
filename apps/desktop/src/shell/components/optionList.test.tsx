// @vitest-environment jsdom

/**
 * What an input offers: which option a key goes to, and what the list draws
 * of the highlighted one. The keyboard is the input's; the pointer is the
 * list's, and a press on it leaves the keyboard where it was.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { OptionList, optionKey, type Option } from "./OptionList";

beforeAll(() => {
  // jsdom lays nothing out: the highlighted option is kept in sight as in
  // the window.
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

/** A key pressed in a field that names no list. */
const key = (name: string, held: KeyboardEventInit = {}) =>
  ({
    currentTarget: document.createElement("input"),
    nativeEvent: new KeyboardEvent("keydown", {
      key: name,
      code: /^[a-z]$/u.test(name) ? `Key${name.toUpperCase()}` : name,
      ...held,
    }),
  }) as unknown as ReactKeyboardEvent;

describe("what a key does to the list", () => {
  it("moves with the arrows and wraps at the ends", () => {
    expect(optionKey(key("ArrowDown"), 0, 3)).toEqual({ kind: "move", to: 1 });
    expect(optionKey(key("ArrowDown"), 2, 3)).toEqual({ kind: "move", to: 0 });
    expect(optionKey(key("ArrowUp"), 0, 3)).toEqual({ kind: "move", to: 2 });
    expect(optionKey(key("n", { ctrlKey: true }), 0, 3)).toEqual({
      kind: "move",
      to: 1,
    });
  });

  it("moves a page, stopping at the ends", () => {
    expect(optionKey(key("PageDown"), 0, 20)).toEqual({ kind: "move", to: 8 });
    expect(optionKey(key("PageDown"), 0, 3)).toEqual({ kind: "move", to: 2 });
    expect(optionKey(key("PageUp"), 1, 3)).toEqual({ kind: "move", to: 0 });
  });

  it("leaves an input method its keys", () => {
    for (const name of ["ArrowDown", "Enter", "Tab"])
      expect(optionKey(key(name, { isComposing: true }), 0, 3)).toBeUndefined();
  });

  it("leaves the field its own motions", () => {
    for (const own of [
      key("Home"),
      key("End"),
      key("ArrowDown", { shiftKey: true }),
      key("n"),
    ])
      expect(optionKey(own, 1, 3)).toBeUndefined();
  });

  it("takes the highlighted option with Tab or Return, and not with a modifier held", () => {
    expect(optionKey(key("Tab"), 1, 3)).toEqual({ kind: "take" });
    expect(optionKey(key("Enter"), 1, 3)).toEqual({ kind: "take" });
    expect(optionKey(key("Tab", { shiftKey: true }), 1, 3)).toBeUndefined();
    expect(optionKey(key("Enter", { metaKey: true }), 1, 3)).toBeUndefined();
  });

  it("goes to either end from none highlighted, which Tab and Return do not take", () => {
    expect(optionKey(key("ArrowDown"), -1, 3)).toEqual({ kind: "move", to: 0 });
    expect(optionKey(key("ArrowUp"), -1, 3)).toEqual({ kind: "move", to: 2 });
    expect(optionKey(key("Tab"), -1, 3)).toBeUndefined();
    expect(optionKey(key("Enter"), -1, 3)).toBeUndefined();
  });

  it("leaves every key alone when nothing is offered, and every other key always", () => {
    for (const name of ["ArrowDown", "ArrowUp", "Tab", "Enter"])
      expect(optionKey(key(name), 0, 0)).toBeUndefined();
    expect(optionKey(key("Escape"), 0, 3)).toBeUndefined();
    expect(optionKey(key("a"), 0, 3)).toBeUndefined();
  });
});

describe("the list", () => {
  const options: readonly Option[] = [
    { id: "a", name: "/review", hint: "[path]", description: "Read a change" },
    { id: "b", name: "/compact", description: "Summarize" },
    { id: "c", name: "/clear" },
  ];

  it("marks the highlighted option and says the rest of it under the list", () => {
    const { rerender } = render(
      <OptionList
        id="offers"
        label="コマンド"
        options={options}
        highlighted={0}
        onChoose={vi.fn()}
      />,
    );
    expect(screen.getByRole("listbox", { name: "コマンド" })).toHaveAttribute(
      "id",
      "offers",
    );
    const [first, second, third] = screen.getAllByRole("option");
    expect(first).toHaveAttribute("aria-selected", "true");
    expect(first).toHaveAccessibleDescription("Read a change");
    expect(second).toHaveAttribute("aria-selected", "false");
    expect(second).not.toHaveAccessibleDescription();
    // One with nothing more to say has nothing under the list.
    rerender(
      <OptionList
        id="offers"
        label="コマンド"
        options={options}
        highlighted={2}
        onChoose={vi.fn()}
      />,
    );
    expect(third).toHaveAttribute("aria-selected", "true");
    expect(document.getElementById("offers-detail")).toBeNull();
  });

  it("chooses the pressed option and keeps the keyboard in the input", () => {
    const onChoose = vi.fn();
    render(
      <OptionList
        id="offers"
        label="コマンド"
        options={options}
        highlighted={0}
        onChoose={onChoose}
      />,
    );
    const second = screen.getAllByRole("option")[1]!;
    // `false`: the press was taken, so the focus does not move to it.
    expect(fireEvent.mouseDown(second)).toBe(false);
    fireEvent.click(second);
    expect(onChoose).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("gives every option its second line where the options have one", () => {
    render(
      <OptionList
        id="servers"
        label="MCP サーバー"
        options={[{ id: "docs", name: "docs", subtitle: "接続済み · user" }]}
        highlighted={0}
        onChoose={vi.fn()}
      />,
    );
    const row = screen.getByRole("option");
    expect(row).toHaveAttribute("data-lines", "2");
    expect(row).toHaveTextContent("docs接続済み · user");
  });
});
