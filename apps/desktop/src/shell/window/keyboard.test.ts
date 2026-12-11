// @vitest-environment jsdom

/**
 * The document's focus rules: main places the keyboard on a region, the
 * focus lands there — on the element the person last had there, else the
 * region's home — and a region never takes the focus from another.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { KeyboardPlacementWire } from "../../ipc/contract";
import type { ChildIdentity } from "../../model/windowLayout";
import {
  installKeyboard,
  mayTakeFocus,
  place,
  regionShown,
  registerRegion,
  resetKeyboardForTests,
} from "./keyboard";

beforeAll(() => {
  // jsdom draws nothing; a region's `hidden` attribute stands for not drawn.
  Element.prototype.checkVisibility = function (this: Element) {
    return this.closest("[hidden]") === null;
  };
});

afterEach(() => {
  resetKeyboardForTests();
  document.body.replaceChildren();
});

function regionOf(identity: ChildIdentity, ...inside: HTMLElement[]) {
  const element = document.createElement("div");
  element.append(...inside);
  document.body.append(element);
  const off = registerRegion(identity, element);
  return { element, off };
}

function input(home = false): HTMLTextAreaElement {
  const field = document.createElement("textarea");
  if (home) field.dataset["focusHome"] = "";
  return field;
}

const at = (identity: ChildIdentity): KeyboardPlacementWire => ({
  identity,
  onBoard: false,
});

describe("placing the keyboard", () => {
  it("lands on the region's home", () => {
    const composer = input(true);
    regionOf({ kind: "conversations" }, input(), composer);
    place(at({ kind: "conversations" }));
    expect(document.activeElement).toBe(composer);
  });

  it("lands on the element the person last had there", () => {
    const other = input();
    const home = input(true);
    regionOf({ kind: "conversations" }, other, home);
    const terminal = input(true);
    regionOf({ kind: "agents" }, terminal);
    installKeyboard({
      onPlaceKeyboard: () => () => undefined,
      contentFocused: () => undefined,
    });
    other.focus();
    place(at({ kind: "agents" }));
    expect(document.activeElement).toBe(terminal);
    place(at({ kind: "conversations" }));
    expect(document.activeElement).toBe(other);
  });

  it("lands on a region registered after the placement", async () => {
    place(at({ kind: "editor", workspaceId: "w" }));
    const field = input(true);
    regionOf({ kind: "editor", workspaceId: "w" }, field);
    await Promise.resolve();
    expect(document.activeElement).toBe(field);
  });

  it("lets a home hand the focus on within itself", () => {
    const page = document.createElement("div");
    page.tabIndex = -1;
    page.dataset["focusHome"] = "";
    const monaco = input();
    page.append(monaco);
    page.addEventListener("focus", () => {
      monaco.focus();
    });
    const { element } = regionOf({ kind: "editor", workspaceId: "w" }, page);
    place(at({ kind: "editor", workspaceId: "w" }));
    expect(document.activeElement).toBe(monaco);
    expect(element.contains(document.activeElement)).toBe(true);
  });

  it("lands when the placed region comes on screen", () => {
    const side = input(true);
    regionOf({ kind: "side", workspaceId: "w" }, side);
    place(at({ kind: "side", workspaceId: "w" }));
    expect(document.activeElement).toBe(side);
    const editorInput = input(true);
    const { element } = regionOf(
      { kind: "editor", workspaceId: "w" },
      editorInput,
    );
    element.hidden = true;
    place(at({ kind: "editor", workspaceId: "w" }));
    // Hidden: the home is not drawn, the region itself took it.
    expect(document.activeElement).not.toBe(editorInput);
    side.focus();
    element.hidden = false;
    regionShown(element);
    expect(document.activeElement).toBe(editorInput);
  });

  it("does not move the focus within the region it is already in", () => {
    const first = input(true);
    const second = input();
    regionOf({ kind: "conversations" }, first, second);
    second.focus();
    place(at({ kind: "conversations" }));
    expect(document.activeElement).toBe(second);
  });
});

describe("an element taking the focus by itself", () => {
  it("may, in the placed region, when nothing holds the focus", () => {
    const mine = input();
    const theirs = input();
    regionOf({ kind: "conversations" }, mine);
    regionOf({ kind: "agents" }, theirs);
    place(at({ kind: "conversations" }));
    (document.activeElement as HTMLElement | null)?.blur();
    expect(mayTakeFocus(mine)).toBe(true);
    expect(mayTakeFocus(theirs)).toBe(false);
  });

  it("never takes it from another region", () => {
    const mine = input();
    const theirs = input();
    regionOf({ kind: "conversations" }, mine);
    regionOf({ kind: "agents" }, theirs);
    theirs.focus();
    expect(mayTakeFocus(mine)).toBe(false);
    expect(mayTakeFocus(theirs)).toBe(true);
  });

  it("may when drawn alone, with no window around it", () => {
    const field = input();
    document.body.append(field);
    expect(mayTakeFocus(field)).toBe(true);
  });
});

describe("what main is told", () => {
  it("tells each move between regions once", () => {
    const told = vi.fn();
    const a = input();
    const b = input();
    const a2 = input();
    regionOf({ kind: "conversations" }, a, a2);
    regionOf({ kind: "sidebar" }, b);
    installKeyboard({
      onPlaceKeyboard: () => () => undefined,
      contentFocused: told,
    });
    a.focus();
    a2.focus();
    b.focus();
    expect(told.mock.calls).toEqual([
      [{ region: { kind: "conversations" }, placed: false }],
      [{ region: { kind: "sidebar" }, placed: false }],
    ]);
  });

  it("marks the focus it placed as placed, not the person's", () => {
    const told = vi.fn();
    const composer = input(true);
    const row = document.createElement("button");
    regionOf({ kind: "conversations" }, composer);
    regionOf({ kind: "sidebar" }, row);
    installKeyboard({
      onPlaceKeyboard: () => () => undefined,
      contentFocused: told,
    });
    place(at({ kind: "conversations" }));
    row.focus();
    composer.focus();
    expect(told.mock.calls).toEqual([
      [{ region: { kind: "conversations" }, placed: true }],
      [{ region: { kind: "sidebar" }, placed: false }],
      [{ region: { kind: "conversations" }, placed: false }],
    ]);
  });

  it("gives the keyboard back after a click in the Sidebar", async () => {
    const composer = input(true);
    const row = document.createElement("button");
    regionOf({ kind: "conversations" }, composer);
    regionOf({ kind: "sidebar" }, row);
    installKeyboard({
      onPlaceKeyboard: () => () => undefined,
      contentFocused: () => undefined,
    });
    place(at({ kind: "conversations" }));
    row.focus();
    row.dispatchEvent(new Event("pointerup", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.activeElement).toBe(composer);
  });
});
