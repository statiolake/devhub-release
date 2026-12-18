// @vitest-environment jsdom

/**
 * The document's focus rules: main places the keyboard on a region, the
 * focus lands there — on the element the person last had there, else the
 * region's home — and a region never takes the focus from another.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  KeyboardCheckWire,
  KeyboardPlacementWire,
} from "../../ipc/contract";
import type { ChildIdentity } from "../../model/windowLayout";
import {
  browserPageFocused,
  browserPageShown,
  homeShown,
  installKeyboard,
  mayTakeFocus,
  place,
  regionShown,
  registerRegion,
  resetKeyboardForTests,
  setBrowserPages,
  SETTLE_MS,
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

const terminal288: ChildIdentity = {
  kind: "page",
  workspaceId: "w",
  of: "terminal",
  page: "9",
  pane: "9",
};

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
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: () => undefined,
      contentFocused: () => undefined,
      keyboardLanded: () => undefined,
      keyboardChecked: () => undefined,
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
    element.hidden = false;
    regionShown(element);
    expect(document.activeElement).toBe(editorInput);
  });

  it("completes a placement that found its region bare when the region comes on screen (#288)", () => {
    const home = input(true);
    const { element } = regionOf(terminal288, home);
    element.hidden = true;
    place(at(terminal288));
    // Its input not drawn: the region element itself took the focus.
    expect(document.activeElement).toBe(element);
    element.hidden = false;
    regionShown(element);
    expect(document.activeElement).toBe(home);
  });

  it("completes a placement that found its region bare when its input is drawn (#288)", async () => {
    // A pane laid out before its page is drawn: its region is there, its
    // terminal's input comes a commit later.
    const { element } = regionOf(terminal288);
    place(at(terminal288));
    expect(document.activeElement).toBe(element);
    const home = input(true);
    element.append(home);
    homeShown(home);
    await Promise.resolve();
    expect(document.activeElement).toBe(home);
  });

  it("an input drawn in a region the keyboard is not placed on takes nothing", () => {
    const placed = input(true);
    regionOf({ kind: "sidebar" }, placed);
    place(at({ kind: "sidebar" }));
    const { element } = regionOf(terminal288);
    const home = input(true);
    element.append(home);
    homeShown(home);
    expect(document.activeElement).toBe(placed);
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
    pane: "p1",
  };
  /**
   * The pane (a tab of its strip, its address) and its page, a view of
   * main's over the document: asked for the keys, it takes them when main
   * says (`browserPageFocused`).
   */
  function pane() {
    const strip = document.createElement("button");
    const address = document.createElement("input");
    const { element } = regionOf(tab, strip, address);
    const page = { on: false, asked: 0 };
    setBrowserPages((workspaceId, id) =>
      workspaceId === "w1" && id === 7
        ? {
            key: "w1\n7",
            shown: () => page.on,
            focus: () => {
              page.asked += 1;
            },
          }
        : undefined,
    );
    return { element, strip, address, page };
  }

  it("lands in the page, from wherever in the pane the keys were, and leaves an address being typed in", () => {
    const { strip, address, page } = pane();
    page.on = true;
    strip.focus();
    place(at(tab));
    expect(page.asked).toBe(1);
    browserPageFocused({ workspaceId: "w1", tab: 7 });
    // Held: placed again, it is not asked again.
    place(at(tab));
    expect(page.asked).toBe(1);
    address.focus();
    place(at(tab));
    expect(document.activeElement).toBe(address);
    expect(page.asked).toBe(1);
  });

  it("lands in the address of a blank tab, which its pane names the keys' home", () => {
    const { strip, address, page } = pane();
    page.on = true;
    address.dataset["focusHome"] = "";
    strip.focus();
    place(at(tab));
    expect(document.activeElement).toBe(address);
    expect(page.asked).toBe(0);
  });

  it("lands on the pane while its page is not on screen, and in the page as it comes", () => {
    const { element, page } = pane();
    place(at(tab));
    expect(document.activeElement).toBe(element);
    // Another tab's page coming is not this pane's.
    browserPageShown("w1", 8);
    expect(page.asked).toBe(0);
    page.on = true;
    browserPageShown("w1", 7);
    expect(page.asked).toBe(1);
  });

  it("a page coming on screen never takes the keys from another region", () => {
    const { page } = pane();
    const composer = input(true);
    regionOf({ kind: "conversations" }, composer);
    place(at(tab));
    // The person went to the conversation meanwhile.
    composer.focus();
    page.on = true;
    browserPageShown("w1", 7);
    expect(document.activeElement).toBe(composer);
    expect(page.asked).toBe(0);
  });

  it("a page asked for that takes the keys after they were placed elsewhere gives them where the keyboard is", () => {
    const { page } = pane();
    const composer = input(true);
    regionOf({ kind: "conversations" }, composer);
    page.on = true;
    place(at(tab));
    expect(page.asked).toBe(1);
    place(at({ kind: "conversations" }));
    expect(document.activeElement).toBe(composer);
    composer.blur();
    // Main puts the keys in the page only now.
    browserPageFocused({ workspaceId: "w1", tab: 7 });
    expect(document.activeElement).toBe(composer);
  });
});

