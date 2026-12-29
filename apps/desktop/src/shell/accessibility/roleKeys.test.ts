// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installRoleKeys, stepTo, treeStep } from "./roleKeys";

let uninstall: () => void;
beforeEach(() => {
  uninstall = installRoleKeys(document);
});
afterEach(() => {
  uninstall();
  document.body.replaceChildren();
});

function draw(html: string): void {
  document.body.innerHTML = html;
}
const $ = (id: string) => document.getElementById(id)!;
/** Presses `key` where the keyboard is; whether the set took it. */
function key(name: string, more: KeyboardEventInit = {}): boolean {
  return !document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: name,
      bubbles: true,
      cancelable: true,
      ...more,
    }),
  );
}
const at = () => document.activeElement?.id;

describe("a radio group", () => {
  const drawn = () => {
    draw(
      `<div role="radiogroup"><button role="radio" id="a" aria-checked="true"></button><button role="radio" id="b" aria-checked="false"></button><button role="radio" id="c" disabled></button></div>`,
    );
  };

  it("chooses with the arrows, round and round, past one that cannot be", () => {
    drawn();
    const chosen: string[] = [];
    document.body.addEventListener("click", (event) => {
      chosen.push((event.target as Element).id);
    });
    $("a").focus();
    expect(key("ArrowRight")).toBe(true);
    expect(at()).toBe("b");
    expect(key("ArrowDown")).toBe(true);
    expect(at()).toBe("a");
    expect(chosen).toEqual(["b", "a"]);
  });

  it("keeps out of a key its page took", () => {
    drawn();
    $("a").addEventListener("keydown", (event) => {
      event.preventDefault();
    });
    $("a").focus();
    key("ArrowRight");
    expect(at()).toBe("a");
  });

  it("is one stop of Tab: the others are out of its way while it is pressed", async () => {
    drawn();
    $("a").focus();
    expect(key("Tab")).toBe(false);
    expect($("b").tabIndex).toBe(-1);
    await new Promise((resolve) => setTimeout(resolve, 1));
    expect($("b").hasAttribute("tabindex")).toBe(false);
  });
});

describe("a tree", () => {
  it("moves over what is shown, opens and closes, goes in and out", () => {
    draw(
      `<div role="tree"><div role="treeitem" id="dir" tabindex="0" aria-expanded="false"><div class="row"></div><div role="group"><div role="treeitem" id="in"><div class="row"></div></div></div></div><div role="treeitem" id="next"><div class="row"></div></div></div>`,
    );
    $("dir").addEventListener("click", (event) => {
      if ((event.target as Element).parentElement !== $("dir")) return;
      const open = $("dir").getAttribute("aria-expanded") === "true";
      $("dir").setAttribute("aria-expanded", String(!open));
    });
    $("dir").focus();
    key("ArrowDown");
    expect(at()).toBe("next");
    key("ArrowUp");
    key("ArrowRight");
    expect($("dir").getAttribute("aria-expanded")).toBe("true");
    key("ArrowRight");
    expect(at()).toBe("in");
    key("ArrowLeft");
    expect(at()).toBe("dir");
    key("ArrowLeft");
    expect($("dir").getAttribute("aria-expanded")).toBe("false");
  });
});

describe("a tree whose branches are always open", () => {
  it("walks in and out, never pressing a row, round and round, on each row's own button", () => {
    draw(
      `<div role="tree" data-always-open><div role="treeitem" aria-expanded="true"><div class="row"><i><button id="top" tabindex="0"></button></i><button id="mark"></button></div><div role="group"><div role="treeitem"><div class="row"><button id="in" tabindex="-1"></button></div></div><div role="treeitem"><div class="row"><button id="closing" tabindex="-1" disabled></button></div></div></div></div><div role="treeitem"><div class="row"><button id="last" tabindex="-1"></button></div></div></div>`,
    );
    let pressed = 0;
    document.body.addEventListener("click", () => {
      pressed += 1;
    });
    $("top").focus();
    key("ArrowLeft");
    expect(at()).toBe("top");
    key("ArrowRight");
    expect(at()).toBe("in");
    key("ArrowLeft");
    expect(at()).toBe("top");
    key("ArrowDown");
    key("ArrowDown");
    expect(at()).toBe("last");
    key("ArrowDown");
    expect(at()).toBe("top");
    key("End");
    expect(at()).toBe("last");
    expect(pressed).toBe(0);
  });
});

