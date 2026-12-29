// @vitest-environment jsdom

/**
 * The document's focus rules: main places the keyboard on a region, the
 * focus lands there — on the element the person last had there, else the
 * region's home — and a region never takes the focus from another.
 */

import { nextMoment } from "../../model/waiting.testKit";
import { aWorkspaceId, aPageId, aBrowserTabId } from "../../model/ids.testKit";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  KeyboardCheckWire,
  KeyboardPlacementWire,
} from "../../ipc/window";
import type { ChildIdentity } from "../../model/windowLayout";
import {
  arrivingKeyboard,
  browserPageFocused,
  browserPageShown,
  frameFocused,
  homeShown,
  installPageKeyboard,
  mayTakeFocus,
  place,
  placeAgain,
  regionShown,
  regionUnder,
  registerRegion,
  resetKeyboardForTests,
  setBrowserPages,
  FOCUS_SETTLE_MS,
} from "./keyboard";
import { floatLayer } from "./floats";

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

/** The document's focus is followed, and nobody is told of it. */
function followFocus(): void {
  installPageKeyboard({
    onPlaceKeyboard: () => () => undefined,
    onBrowserPageFocus: () => () => undefined,
    documentTookKeys: () => undefined,
    contentFocused: () => undefined,
    keyboardLanded: () => undefined,
    keyboardChecked: () => undefined,
  });
}

const terminal288: ChildIdentity = {
  kind: "page",
  workspaceId: aWorkspaceId("w"),
  of: "terminal",
  page: "9",
  pane: aPageId("9"),
};

/** A GUI Agent's conversation, at its pane. */
const conversation: ChildIdentity = {
  kind: "page",
  workspaceId: aWorkspaceId("w"),
  of: "agent",
  page: "a",
  pane: aPageId("p2"),
};

const at = (identity: ChildIdentity, sequence = 0): KeyboardPlacementWire => ({
  identity,
  sequence,
});