describe("the keys between a browser page and the document", () => {
  const tab: ChildIdentity = {
    kind: "page",
    workspaceId: "w1",
    of: "browser",
    page: "7",
    pane: "p1",
  };

  /**
   * A document without the window's keys (a page's view has them) gets no
   * `focusin` for what it focuses: stopped here before the document hears
   * it, as Chromium defers it.
   */
  function unfocusedDocument(): () => void {
    const swallow = (event: Event) => {
      event.stopImmediatePropagation();
    };
    window.addEventListener("focusin", swallow, true);
    return () => {
      window.removeEventListener("focusin", swallow, true);
    };
  }

  it("the document focusing its own element takes the keys from the page, with no focus event; its bare pane gives them back", () => {
    const took = vi.fn();
    const line = input();
    document.body.append(line);
    const { element } = regionOf(tab);
    const page = { asked: 0 };
    setBrowserPages((workspaceId, id) =>
      workspaceId === "w1" && id === 7
        ? {
            key: "w1\n7",
            shown: () => true,
            focus: () => {
              page.asked += 1;
            },
          }
        : undefined,
    );
    installKeyboard({
      onPlaceKeyboard: () => () => undefined,
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: took,
      contentFocused: () => undefined,
      keyboardLanded: () => undefined,
      keyboardChecked: () => undefined,
    });
    place(at(tab));
    expect(page.asked).toBe(1);
    browserPageFocused({ workspaceId: "w1", tab: 7 });
    const restore = unfocusedDocument();
    // The command line opened from the page.
    line.focus();
    restore();
    expect(took).toHaveBeenCalledTimes(1);
    // Closed: what had the keys, the pane's bare region, has them again,
    // and that is its page.
    element.focus();
    expect(page.asked).toBe(2);
  });

  it("a page pressed takes the document's focus to its bare pane, so what had the keys before is the page", () => {
    const took = vi.fn();
    const row = document.createElement("button");
    regionOf({ kind: "sidebar" }, row);
    const { element } = regionOf(tab);
    const page = { asked: 0 };
    setBrowserPages((workspaceId, id) =>
      workspaceId === "w1" && id === 7
        ? {
            key: "w1\n7",
            shown: () => true,
            focus: () => {
              page.asked += 1;
            },
          }
        : undefined,
    );
    installKeyboard({
      onPlaceKeyboard: () => () => undefined,
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: took,
      contentFocused: () => undefined,
      keyboardLanded: () => undefined,
      keyboardChecked: () => undefined,
    });
    place(at({ kind: "sidebar" }));
    row.focus();
    const restore = unfocusedDocument();
    // The person presses the page: main says it holds the keys, and
    // places the keyboard on its pane.
    browserPageFocused({ workspaceId: "w1", tab: 7 });
    place(at(tab));
    expect(document.activeElement).toBe(element);
    expect(took).not.toHaveBeenCalled();
    expect(page.asked).toBe(0);
    // The command line opened from the page keeps what had the keys, and
    // gives it them back as it closes: the page, not the Sidebar's row.
    const had = document.activeElement;
    const line = input();
    document.body.append(line);
    line.focus();
    expect(took).toHaveBeenCalledTimes(1);
    (had as HTMLElement).focus();
    restore();
    expect(page.asked).toBe(1);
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
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: () => undefined,
      contentFocused: told,
      keyboardLanded: () => undefined,
      keyboardChecked: () => undefined,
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
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: () => undefined,
      contentFocused: told,
      keyboardLanded: () => undefined,
      keyboardChecked: () => undefined,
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
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: () => undefined,
      contentFocused: () => undefined,
      keyboardLanded: () => undefined,
      keyboardChecked: () => undefined,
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
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: () => undefined,
      contentFocused: () => undefined,
      keyboardLanded: (sequence) => landed.push(sequence),
      keyboardChecked: () => undefined,
    });
    const pane: ChildIdentity = {
      kind: "page",
      workspaceId: "w",
      of: "terminal",
      page: "9",
      pane: "9",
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

describe("a landed placement, checked once settled (#288)", () => {
  const terminal: ChildIdentity = {
    kind: "page",
    workspaceId: "w",
    of: "terminal",
    page: "3",
    pane: "3",
  };

  function watched() {
    const checks: KeyboardCheckWire[] = [];
    installKeyboard({
      onPlaceKeyboard: () => () => undefined,
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: () => undefined,
      contentFocused: () => undefined,
      keyboardLanded: () => undefined,
      keyboardChecked: (check) => checks.push(check),
    });
    return checks;
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("says nothing when the focus stays on the pane's input", () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const checks = watched();
    const home = input(true);
    regionOf(terminal, home);
    place(at(terminal, 1));
    vi.advanceTimersByTime(SETTLE_MS);
    expect(document.activeElement).toBe(home);
    expect(checks).toEqual([]);
  });

  it("says a miss once, never places it again behind the person's back, and says when it holds", () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const checks = watched();
    const home = input(true);
    regionOf(terminal, home);
    const elsewhere = input();
    regionOf({ kind: "sidebar" }, elsewhere);
    place(at(terminal, 2));
    elsewhere.focus();
    vi.advanceTimersByTime(SETTLE_MS * 4);
    expect(checks).toEqual([
      expect.objectContaining({
        kind: "missed",
        sequence: 2,
        active: "textarea in sidebar",
        documentFocused: true,
        home: expect.stringMatching(/^textarea in page:/) as unknown,
      }),
    ]);
    // Not placed again by itself: the person is told, 「もう一度」 is theirs.
    expect(document.activeElement).toBe(elsewhere);
    place(at(terminal, 2));
    vi.advanceTimersByTime(SETTLE_MS);
    expect(checks.at(-1)).toEqual({ kind: "held" });
  });

  it("leaves the focus to the person who pressed the pointer since", () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const checks = watched();
    regionOf(terminal, input(true));
    const elsewhere = input();
    regionOf({ kind: "sidebar" }, elsewhere);
    place(at(terminal, 4));
    elsewhere.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    elsewhere.focus();
    vi.advanceTimersByTime(SETTLE_MS);
    expect(checks).toEqual([]);
    expect(document.activeElement).toBe(elsewhere);
  });

  it("waits for the window's focus before checking", () => {
    vi.useFakeTimers();
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const checks = watched();
    regionOf(terminal, input(true));
    const elsewhere = input();
    regionOf({ kind: "sidebar" }, elsewhere);
    place(at(terminal, 5));
    elsewhere.focus();
    vi.advanceTimersByTime(SETTLE_MS * 4);
    expect(checks).toEqual([]);
    focused.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(SETTLE_MS);
    expect(checks).toEqual([expect.objectContaining({ kind: "missed" })]);
  });

  it("checks only the newest placement", () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const checks = watched();
    regionOf(terminal, input(true));
    const row = input(true);
    regionOf({ kind: "sidebar" }, row);
    place(at(terminal, 6));
    place(at({ kind: "sidebar" }, 7));
    vi.advanceTimersByTime(SETTLE_MS);
    expect(document.activeElement).toBe(row);
    expect(checks).toEqual([]);
  });
});