describe("a toolbar", () => {
  const drawn = () => {
    draw(
      `<div role="toolbar"><button id="a"></button><span role="radiogroup"><button role="radio" id="b"></button><button role="radio" id="c" aria-checked="true"></button></span><select id="d"></select><div role="dialog"><button id="card"></button></div><input id="field"></div>`,
    );
  };

  it("walks its controls with the arrows sideways, a radio group's among them, choosing nothing", () => {
    drawn();
    let pressed = 0;
    document.body.addEventListener("click", () => {
      pressed += 1;
    });
    $("a").focus();
    for (const next of ["b", "c", "d", "field"]) {
      expect(key("ArrowRight")).toBe(true);
      expect(at()).toBe(next);
    }
    expect(key("ArrowDown")).toBe(false);
    expect(pressed).toBe(0);
  });

  it("leaves what is typed, and a dialog opened from it, their own keys", () => {
    drawn();
    $("field").focus();
    expect(key("ArrowLeft")).toBe(false);
    $("card").focus();
    expect(key("ArrowRight")).toBe(false);
    expect(at()).toBe("card");
  });
});

describe("tabs with a control in or beside each", () => {
  it("chooses the tab, and never presses the control", () => {
    draw(
      `<div role="tablist"><div role="tab" id="a" tabindex="0"><button id="closeA"></button></div><div role="tab" id="b"><button id="closeB"></button></div><button id="beside"></button></div>`,
    );
    const pressed: string[] = [];
    document.body.addEventListener("click", (event) => {
      pressed.push((event.target as Element).id);
    });
    $("a").focus();
    expect(key("ArrowRight")).toBe(true);
    expect(at()).toBe("b");
    $("closeA").focus();
    key("ArrowRight");
    expect(pressed).toEqual(["b", "b"]);
    $("beside").focus();
    expect(key("ArrowRight")).toBe(false);
  });
});

describe("a menu's button", () => {
  it("opens it with the arrow down, and goes into it with the next", () => {
    draw(
      `<button id="open" aria-haspopup="menu" aria-controls="menu"></button><div role="menu" id="menu"><button role="menuitem" id="row"></button></div>`,
    );
    let pressed = 0;
    $("open").addEventListener("click", () => {
      pressed += 1;
      $("open").setAttribute("aria-expanded", "true");
    });
    $("open").focus();
    expect(key("ArrowDown")).toBe(true);
    expect(at()).toBe("open");
    expect(key("ArrowDown")).toBe(true);
    expect(at()).toBe("row");
    expect(pressed).toBe(1);
  });
});

describe("a control with arrows of its own", () => {
  it.each([
    '<input id="own" type="range">',
    '<span id="own" role="slider" tabindex="0"></span>',
    '<span id="own" role="textbox" tabindex="0"></span>',
  ])("keeps them in a toolbar: %s", (own) => {
    draw(
      `<div role="toolbar"><button id="a"></button>${own}<button id="b"></button></div>`,
    );
    $("own").focus();
    expect(key("ArrowRight")).toBe(false);
    expect(at()).toBe("own");
  });
});

/** A key pressed, alone unless said. */
const pressed = (key: string, more: KeyboardEventInit = {}) =>
  new KeyboardEvent("keydown", { key, ...more });

describe("the step a key makes", () => {
  it.each([
    { metaKey: true },
    { ctrlKey: true },
    { altKey: true },
    { shiftKey: true },
  ])("is none with another key held: %o", (held) => {
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End"])
      expect(stepTo(pressed(key, held), 1, 3)).toBeUndefined();
    expect(
      treeStep(pressed("ArrowRight", held), 0, [{ depth: 0, open: false }]),
    ).toBeUndefined();
  });
});

describe("a tree that keeps the focus itself", () => {
  const rows = [
    { depth: 0, open: true },
    { depth: 1, open: false },
    { depth: 1, open: undefined },
    { depth: 0, open: undefined },
  ];

  it("asks what a key does, and goes round", () => {
    expect(treeStep(pressed("ArrowDown"), -1, rows)).toBe(0);
    expect(treeStep(pressed("ArrowDown"), 3, rows)).toBe(0);
    expect(treeStep(pressed("End"), 0, rows)).toBe(3);
    expect(treeStep(pressed("ArrowRight"), 0, rows)).toBe(1);
    expect(treeStep(pressed("ArrowRight"), 1, rows)).toBe("toggle");
    expect(treeStep(pressed("ArrowRight"), 2, rows)).toBe(2);
    expect(treeStep(pressed("ArrowLeft"), 2, rows)).toBe(0);
    expect(treeStep(pressed("ArrowLeft"), 0, rows)).toBe("toggle");
    expect(treeStep(pressed("Enter"), 0, rows)).toBeUndefined();
  });
});

describe("a combobox", () => {
  it("moves its list's highlight with the caret where it was, and Return takes it", () => {
    draw(
      `<input id="field" role="combobox" aria-controls="list"><div role="listbox" id="list"><div role="option" id="one" aria-selected="true"></div><div role="option" id="two"></div></div>`,
    );
    let taken = "";
    $("list").addEventListener("click", (event) => {
      taken = (event.target as Element).id;
    });
    $("field").focus();
    expect(key("n", { ctrlKey: true })).toBe(true);
    expect(at()).toBe("field");
    expect($("field").getAttribute("aria-activedescendant")).toBe("two");
    expect(key("n")).toBe(false);
    key("Enter");
    expect(taken).toBe("two");
  });
});