describe("placing the keyboard", () => {
  it("lands on the region's home", () => {
    const composer = input(true);
    regionOf(conversation, input(), composer);
    place(at(conversation));
    expect(document.activeElement).toBe(composer);
  });

  it("lands on the answer of a surface that has one, not on what was typed into under it", () => {
    const terminal = input(true);
    const { element } = regionOf(conversation, terminal);
    regionOf({ kind: "sidebar" }, input(true));
    place(at(conversation));
    expect(document.activeElement).toBe(terminal);
    place(at({ kind: "sidebar" }, 1));
    const answer = document.createElement("button");
    answer.dataset["focusHome"] = "answer";
    element.append(answer);
    place(at(conversation, 2));
    expect(document.activeElement).toBe(answer);
  });

  it("lands in the web frame a page's keys are, ahead of the page around it", () => {
    const page = document.createElement("div");
    page.tabIndex = 0;
    page.dataset["focusHome"] = "";
    const frame = document.createElement("iframe");
    page.append(frame);
    const other = conversation;
    regionOf(terminal288, page);
    regionOf(other, input(true));
    // Not loaded yet: the page has them.
    place(at(terminal288));
    expect(document.activeElement).toBe(page);
    place(at(other));
    frame.dataset["focusHome"] = "frame";
    place(at(terminal288));
    expect(document.activeElement).toBe(frame);
  });

  it("lands on the element the person last had there", () => {
    const other = input();
    const home = input(true);
    regionOf(conversation, other, home);
    const terminal = input(true);
    regionOf({ kind: "agents" }, terminal);
    followFocus();
    other.focus();
    place(at({ kind: "agents" }));
    expect(document.activeElement).toBe(terminal);
    place(at(conversation));
    expect(document.activeElement).toBe(other);
  });

  it("lands on a region registered after the placement", async () => {
    place(at({ kind: "editor", workspaceId: aWorkspaceId("w") }));
    const field = input(true);
    regionOf({ kind: "editor", workspaceId: aWorkspaceId("w") }, field);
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
    const { element } = regionOf(
      { kind: "editor", workspaceId: aWorkspaceId("w") },
      page,
    );
    place(at({ kind: "editor", workspaceId: aWorkspaceId("w") }));
    expect(document.activeElement).toBe(monaco);
    expect(element.contains(document.activeElement)).toBe(true);
  });

  it("lands when the placed region comes on screen", () => {
    const composer = input(true);
    regionOf(conversation, composer);
    place(at(conversation));
    expect(document.activeElement).toBe(composer);
    const editorInput = input(true);
    const { element } = regionOf(
      { kind: "editor", workspaceId: aWorkspaceId("w") },
      editorInput,
    );
    element.hidden = true;
    place(at({ kind: "editor", workspaceId: aWorkspaceId("w") }));
    // Hidden: the home is not drawn, the region itself took it.
    expect(document.activeElement).not.toBe(editorInput);
    element.hidden = false;
    regionShown(element);
    expect(document.activeElement).toBe(editorInput);
  });

  it("completes a placement that found its region bare when the region comes on screen", () => {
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

  it("completes a placement that found its region bare when its input is drawn", async () => {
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

  it("says the person arrives only when they come from another region, whatever was asked in between", () => {
    const field = input(true);
    regionOf(conversation, field);
    const other = input(true);
    regionOf({ kind: "agents" }, other);
    regionOf({ kind: "picker" }, input(true));
    const row = input(true);
    regionOf({ kind: "sidebar" }, row);
    const arrivals: boolean[] = [];
    field.addEventListener("focus", () => arrivals.push(arrivingKeyboard()));
    followFocus();
    place(at(conversation));
    place(at({ kind: "picker" }));
    place(at(conversation));
    // A press in the Sidebar chooses where to go; the keyboard placed there
    // is the person being there.
    row.focus();
    place(at(conversation));
    place(at({ kind: "sidebar" }));
    place(at(conversation));
    place(at({ kind: "agents" }));
    field.focus();
    expect(arrivals).toEqual([true, false, false, true, false]);
  });

  it("does not move the focus within the region it is already in", () => {
    const first = input(true);
    const second = input();
    regionOf(conversation, first, second);
    second.focus();
    place(at(conversation));
    expect(document.activeElement).toBe(second);
  });
});

describe("what the pointer is over", () => {
  it("is the region it is in, with the tab a browser pane shows, or the window's ground", () => {
    const inConversation = input();
    regionOf(conversation, inConversation);
    expect(regionUnder(inConversation)).toEqual({
      region: { kind: "page", of: "agent", terminal: false },
      tab: undefined,
    });
    const address = input();
    regionOf(
      {
        kind: "page",
        workspaceId: aWorkspaceId("w1"),
        of: "browser",
        page: "7",
        pane: aPageId("p1"),
      },
      address,
    );
    expect(regionUnder(address)).toEqual({
      region: { kind: "page", of: "browser", terminal: false },
      tab: { workspaceId: "w1", tab: 7 },
    });
    expect(regionUnder(document.body)).toEqual({
      region: { kind: "shell" },
      tab: undefined,
    });
  });
});

describe("the keyboard placed on a browser tab's pane", () => {
  const tab: ChildIdentity = {
    kind: "page",
    workspaceId: aWorkspaceId("w1"),
    of: "browser",
    page: "7",
    pane: aPageId("p1"),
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
    browserPageFocused({
      workspaceId: aWorkspaceId("w1"),
      tab: aBrowserTabId(7),
    });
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
    browserPageShown(aWorkspaceId("w1"), aBrowserTabId(8));
    expect(page.asked).toBe(0);
    page.on = true;
    browserPageShown(aWorkspaceId("w1"), aBrowserTabId(7));
    expect(page.asked).toBe(1);
  });

  it("waits for a page not on screen that had the keys, not in the address typed in before it", () => {
    const { element, address, page } = pane();
    const sheet = input(true);
    regionOf({ kind: "picker" }, sheet);
    page.on = true;
    place(at(tab));
    expect(page.asked).toBe(1);
    address.focus();
    browserPageFocused({
      workspaceId: aWorkspaceId("w1"),
      tab: aBrowserTabId(7),
    });
    // A sheet over it: its picture stands there, and does until after the
    // sheet has gone.
    page.on = false;
    place(at({ kind: "picker" }));
    expect(document.activeElement).toBe(sheet);
    place(at(tab));
    expect(document.activeElement).toBe(element);
    expect(page.asked).toBe(1);
    page.on = true;
    browserPageShown(aWorkspaceId("w1"), aBrowserTabId(7));
    expect(page.asked).toBe(2);
  });

  it("goes back to the address the person was typing in when a sheet came over it", () => {
    const { address, page } = pane();
    followFocus();
    const sheet = input(true);
    regionOf({ kind: "picker" }, sheet);
    page.on = true;
    browserPageFocused({
      workspaceId: aWorkspaceId("w1"),
      tab: aBrowserTabId(7),
    });
    browserPageFocused(undefined);
    address.focus();
    page.on = false;
    place(at({ kind: "picker" }));
    place(at(tab));
    expect(document.activeElement).toBe(address);
  });

  it("a page coming on screen never takes the keys from another region", () => {
    const { page } = pane();
    const composer = input(true);
    regionOf(conversation, composer);
    place(at(tab));
    // The person went to the conversation meanwhile.
    composer.focus();
    page.on = true;
    browserPageShown(aWorkspaceId("w1"), aBrowserTabId(7));
    expect(document.activeElement).toBe(composer);
    expect(page.asked).toBe(0);
  });

  it("a page asked for that takes the keys after they were placed elsewhere gives them where the keyboard is", () => {
    const { page } = pane();
    const composer = input(true);
    regionOf(conversation, composer);
    page.on = true;
    place(at(tab));
    expect(page.asked).toBe(1);
    place(at(conversation));
    expect(document.activeElement).toBe(composer);
    composer.blur();
    // Main puts the keys in the page only now.
    browserPageFocused({
      workspaceId: aWorkspaceId("w1"),
      tab: aBrowserTabId(7),
    });
    expect(document.activeElement).toBe(composer);
  });
});

describe("the keys between a browser page and the document", () => {
  const tab: ChildIdentity = {
    kind: "page",
    workspaceId: aWorkspaceId("w1"),
    of: "browser",
    page: "7",
    pane: aPageId("p1"),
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
    installPageKeyboard({
      onPlaceKeyboard: () => () => undefined,
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: took,
      contentFocused: () => undefined,
      keyboardLanded: () => undefined,
      keyboardChecked: () => undefined,
    });
    place(at(tab));
    expect(page.asked).toBe(1);
    browserPageFocused({
      workspaceId: aWorkspaceId("w1"),
      tab: aBrowserTabId(7),
    });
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

  it("a page that let go of the keys for a press that moves none has them again", () => {
    const { element } = regionOf(tab);
    const page = { asked: 0, on: true };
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
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      place(at(tab));
      browserPageFocused({
        workspaceId: aWorkspaceId("w1"),
        tab: aBrowserTabId(7),
      });
      expect(document.activeElement).toBe(element);
      expect(page.asked).toBe(1);
      // A divider pressed: the window's keys are the document's, whose focus
      // is on the bare pane, and main says the page let go of them.
      browserPageFocused(undefined);
      expect(page.asked).toBe(2);
      // Another app in front: the page is asked nothing.
      browserPageFocused({
        workspaceId: aWorkspaceId("w1"),
        tab: aBrowserTabId(7),
      });
      focused.mockReturnValue(false);
      browserPageFocused(undefined);
      expect(page.asked).toBe(2);
      // On something of the document's, the keys are the document's.
      focused.mockReturnValue(true);
      browserPageFocused({
        workspaceId: aWorkspaceId("w1"),
        tab: aBrowserTabId(7),
      });
      const line = input();
      document.body.append(line);
      line.focus();
      browserPageFocused(undefined);
      expect(page.asked).toBe(2);
    } finally {
      focused.mockRestore();
    }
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
    installPageKeyboard({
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
    browserPageFocused({
      workspaceId: aWorkspaceId("w1"),
      tab: aBrowserTabId(7),
    });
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
    regionOf(conversation, mine);
    regionOf({ kind: "agents" }, theirs);
    place(at(conversation));
    (document.activeElement as HTMLElement | null)?.blur();
    expect(mayTakeFocus(mine)).toBe(true);
    expect(mayTakeFocus(theirs)).toBe(false);
  });

  it("never takes it from another region", () => {
    const mine = input();
    const theirs = input();
    regionOf(conversation, mine);
    regionOf({ kind: "agents" }, theirs);
    theirs.focus();
    expect(mayTakeFocus(mine)).toBe(false);
    expect(mayTakeFocus(theirs)).toBe(true);
  });

  it("never takes it from a field being typed in, in its own region either", () => {
    const address = input();
    const answer = document.createElement("button");
    regionOf(conversation, address, answer);
    place(at(conversation));
    address.focus();
    expect(mayTakeFocus(answer)).toBe(false);
    expect(mayTakeFocus(address)).toBe(true);
  });

  it("takes it from its region's own input, whose place it is in", () => {
    const terminal = input(true);
    const answer = document.createElement("button");
    regionOf(conversation, terminal, answer);
    place(at(conversation));
    expect(document.activeElement).toBe(terminal);
    expect(mayTakeFocus(answer)).toBe(true);
  });

  it("may from what it is drawn in, a card of no region's", () => {
    const { element: pane } = regionOf(conversation, input(true));
    const card = document.createElement("div");
    card.tabIndex = -1;
    const page = document.createElement("div");
    card.append(page);
    document.body.append(card);
    place(at(conversation));
    expect(pane.contains(document.activeElement)).toBe(true);
    expect(mayTakeFocus(page)).toBe(false);
    card.focus();
    expect(mayTakeFocus(page)).toBe(true);
  });

  it("waits for the finger in a field of a touch screen, whose focus is the on-screen keyboard", () => {
    const field = input();
    const answer = document.createElement("button");
    document.body.append(field, answer);
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === "(pointer: coarse)",
    })) as unknown as typeof window.matchMedia;
    try {
      expect(mayTakeFocus(field)).toBe(false);
      expect(mayTakeFocus(answer)).toBe(true);
      field.focus();
      expect(mayTakeFocus(field)).toBe(true);
    } finally {
      window.matchMedia = original;
    }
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
    regionOf(conversation, a, a2);
    regionOf({ kind: "sidebar" }, b);
    installPageKeyboard({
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
      [
        {
          region: { kind: "page", of: "agent", terminal: false },
          placed: false,
        },
      ],
      [{ region: { kind: "sidebar" }, placed: false }],
    ]);
  });

  it("is told of a frame pressed, whose document alone hears it, once", () => {
    const contentFocused = vi.fn();
    const off = installPageKeyboard({
      onPlaceKeyboard: () => () => undefined,
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: () => undefined,
      contentFocused,
      keyboardLanded: () => undefined,
      keyboardChecked: () => undefined,
    });
    const frame = document.createElement("iframe");
    regionOf(terminal288, frame);
    regionOf(conversation, input(true));
    place(at(conversation));
    contentFocused.mockClear();
    // The window loses the focus with nothing of a frame's: nothing.
    window.dispatchEvent(new Event("blur"));
    expect(contentFocused).not.toHaveBeenCalled();
    const active = vi
      .spyOn(document, "activeElement", "get")
      .mockReturnValue(frame);
    // As the document's window loses it to the frame, and as an extension's
    // frame says it has it.
    window.dispatchEvent(new Event("blur"));
    frameFocused();
    active.mockRestore();
    expect(contentFocused.mock.calls).toEqual([
      [
        {
          region: { kind: "page", of: "terminal", terminal: false },
          placed: false,
        },
      ],
    ]);
    off();
  });

  it("says it took the keys from a frame, once, and not between two of its own elements", () => {
    const took = vi.fn();
    const off = installPageKeyboard({
      onPlaceKeyboard: () => () => undefined,
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: took,
      contentFocused: () => undefined,
      keyboardLanded: () => undefined,
      keyboardChecked: () => undefined,
    });
    const frame = document.createElement("iframe");
    const line = input();
    const other = input();
    regionOf(terminal288, frame, line, other);
    line.focus();
    frame.focus();
    expect(took).not.toHaveBeenCalled();
    // The command line opened by a key typed in the frame.
    line.focus();
    expect(took).toHaveBeenCalledTimes(1);
    other.focus();
    expect(took).toHaveBeenCalledTimes(1);
    off();
  });

  it("lands in a frame again only by a press in it, not because one was pressed before", () => {
    const off = installPageKeyboard({
      onPlaceKeyboard: () => () => undefined,
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: () => undefined,
      contentFocused: () => undefined,
      keyboardLanded: () => undefined,
      keyboardChecked: () => undefined,
    });
    const preview = document.createElement("iframe");
    const composer = input(true);
    regionOf(conversation, preview, composer);
    regionOf(terminal288, input(true));
    place(at(conversation));
    expect(document.activeElement).toBe(composer);
    preview.focus();
    // While it has them, the keyboard placed where it already is stays.
    place(at(conversation));
    expect(document.activeElement).toBe(preview);
    place(at(terminal288));
    place(at(conversation));
    expect(document.activeElement).toBe(composer);
    off();
  });

  it("marks the focus it placed as placed, not the person's", () => {
    const told = vi.fn();
    const composer = input(true);
    const row = document.createElement("button");
    regionOf(conversation, composer);
    regionOf({ kind: "sidebar" }, row);
    installPageKeyboard({
      onPlaceKeyboard: () => () => undefined,
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: () => undefined,
      contentFocused: told,
      keyboardLanded: () => undefined,
      keyboardChecked: () => undefined,
    });
    place(at(conversation));
    row.focus();
    composer.focus();
    expect(told.mock.calls).toEqual([
      [
        {
          region: { kind: "page", of: "agent", terminal: false },
          placed: true,
        },
      ],
      [{ region: { kind: "sidebar" }, placed: false }],
      [
        {
          region: { kind: "page", of: "agent", terminal: false },
          placed: false,
        },
      ],
    ]);
  });

  it("gives the keyboard back after a click in the Sidebar", async () => {
    const composer = input(true);
    const row = document.createElement("button");
    regionOf(conversation, composer);
    regionOf({ kind: "sidebar" }, row);
    followFocus();
    place(at(conversation));
    row.focus();
    row.dispatchEvent(new Event("pointerup", { bubbles: true }));
    await nextMoment();
    expect(document.activeElement).toBe(composer);
    // A row dragged: the browser ends the press with the drag's end alone.
    row.focus();
    row.dispatchEvent(new Event("dragend", { bubbles: true }));
    await nextMoment();
    expect(document.activeElement).toBe(composer);
  });
});

describe("a press released on nothing that takes keys", () => {
  /** A conversation the keyboard is placed on, beside a title bar's button. */
  function pressing() {
    const composer = input(true);
    const words = document.createElement("p");
    words.textContent = "what the Agent said";
    const { element: ground } = regionOf(conversation, words, composer);
    const awake = document.createElement("button");
    document.body.append(awake);
    followFocus();
    place(at(conversation));
    return { composer, words, ground, awake };
  }
  const released = async (on: Element) => {
    on.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    await nextMoment();
  };
  afterEach(() => {
    document.getSelection()?.removeAllRanges();
    document.getElementById("floats")?.remove();
  });

  it("gives the keys back: from a pane's ground, a button of the title bar, a notice that went", async () => {
    const { composer, words, ground, awake } = pressing();
    ground.focus();
    await released(words);
    expect(document.activeElement).toBe(composer);
    awake.focus();
    await released(awake);
    expect(document.activeElement).toBe(composer);
    awake.focus();
    document.addEventListener("pointerup", () => awake.remove(), {
      once: true,
    });
    await released(awake);
    expect(document.activeElement).toBe(composer);
  });

  it("gives them to the pane's field, not to the button that had them there", async () => {
    const { composer, words, ground, awake } = pressing();
    const copy = document.createElement("button");
    ground.append(copy);
    copy.focus();
    await released(copy);
    expect(document.activeElement).toBe(composer);
    copy.focus();
    ground.focus();
    await released(words);
    expect(document.activeElement).toBe(composer);
    copy.focus();
    awake.focus();
    await released(awake);
    expect(document.activeElement).toBe(composer);
  });

  it("gives them back when the button that has them goes later, not when a field does", async () => {
    const { composer, ground } = pressing();
    // The engine says it of what it removes; jsdom does not.
    const goes = async (element: HTMLElement) => {
      element.focus();
      expect(document.activeElement).toBe(element);
      element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      element.remove();
      await Promise.resolve();
    };
    const withdraw = document.createElement("button");
    ground.append(withdraw);
    await goes(withdraw);
    expect(document.activeElement).toBe(composer);
    const rename = document.createElement("input");
    ground.append(rename);
    await goes(rename);
    expect(document.activeElement).toBe(document.body);
  });

  it("gives them to another field that had them there", async () => {
    const { ground, awake } = pressing();
    const search = document.createElement("input");
    ground.append(search);
    search.focus();
    awake.focus();
    await released(awake);
    expect(document.activeElement).toBe(search);
  });

  it("leaves a button of a pane with no field, and what the arrows walk", async () => {
    const { composer, ground } = pressing();
    const tab = document.createElement("button");
    tab.setAttribute("role", "tab");
    ground.append(tab);
    tab.focus();
    await released(tab);
    expect(document.activeElement).toBe(tab);
    composer.remove();
    const only = document.createElement("button");
    ground.append(only);
    only.focus();
    await released(only);
    expect(document.activeElement).toBe(only);
  });

  it("leaves the words it selected, and the keys with them", async () => {
    const { words, ground } = pressing();
    ground.focus();
    document.getSelection()?.selectAllChildren(words);
    await released(words);
    expect(document.activeElement).toBe(ground);
    expect(document.getSelection()?.toString()).toBe("what the Agent said");
  });

  it("leaves them with what the press opened, and with what is pressed in a float", async () => {
    const { awake } = pressing();
    const item = document.createElement("button");
    floatLayer().append(item);
    item.focus();
    await released(awake);
    expect(document.activeElement).toBe(item);
    await released(item);
    expect(document.activeElement).toBe(item);
    awake.setAttribute("aria-haspopup", "menu");
    awake.setAttribute("aria-expanded", "true");
    awake.focus();
    await released(awake);
    expect(document.activeElement).toBe(awake);
    const choices = document.createElement("select");
    document.body.append(choices);
    choices.focus();
    await released(choices);
    expect(document.activeElement).toBe(choices);
  });

  it("takes them from a disclosure, open or not: it opens words in place", async () => {
    const { composer, ground } = pressing();
    const output = document.createElement("button");
    ground.append(output);
    for (const open of ["true", "false"]) {
      output.setAttribute("aria-expanded", open);
      output.focus();
      await released(output);
      expect(document.activeElement).toBe(composer);
    }
    const call = document.createElement("details");
    const summary = document.createElement("summary");
    summary.tabIndex = 0;
    call.append(summary);
    ground.append(call);
    summary.focus();
    await released(summary);
    expect(document.activeElement).toBe(composer);
  });

  it("leaves a press in another pane to main, which places the keyboard there", async () => {
    pressing();
    const { element: other } = regionOf(terminal288, input(true));
    other.focus();
    await released(other);
    expect(document.activeElement).toBe(other);
  });
});

describe("the keyboard of a modal", () => {
  const layer: ChildIdentity = { kind: "picker" };
  /** A modal in the layer: its title, its home, and a button of its own. */
  function modal() {
    const slot = document.createElement("div");
    const title = document.createElement("h2");
    const home = input(true);
    const button = document.createElement("button");
    slot.append(title, home, button);
    return { slot, title, home, button };
  }
  /** The modal layer, in the float layer, with the keyboard placed on it. */
  function asking(...modals: { readonly slot: HTMLElement }[]) {
    regionOf(terminal288, input(true));
    const element = document.createElement("div");
    element.append(...modals.map((one) => one.slot));
    floatLayer().append(element);
    registerRegion(layer, element);
    followFocus();
    place(at(layer, 1));
    return element;
  }
  const pressed = async (on: Element, focuses: HTMLElement) => {
    focuses.focus();
    on.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    await nextMoment();
  };
  afterEach(() => {
    document.getElementById("floats")?.remove();
  });

  it("is on its home again after a press on its title, or on a button of it", async () => {
    const one = modal();
    const element = asking(one);
    expect(document.activeElement).toBe(one.home);
    // The engine gives the focus to what is around the title: the layer.
    await pressed(one.title, element);
    expect(document.activeElement).toBe(one.home);
    await pressed(one.button, one.button);
    expect(document.activeElement).toBe(one.home);
    // Tabbed to, then the title pressed: not back on the button.
    one.button.focus();
    await pressed(one.title, element);
    expect(document.activeElement).toBe(one.home);
  });

  it("is on its home again in a picker over a pane, which is no region", async () => {
    regionOf(terminal288, input(true));
    followFocus();
    place(at(terminal288));
    const { slot, title, home } = modal();
    slot.setAttribute("aria-modal", "true");
    floatLayer().append(slot);
    home.focus();
    home.blur();
    await pressed(title, document.body);
    expect(document.activeElement).toBe(home);
  });

  it("is on its home again in a dialog drawn in the pane, not on the pane's", async () => {
    const { element } = regionOf(terminal288, input(true));
    followFocus();
    place(at(terminal288));
    const { slot, title, home } = modal();
    slot.setAttribute("role", "dialog");
    slot.tabIndex = -1;
    element.append(slot);
    home.focus();
    // The engine gives the focus to what is around the title.
    await pressed(title, slot);
    expect(document.activeElement).toBe(home);
  });

  it("is the one's that opened as another leaves, which has the focus still", () => {
    const left = modal();
    const element = asking(left);
    left.button.focus();
    left.slot.setAttribute("inert", "");
    const opened = modal();
    element.append(opened.slot);
    place(at(layer, 2));
    expect(document.activeElement).toBe(opened.home);
  });

  it("is the newest's of several, and as it goes the one's under it", () => {
    const under = modal();
    const over = modal();
    const element = asking(under, over);
    expect(document.activeElement).toBe(over.home);
    over.slot.setAttribute("inert", "");
    regionShown(element);
    expect(document.activeElement).toBe(under.home);
  });
});

describe("a placement landing", () => {
  it("is said to main once the focus is in its region, as that comes", () => {
    const landed: number[] = [];
    installPageKeyboard({
      onPlaceKeyboard: () => () => undefined,
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: () => undefined,
      contentFocused: () => undefined,
      keyboardLanded: (sequence) => landed.push(sequence),
      keyboardChecked: () => undefined,
    });
    const pane: ChildIdentity = {
      kind: "page",
      workspaceId: aWorkspaceId("w"),
      of: "terminal",
      page: "9",
      pane: aPageId("9"),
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

describe("a landed placement, checked once settled", () => {
  const terminal: ChildIdentity = {
    kind: "page",
    workspaceId: aWorkspaceId("w"),
    of: "terminal",
    page: "3",
    pane: aPageId("3"),
  };

  function watched() {
    const checks: KeyboardCheckWire[] = [];
    installPageKeyboard({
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
    vi.advanceTimersByTime(FOCUS_SETTLE_MS);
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
    vi.advanceTimersByTime(FOCUS_SETTLE_MS * 4);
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
    vi.advanceTimersByTime(FOCUS_SETTLE_MS);
    expect(checks.at(-1)).toEqual({ kind: "held" });
  });

  it("a pane whose only input is disabled holds the keys itself, until it takes them again", () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const checks = watched();
    const home = input(true);
    home.disabled = true;
    const { element: region } = regionOf(terminal, home);
    place(at(terminal, 3));
    vi.advanceTimersByTime(FOCUS_SETTLE_MS);
    expect(document.activeElement).toBe(region);
    expect(checks).toEqual([]);
    home.disabled = false;
    homeShown(home);
    expect(document.activeElement).toBe(home);
    // Disabled with the keys in it, as a CLI that was starting is refused.
    home.disabled = true;
    homeShown(home);
    vi.advanceTimersByTime(FOCUS_SETTLE_MS);
    expect(document.activeElement).toBe(region);
    expect(checks).toEqual([]);
  });

  it("a field that stops taking keys while it is typed in does not hand them to the answer in its place", () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const checks = watched();
    const home = input(true);
    const { element: region } = regionOf(terminal, home);
    place(at(terminal, 5));
    vi.advanceTimersByTime(FOCUS_SETTLE_MS);
    expect(document.activeElement).toBe(home);
    // Its Agent's CLI is refused: the failure's 再試行 comes, the field goes.
    const retry = document.createElement("button");
    retry.dataset["focusHome"] = "answer";
    region.prepend(retry);
    home.disabled = true;
    homeShown(home);
    vi.advanceTimersByTime(FOCUS_SETTLE_MS);
    expect(document.activeElement).toBe(region);
    expect(checks).toEqual([]);
    // It may take them itself, and a placement by the person's act lands on it.
    expect(mayTakeFocus(retry)).toBe(true);
    place(at(terminal, 6));
    expect(document.activeElement).toBe(retry);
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
    vi.advanceTimersByTime(FOCUS_SETTLE_MS);
    expect(checks).toEqual([]);
    expect(document.activeElement).toBe(elsewhere);
  });

  /** Something opened over the panes, in the float layer, with a field of its own. */
  function opened(attributes: Readonly<Record<string, string>>) {
    const box = document.createElement("section");
    for (const [name, value] of Object.entries(attributes))
      box.setAttribute(name, value);
    const field = input();
    box.append(field);
    floatLayer().append(box);
    return { box, field };
  }

  it.each([
    ["picker", { role: "dialog", "aria-modal": "true" }],
    ["menu", { role: "menu" }],
  ])("misses nothing while a %s opened since has the keys", (_, attributes) => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const checks = watched();
    regionOf(terminal, input(true));
    place(at(terminal, 8));
    const { field } = opened(attributes);
    field.focus();
    vi.advanceTimersByTime(FOCUS_SETTLE_MS);
    expect(checks).toEqual([]);
    expect(document.activeElement).toBe(field);
  });

  it("says a miss when what was opened is gone and nothing has the keys", () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const checks = watched();
    regionOf(terminal, input(true));
    place(at(terminal, 9));
    const { box, field } = opened({ role: "dialog", "aria-modal": "true" });
    field.focus();
    box.remove();
    vi.advanceTimersByTime(FOCUS_SETTLE_MS);
    expect(checks).toEqual([expect.objectContaining({ kind: "missed" })]);
  });

  it("a picker keeps the keys when the same region is placed again, and gives them to another", () => {
    const home = input(true);
    regionOf(terminal, home);
    const row = input(true);
    regionOf({ kind: "sidebar" }, row);
    place(at(terminal, 10));
    const { field } = opened({ role: "dialog", "aria-modal": "true" });
    field.focus();
    // The window came to the front: main places the keyboard again.
    place(at(terminal, 10));
    expect(document.activeElement).toBe(field);
    place(at({ kind: "sidebar" }, 11));
    expect(document.activeElement).toBe(row);
  });

  it("a card that closes gives the keys back to the pane", () => {
    const home = input(true);
    regionOf(terminal, home);
    place(at(terminal, 12));
    opened({ role: "dialog", "aria-modal": "true" }).field.focus();
    placeAgain();
    expect(document.activeElement).toBe(home);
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
    vi.advanceTimersByTime(FOCUS_SETTLE_MS * 4);
    expect(checks).toEqual([]);
    focused.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(FOCUS_SETTLE_MS);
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
    vi.advanceTimersByTime(FOCUS_SETTLE_MS);
    expect(document.activeElement).toBe(row);
    expect(checks).toEqual([]);
  });
});
