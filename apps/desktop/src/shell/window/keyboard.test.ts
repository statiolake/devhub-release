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
  browserPageShown,
  installKeyboard,
  mayTakeFocus,
  place,
  regionShown,
  registerRegion,
  resetKeyboardForTests,
  setBrowserPages,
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

const at = (identity: ChildIdentity, sequence = 0): KeyboardPlacementWire => ({
  identity,
  sequence,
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
      keyboardLanded: () => undefined,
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
    const composer = input(true);
    regionOf({ kind: "conversations" }, composer);
    place(at({ kind: "conversations" }));
    expect(document.activeElement).toBe(composer);
    const editorInput = input(true);
    const { element } = regionOf(
      { kind: "editor", workspaceId: "w" },
      editorInput,
    );
    element.hidden = true;
    place(at({ kind: "editor", workspaceId: "w" }));
    // Hidden: the home is not drawn, the region itself took it.
    expect(document.activeElement).not.toBe(editorInput);
    composer.focus();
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

describe("the keyboard placed on a browser tab's pane (#216)", () => {
  const tab: ChildIdentity = {
    kind: "page",
    workspaceId: "w1",
    of: "browser",
    page: "7",
  };
  /** The pane (a tab of its strip, its address) and its page in the layer under the regions. */
  function pane() {
    const strip = document.createElement("button");
    const address = document.createElement("input");
    const { element } = regionOf(tab, strip, address);
    const page = document.createElement("webview");
    page.tabIndex = 0;
    page.setAttribute("data-hidden", "");
    document.body.append(page);
    setBrowserPages((workspaceId, id) =>
      workspaceId === "w1" && id === 7 ? page : undefined,
    );
    return { element, strip, address, page };
  }

  it("lands in the page, from wherever in the pane the keys were, and leaves an address being typed in", () => {
    const { strip, address, page } = pane();
    page.removeAttribute("data-hidden");
    strip.focus();
    place(at(tab));
    expect(document.activeElement).toBe(page);
    address.focus();
    place(at(tab));
    expect(document.activeElement).toBe(address);
  });

  it("lands in the address of a blank tab, which its pane names the keys' home", () => {
    const { strip, address, page } = pane();
    page.removeAttribute("data-hidden");
    address.dataset["focusHome"] = "";
    strip.focus();
    place(at(tab));
    expect(document.activeElement).toBe(address);
  });

  it("lands on the pane while its page is not on screen, and in the page as it comes", () => {
    const { element, page } = pane();
    place(at(tab));
    expect(document.activeElement).toBe(element);
    // Another tab's page coming is not this pane's.
    browserPageShown("w1", 8);
    expect(document.activeElement).toBe(element);
    page.removeAttribute("data-hidden");
    browserPageShown("w1", 7);
    expect(document.activeElement).toBe(page);
  });

  it("a page coming on screen never takes the keys from another region", () => {
    const { page } = pane();
    const composer = input(true);
    regionOf({ kind: "conversations" }, composer);
    place(at(tab));
    // The person went to the conversation meanwhile.
    composer.focus();
    page.removeAttribute("data-hidden");
    browserPageShown("w1", 7);
    expect(document.activeElement).toBe(composer);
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
      keyboardLanded: () => undefined,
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
      keyboardLanded: () => undefined,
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
      keyboardLanded: () => undefined,
    });
    place(at({ kind: "conversations" }));
    row.focus();
    row.dispatchEvent(new Event("pointerup", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.activeElement).toBe(composer);
  });
});

describe("a placement landing", () => {
  it("is said to main once the focus is in its region, as that comes", () => {
    const landed: number[] = [];
    installKeyboard({
      onPlaceKeyboard: () => () => undefined,
      contentFocused: () => undefined,
      keyboardLanded: (sequence) => landed.push(sequence),
    });
    const pane: ChildIdentity = {
      kind: "page",
      workspaceId: "w",
      of: "terminal",
      page: "9",
    };
    place(at(pane, 4));
    // Its region is not drawn yet: the keys go on waiting in main.
    expect(landed).toEqual([]);
    const element = document.createElement("div");
    document.body.append(element);
    registerRegion(pane, element);
    return Promise.resolve().then(() => {
      expect(landed).toEqual([4]);
      expect(document.activeElement).toBe(element);
      element.remove();
    });
  });
});
