// @vitest-environment jsdom

/**
 * Which page's find the find commands are for, and what main is told of it:
 * the page in the region the keyboard is placed on, and no other.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardPlacementWire } from "../../ipc/window";
import {
  installPageKeyboard,
  registerRegion,
  resetKeyboardForTests,
} from "../window/keyboard";
import { installFinds, registerFind, type PageFind } from "./finds";

let place: (placement: KeyboardPlacementWire) => void;
let press: (act: "open" | "next" | "previous") => void;
const findHere = vi.fn();
let ends: (() => void)[] = [];

function page(id: string): HTMLElement {
  const element = document.createElement("div");
  document.body.append(element);
  ends.push(
    registerRegion(
      { kind: "page", workspaceId: "w", of: "terminal", page: id } as never,
      element,
    ),
  );
  return element;
}

const on = (id: string, sequence: number) =>
  place({
    identity: { kind: "page", workspaceId: "w", of: "terminal", page: id },
    sequence,
  } as never);

function find(element: HTMLElement, open = false): PageFind {
  return { element: () => element, open, act: vi.fn() };
}

beforeEach(() => {
  findHere.mockClear();
  ends = [
    installPageKeyboard({
      onPlaceKeyboard: (listener) => {
        place = listener;
        return () => undefined;
      },
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: () => undefined,
      contentFocused: () => undefined,
      keyboardLanded: () => undefined,
      keyboardChecked: () => undefined,
    }),
    installFinds({
      onFindInPage: (listener) => {
        press = listener;
        return () => undefined;
      },
      findHere,
    }),
  ];
});
afterEach(() => {
  for (const end of ends) end();
  resetKeyboardForTests();
  document.body.replaceChildren();
});

describe("the finds", () => {
  it("runs a find command on the page with the keyboard only", () => {
    const [a, b] = [find(page("a")), find(page("b"))];
    ends.push(registerFind(a), registerFind(b));
    on("a", 1);
    press("open");
    expect(a.act).toHaveBeenCalledWith("open");
    expect(b.act).not.toHaveBeenCalled();
    on("b", 2);
    press("next");
    expect(b.act).toHaveBeenCalledWith("next");
  });

  it("tells main what can be found where the keyboard is, as it changes", () => {
    const [a] = [page("a"), page("b")];
    expect(findHere).toHaveBeenLastCalledWith("none");
    on("a", 1);
    const closed = registerFind(find(a));
    expect(findHere).toHaveBeenLastCalledWith("closed");
    closed();
    ends.push(registerFind(find(a, true)));
    expect(findHere).toHaveBeenLastCalledWith("open");
    on("b", 2);
    expect(findHere).toHaveBeenLastCalledWith("none");
  });

  it("is the page's still while a sheet over it has the keyboard", () => {
    const a = find(page("a"));
    ends.push(registerFind(a));
    on("a", 1);
    place({ identity: { kind: "picker" }, sequence: 2 } as never);
    expect(findHere).toHaveBeenLastCalledWith("closed");
    press("open");
    expect(a.act).toHaveBeenCalledWith("open");
  });

  it("tells main of a page drawn after the keyboard was placed on it, its region last", () => {
    on("late", 1);
    const element = document.createElement("div");
    document.body.append(element);
    // A child's find is known before its pane's region is.
    ends.push(registerFind(find(element)));
    expect(findHere).toHaveBeenLastCalledWith("none");
    ends.push(
      registerRegion(
        {
          kind: "page",
          workspaceId: "w",
          of: "terminal",
          page: "late",
        } as never,
        element,
      ),
    );
    expect(findHere).toHaveBeenLastCalledWith("closed");
  });
});
