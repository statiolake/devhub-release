// @vitest-environment jsdom

/**
 * The window's one status bar (`docs/design-language.md`, "Status bar"):
 * the registry a page's items are in, the order they are drawn in, what
 * leaves when room is short, a switch, an item's own card.
 */

import "@testing-library/jest-dom/vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  fitted,
  fittedPlace,
  ordered,
  StatusBar,
  type CardPlace,
} from "./StatusBar";
import { hintParts, installLinkHint, linkDestination } from "./linkHint";
import {
  AGENT_GRANTS,
  TERMINAL_GRANTS,
  type Grant,
  type HeldGrants,
} from "../../model/grants";
import { agentGrantsItem, terminalGrantsItem } from "./agentAccess";
import {
  clearStatus,
  registerStatus,
  setStatusHint,
  statusHint,
  resetStatus,
  StatusPage,
  useStatusItems,
  type StatusItem,
} from "./registry";
import { isTestSupport } from "../../model/testSupport.testKit";
import { readSheet } from "../../../test/sheet";

afterEach(() => {
  cleanup();
  resetStatus();
});

beforeAll(() => {
  // What floats is drawn in the float layer over its origin
  // (`window/floats.ts`): jsdom lays nothing out and observes no size.
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.checkVisibility = () => true;
});

const RECT = { x: 0, y: 0, width: 800, height: 24 };
const item = (
  id: string,
  side: "left" | "right",
  order: number,
  more: Partial<StatusItem> = {},
): StatusItem => ({
  id,
  side,
  order,
  text: id,
  tooltip: `about ${id}`,
  ...more,
});

const drawn = () =>
  [...document.querySelectorAll(".status-bar [data-item]")].map(
    (one) => (one as HTMLElement).dataset["item"],
  );

/** Grants the settings give, none set on the holder itself. */
const fromSettings = <G extends Grant>(...on: readonly G[]): HeldGrants<G> => ({
  on,
  here: [],
});

describe("the status bar's order", () => {
  it("draws the left from the left edge and the right towards the right edge, the mode first", () => {
    const all = ordered([
      item("name", "left", 1),
      item("mode", "left", 5, { mode: true }),
      item("position", "right", 0),
      item("language", "right", 1),
    ]);
    expect(all.left.map((one) => one.id)).toEqual(["mode", "name"]);
    expect(all.right.map((one) => one.id)).toEqual(["language", "position"]);
  });

  it("drops whole items, the last of the left then the first of the right, never the first of the left", () => {
    const all = ordered([
      item("a", "left", 0),
      item("b", "left", 1),
      item("x", "right", 1),
      item("y", "right", 0),
    ]);
    const ids = (n: number) => {
      const now = fitted(all, n);
      return [...now.left, ...now.right].map((one) => one.id);
    };
    expect(ids(1)).toEqual(["a", "x", "y"]);
    expect(ids(2)).toEqual(["a", "y"]);
    expect(ids(3)).toEqual(["a"]);
    expect(ids(9)).toEqual(["a"]);
  });
});

describe("the status bar", () => {
  it("shows the items of the page it is given, and is there, the same box, with none", () => {
    registerStatus("page:w:editor:1", [
      item("mode", "left", 0, { mode: true }),
    ]);
    registerStatus("page:w:terminal:t", [item("title", "left", 1)]);
    const view = render(
      <StatusBar rect={RECT} page="page:w:editor:1" back={() => {}} />,
    );
    expect(drawn()).toEqual(["mode"]);
    view.rerender(
      <StatusBar rect={RECT} page="page:w:terminal:t" back={() => {}} />,
    );
    expect(drawn()).toEqual(["title"]);
    view.rerender(<StatusBar rect={RECT} page={undefined} back={() => {}} />);
    expect(drawn()).toEqual([]);
    const bar = screen.getByRole("toolbar");
    expect(bar.style.height).toBe("24px");
    clearStatus("page:w:terminal:t");
  });

  it("follows a page as it replaces its items", () => {
    render(<StatusBar rect={RECT} page="p" back={() => {}} />);
    act(() => {
      registerStatus("p", [item("a", "left", 0)]);
    });
    expect(drawn()).toEqual(["a"]);
    act(() => {
      registerStatus("p", [item("b", "left", 0)]);
    });
    expect(drawn()).toEqual(["b"]);
    expect(() => {
      registerStatus("p", [item("b", "left", 0), item("b", "right", 0)]);
    }).toThrow(/share an id/u);
  });

  it("draws a switch as a switch, lit by its state, and runs its command", () => {
    const press = vi.fn();
    registerStatus("p", [item("hide", "right", 0, { on: true, press })]);
    render(<StatusBar rect={RECT} page="p" back={() => {}} />);
    const toggle = screen.getByRole("switch", { name: "about hide" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    expect(press).toHaveBeenCalledTimes(1);
  });

  it("draws a set of choices as the segmented control: all shown, the one in force checked, one press to choose", () => {
    const choose = vi.fn();
    registerStatus("p", [
      {
        id: "speed",
        side: "right",
        order: 1,
        tooltip: "速さ",
        choices: {
          options: [
            { id: "slow", label: "Slow", tooltip: "ゆっくり" },
            { id: "fast", label: "Fast" },
          ],
          chosen: "slow",
          choose,
        },
      },
    ]);
    render(
      <StatusBar
        rect={{ x: 0, y: 0, width: 800, height: 24 }}
        page="p"
        back={() => {}}
      />,
    );
    const group = screen.getByRole("radiogroup", { name: "速さ" });
    expect(group).toHaveClass("status-bar-item", "mac-segmented");
    const [slow, fast] = screen.getAllByRole("radio");
    expect(slow).toHaveAttribute("aria-checked", "true");
    expect(slow).toHaveAttribute("title", "ゆっくり");
    expect(fast).toHaveAttribute("aria-checked", "false");
    expect(fast).toHaveClass("mac-button");
    fireEvent.click(slow!);
    expect(choose).not.toHaveBeenCalled();
    fireEvent.click(fast!);
    expect(choose).toHaveBeenCalledExactlyOnceWith("fast");
  });

  it("draws an Agent's grants as its card of checked rows in groups, one press checking or unchecking one", () => {
    const toggle = vi.fn();
    registerStatus("p", [
      agentGrantsItem("Claude", fromSettings("private"), toggle, 2),
    ]);
    render(<StatusBar rect={RECT} page="p" back={() => {}} />);
    const button = document.querySelector<HTMLElement>(
      '[data-item="agent-access.grants"]',
    )!;
    // How many are on; which ones is the tooltip's and the card's.
    expect(button).toHaveTextContent(/^許可1$/u);
    expect(button.querySelector(".status-bar-count")).toHaveTextContent("1");
    expect(button).toHaveAttribute(
      "title",
      expect.stringContaining("プライベート"),
    );
    expect(button.querySelector(".status-bar-icon")).not.toBeNull();
    expect(button).toHaveAttribute(
      "title",
      expect.stringMatching(/^Claude に許可していること/u),
    );
    fireEvent.click(button);
    const menu = screen.getByRole("menu", { name: "Claude の許可" });
    const rows = [...menu.querySelectorAll('[role="menuitemcheckbox"]')];
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Full Session",
      "プライベート",
      "ファイルを確かめずに送る",
      "ファイルを確かめずに受け取る",
      "ログイン情報を入力する",
      "コマンドにシークレットを渡す",
      "SSH を使う",
      "ほかのエージェントに横で聞く",
    ]);
    expect(rows.map((row) => row.getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
      "false",
      "false",
      "false",
      "false",
      "false",
      "false",
    ]);
    // The browser's a group of the one list, the others two.
    expect(
      [...menu.querySelectorAll(".mac-menu-intro")].map(
        (one) => one.textContent,
      ),
    ).toEqual([
      "Claude に許可すること: ブラウザ",
      "Claude に許可すること: コマンドと SSH",
      "Claude に許可すること: ほかのエージェント",
    ]);
    fireEvent.click(rows[0]!);
    fireEvent.click(rows[1]!);
    fireEvent.click(rows[5]!);
    expect(toggle.mock.calls).toEqual([
      ["full_session", true],
      ["private", false],
      ["secrets_for_programs", true],
    ]);
    // The menu stays open: several checks in one visit.
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("says whose word each grant is, and puts back to the settings what was set here", () => {
    const reset = vi.fn();
    registerStatus("p", [
      agentGrantsItem(
        "Claude",
        { on: ["private", "ssh"], here: ["full_session", "ssh"] },
        () => {},
        2,
        false,
        AGENT_GRANTS,
        reset,
      ),
    ]);
    render(<StatusBar rect={RECT} page="p" back={() => {}} />);
    const item = document.querySelector<HTMLElement>(
      '[data-item="agent-access.grants"]',
    )!;
    expect(item).toHaveAttribute(
      "title",
      expect.stringContaining(
        "ここで変えたもの: 「Full Session」を外した、「SSH を使う」を許可。ほかは設定のとおり",
      ),
    );
    fireEvent.click(item);
    const said = (label: string) =>
      screen
        .getByRole("menuitemcheckbox", { name: label })
        .querySelector(".mac-list-accessory")?.textContent;
    expect(said("Full Session")).toBe("ここで外した");
    expect(said("プライベート")).toBe("設定から");
    expect(said("SSH を使う")).toBe("ここで許可");
    expect(said("ログイン情報を入力する")).toBeUndefined();
    fireEvent.click(
      screen.getByRole("menuitem", { name: /すべて設定に戻す/u }),
    );
    expect(reset).toHaveBeenCalledTimes(1);
    // The row goes: the keys stay in the card, which Escape closes.
    expect(
      screen.getByRole("menuitemcheckbox", { name: "Full Session" }),
    ).toHaveFocus();
  });

  it("has nothing to put back where every grant is the settings'", () => {
    registerStatus("p", [
      terminalGrantsItem(
        "zsh",
        fromSettings("read"),
        () => {},
        1,
        () => {},
      ),
    ]);
    render(<StatusBar rect={RECT} page="p" back={() => {}} />);
    fireEvent.click(
      document.querySelector('[data-item="agent-access.terminal"]')!,
    );
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("says no grant in a word in the bar", () => {
    registerStatus("p", [
      agentGrantsItem("Claude", fromSettings(), () => undefined, 2),
    ]);
    render(<StatusBar rect={RECT} page="p" back={() => {}} />);
    const item = document.querySelector('[data-item="agent-access.grants"]')!;
    expect(item).toHaveTextContent(/^許可なし$/u);
    expect(item.querySelector(".status-bar-count")).toBeNull();
  });

  it("the grants' item is as short with every grant on as with one: the list is its tooltip and its card", () => {
    const words = (item: StatusItem) => {
      registerStatus("p", [item]);
      const view = render(<StatusBar rect={RECT} page="p" back={() => {}} />);
      const drawn = document.querySelector<HTMLElement>(
        `[data-item="${item.id}"]`,
      )!;
      const said = {
        text: drawn.textContent,
        title: drawn.getAttribute("title") ?? "",
      };
      view.unmount();
      return said;
    };
    const one = words(
      agentGrantsItem("Claude", fromSettings("private"), () => {}, 2),
    );
    const all = words(
      agentGrantsItem("Claude", fromSettings(...AGENT_GRANTS), () => {}, 2),
    );
    expect(one.text).toBe("許可1");
    expect(all.text).toBe(`許可${String(AGENT_GRANTS.length)}`);
    expect(all.text).toHaveLength(one.text.length);
    // Every grant that is on is named where there is room for it.
    for (const label of [
      "Full Session",
      "プライベート",
      "ファイルを確かめずに送る",
      "ファイルを確かめずに受け取る",
      "ログイン情報を入力する",
      "コマンドにシークレットを渡す",
      "SSH を使う",
      "ほかのエージェントに横で聞く",
    ])
      expect(all.title).toContain(label);
    const terminal = words(
      terminalGrantsItem(
        "zsh",
        fromSettings(...TERMINAL_GRANTS),
        () => {},
        1,
        () => {},
      ),
    );
    expect(terminal.text).toBe(`許可${String(TERMINAL_GRANTS.length)}`);
    for (const label of ["画面を読む", "文字を打つ", "確かめずに実行する"])
      expect(terminal.title).toContain(label);
  });

  it("a terminal's grants are the same card of checks as an Agent's, led by the terminal's glyph", () => {
    const toggle = vi.fn();
    registerStatus("p", [
      terminalGrantsItem(
        "zsh",
        fromSettings("read", "type"),
        toggle,
        1,
        () => {},
      ),
    ]);
    render(<StatusBar rect={RECT} page="p" back={() => {}} />);
    const item = document.querySelector<HTMLElement>(
      '[data-item="agent-access.terminal"]',
    )!;
    expect(item).toHaveTextContent(/^許可2$/u);
    expect(item.querySelector(".status-bar-icon")).not.toBeNull();
    fireEvent.click(item);
    const menu = screen.getByRole("menu", {
      name: "zsh でエージェントに許可すること",
    });
    const rows = [...menu.querySelectorAll('[role="menuitemcheckbox"]')];
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "画面を読む",
      "文字を打つ",
      "確かめずに実行する",
    ]);
    expect(rows.map((row) => row.getAttribute("aria-checked"))).toEqual([
      "true",
      "true",
      "false",
    ]);
    fireEvent.click(rows[2]!);
    expect(toggle).toHaveBeenCalledExactlyOnceWith("run", true);
  });

  it("a terminal that lets Agents do nothing says so in the same word as an Agent with no grant", () => {
    registerStatus("p", [
      terminalGrantsItem(
        "zsh",
        fromSettings(),
        () => undefined,
        1,
        () => {},
      ),
    ]);
    render(<StatusBar rect={RECT} page="p" back={() => {}} />);
    expect(
      document.querySelector('[data-item="agent-access.terminal"]'),
    ).toHaveTextContent(/^許可なし$/u);
  });

  it("an item with no command is not pressable; Escape gives the keys back", () => {
    const back = vi.fn();
    registerStatus("p", [item("where", "right", 0)]);
    render(<StatusBar rect={RECT} page="p" back={back} />);
    expect(screen.queryByRole("button")).toBeNull();
    fireEvent.keyDown(screen.getByRole("toolbar"), { key: "Escape" });
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("opens an item's own card on a press and closes it on the next", () => {
    registerStatus("p", [
      item("github", "right", 0, { card: <p>the rest</p> }),
    ]);
    render(<StatusBar rect={RECT} page="p" back={() => {}} />);
    const button = screen.getByRole("button", { name: "about github" });
    fireEvent.click(button);
    expect(screen.getByRole("dialog")).toHaveTextContent("the rest");
    fireEvent.click(button);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("takes the keys as it opens, and Escape in it closes it and gives them back where they were", () => {
    registerStatus("p", [
      item("github", "right", 0, {
        card: <button type="button">in the card</button>,
      }),
    ]);
    render(
      <>
        <input aria-label="the page" />
        <StatusBar rect={RECT} page="p" back={() => {}} />
      </>,
    );
    const page = screen.getByRole("textbox", { name: "the page" });
    page.focus();
    fireEvent.click(screen.getByRole("button", { name: "about github" }));
    const inside = screen.getByRole("button", { name: "in the card" });
    expect(inside).toHaveFocus();
    fireEvent.keyDown(inside, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(page).toHaveFocus();
  });

  it("is closed by Escape before what is in it hears the key", () => {
    const heard = vi.fn();
    registerStatus("p", [
      item("page", "right", 0, {
        card: (
          <div
            tabIndex={0}
            role="region"
            aria-label="a page"
            onKeyDownCapture={(event) => {
              event.stopPropagation();
              heard(event.key);
            }}
          />
        ),
      }),
    ]);
    render(<StatusBar rect={RECT} page="p" back={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "about page" }));
    fireEvent.keyDown(screen.getByRole("region", { name: "a page" }), {
      key: "Escape",
    });
    expect(heard).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is closed by a press outside it, which leaves the keys where it put them", () => {
    registerStatus("p", [
      item("github", "right", 0, {
        card: <button type="button">in the card</button>,
      }),
    ]);
    render(
      <>
        <button type="button">elsewhere</button>
        <StatusBar rect={RECT} page="p" back={() => {}} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "about github" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    const elsewhere = screen.getByRole("button", { name: "elsewhere" });
    fireEvent.pointerDown(elsewhere);
    elsewhere.focus();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(elsewhere).toHaveFocus();
  });

  it("is closed when the keys go elsewhere (a press no pointer event of the document hears)", () => {
    registerStatus("p", [
      item("github", "right", 0, {
        card: <button type="button">in the card</button>,
      }),
    ]);
    render(
      <>
        <button type="button">a web page</button>
        <StatusBar rect={RECT} page="p" back={() => {}} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "about github" }));
    act(() => {
      screen.getByRole("button", { name: "a web page" }).focus();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("hangs from its item's side of the bar, its tail at the item's middle", () => {
    registerStatus("p", [
      item("mode", "left", 0, { card: <p>left</p> }),
      item("github", "right", 0, { card: <p>right</p> }),
    ]);
    render(<StatusBar rect={RECT} page="p" back={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "about github" }));
    // jsdom lays nothing out: every box is at 0, left of the bar's middle.
    const card = screen.getByRole("dialog");
    expect(card.dataset["edge"]).toBe("left");
    expect(card.style.getPropertyValue("--status-card-tail")).toBe("0px");
  });
});

describe("a card's place in the bar", () => {
  // An item 60 wide whose right edge is 200 in from the bar's right edge.
  const hung: CardPlace = { id: "x", edge: "right", at: 200, tail: 30 };
  const INSET = 8;

  it("is its item's edge while the card has room there", () => {
    // A bar 1000 wide: 792 of room from the item's edge to the far inset.
    expect(fittedPlace(hung, 440, 1000, INSET)).toBe(hung);
    expect(fittedPlace(hung, 792, 1000, INSET)).toBe(hung);
  });

  it("gives way along the bar, only as far as the card needs to be whole inside it, the tail still on the item's middle", () => {
    // A bar 500 wide: 292 of room, and the card is 440. Its edge moves in
    // to 52, so its far edge is on the bar's far inset (500 - 52 - 440 = 8).
    const place = fittedPlace(hung, 440, 500, INSET);
    expect(place).toEqual({ id: "x", edge: "right", at: 52, tail: 178 });
    // The item's middle is where it was: 200 + 30 from the bar's edge.
    expect(place.at + place.tail).toBe(hung.at + hung.tail);
    // One pixel short of room moves it one pixel.
    expect(fittedPlace(hung, 293, 500, INSET).at).toBe(199);
  });

  it("never passes the inset it hangs from: a card as wide as the bar allows is between the two insets", () => {
    const place = fittedPlace(hung, 484, 500, INSET);
    expect(place.at).toBe(INSET);
    expect(place.at + 484).toBe(500 - INSET);
    // The card's own limit is the bar between its insets; nothing wider
    // is ever measured, and it still starts on the inset.
    expect(fittedPlace(hung, 600, 500, INSET).at).toBe(INSET);
    expect(
      fittedPlace({ ...hung, edge: "left", at: 0 }, 100, 500, INSET).at,
    ).toBe(INSET);
  });

  it("is placed again by the card's own width once it is drawn, and by where its item is then", () => {
    registerStatus("p", [
      item("mode", "left", 0),
      item("github", "right", 0, { card: <p>the card</p> }),
    ]);
    // A bar 500 wide whose item is 60 wide, 200 in from the right, with a
    // card that is drawn 440 wide.
    const box = (left: number, width: number) =>
      ({
        left,
        right: left + width,
        width,
        top: 0,
        bottom: 24,
        height: 24,
        x: left,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    const rects = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        if (this.classList.contains("status-bar")) return box(0, 500);
        if (this.getAttribute("data-item") === "github") return box(240, 60);
        return box(0, 0);
      });
    const width = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains("status-bar-card") ? 440 : 0;
      });
    try {
      render(<StatusBar rect={RECT} page="p" back={() => {}} />);
      fireEvent.click(screen.getByRole("button", { name: "about github" }));
      const card = screen.getByRole("dialog");
      expect(card.dataset["edge"]).toBe("right");
      // Its item's edge is 200 in; 440 wide, it is 60 in instead (jsdom
      // reads no inset from the sheet), its far edge on the bar's.
      expect(card.style.right).toBe("60px");
      expect(card.style.getPropertyValue("--status-card-tail")).toBe("170px");
    } finally {
      rects.mockRestore();
      width.mockRestore();
    }
  });

  const SHEET = readFileSync(join(__dirname, "statusBar.css"), "utf8");
  const rule = (css: string, selector: string) => {
    const at = css.indexOf(`\n${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf("\n}", at));
  };

  it("the card is never wider than a float grows nor than the bar between its insets, nor taller than the room over the bar", () => {
    const card = rule(SHEET, ".status-bar-card");
    expect(card).toContain(
      "max-width: min(var(--float-width), calc(100% - 2 * var(--inset)));",
    );
    expect(card).toContain("max-height: var(--status-card-room);");
    expect(card).toMatch(
      /--status-card-room: calc\(\s*100vh - var\(--titlebar-height\) - var\(--statusline-height\) - 2 \*\s*var\(--inset\) - var\(--space-2\)\s*\);/u,
    );
    // The card clips nothing (its tail hangs outside it): what it holds
    // gives way to its box and scrolls there.
    expect(card).not.toMatch(/overflow/u);
    const held = rule(SHEET, ":where(.status-bar-card) > *");
    expect(held).toContain("min-width: 0;");
    expect(held).toContain("overflow-y: auto;");
    // An extension's page states the float's size and takes the card's
    // room: the room is said once.
    const page = rule(SHEET, ".status-page-card");
    expect(page).toContain("width: var(--float-width);");
    expect(page).toContain(
      "height: min(var(--float-page-height), var(--status-card-room));",
    );
    expect(SHEET.match(/100vh/gu)).toHaveLength(1);
  });

  it("a menu is never wider than a float grows nor than its box, wraps its rows' second line and scrolls unsqueezed; every menu, by the primitive", () => {
    const css = readSheet(join(__dirname, "..", "styles", "macos.css"));
    const menu = rule(css, ".mac-menu");
    expect(menu).toContain("max-width: min(100%, var(--float-width));");
    expect(menu).toContain("overflow-y: auto;");
    // A float of its own is in its opener's box, which is no measure of
    // the room: the window is.
    expect(rule(css, ".mac-float.mac-menu")).toContain(
      "max-width: min(var(--float-width), calc(100vw - 2 * var(--gutter)));",
    );
    expect(rule(css, ".mac-menu > *")).toContain("flex: none;");
    const second = rule(css, ".mac-menu .mac-list-subtitle");
    expect(second).toContain("white-space: normal;");
    expect(second).toContain("overflow-wrap: anywhere;");
    expect(rule(css, '.mac-menu > .mac-list-row[data-lines="2"]')).toContain(
      "padding-block: var(--space-1);",
    );
  });

  it("the phone's sheet holds an item, its words and its card in the sheet's width", () => {
    const web = readFileSync(
      join(__dirname, "..", "..", "web", "web.css"),
      "utf8",
    );
    expect(rule(web, ".web-status-item")).toContain(
      "grid-template-columns: minmax(0, 1fr);",
    );
  });
});

describe("a page's parts", () => {
  function Part({ part, id }: { part: string; id: string }) {
    useStatusItems(part, [item(id, "left", 0)]);
    return null;
  }

  it("are one page's items while they are mounted, and gone with them", () => {
    const view = render(
      <StatusPage.Provider value="p">
        <StatusBar rect={RECT} page="p" back={() => {}} />
        <Part part="one" id="a" />
        <Part part="two" id="b" />
      </StatusPage.Provider>,
    );
    expect(drawn().sort()).toEqual(["a", "b"]);
    view.rerender(
      <StatusPage.Provider value="p">
        <StatusBar rect={RECT} page="p" back={() => {}} />
        <Part part="one" id="a" />
      </StatusPage.Provider>,
    );
    expect(drawn()).toEqual(["a"]);
  });
});

describe("the hint: where a link leads", () => {
  const hint = () => document.querySelector(".status-bar-hint");

  it("is drawn between the two sides, whichever page is shown, and moves no item", () => {
    registerStatus("a", [
      item("name", "left", 0),
      item("language", "right", 0),
    ]);
    render(<StatusBar rect={RECT} page="a" back={() => undefined} />);
    expect(hint()).toBeNull();
    act(() => {
      setStatusHint("pointer", "https://example.com/a");
    });
    expect(hint()?.parentElement?.closest(".status-bar-spacer")).not.toBeNull();
    expect(hint()).toHaveTextContent("https://example.com/a");
    expect(hint()).toHaveAttribute("aria-hidden", "true");
    expect(drawn()).toEqual(["name", "language"]);
    act(() => {
      setStatusHint("pointer", undefined);
    });
    expect(
      document.querySelector(".status-bar-hint:not([inert] *)"),
    ).toBeNull();
  });

  it("shows the one set last, and the one before when that is cleared", () => {
    render(<StatusBar rect={RECT} page={undefined} back={() => undefined} />);
    act(() => {
      setStatusHint("terminal:1", "https://one.example/");
      setStatusHint("pointer", "https://two.example/");
    });
    expect(hint()).toHaveTextContent("https://two.example/");
    act(() => {
      setStatusHint("pointer", undefined);
    });
    expect(hint()).toHaveTextContent("https://one.example/");
  });

  it("keeps an address's scheme and host and its end whole, the middle giving way", () => {
    expect(
      hintParts(
        "https://github.com/example/project/pull/123/files?diff=split&w=1#r456",
      ),
    ).toEqual({
      lead: "https://github.com",
      middle: "/example/project/pull/123/files",
      tail: "?diff=split&w=1#r456",
    });
    expect(hintParts("https://example.com/a")).toEqual({
      lead: "https://example.com",
      middle: "/a",
      tail: "",
    });
    // A path: its end (the file's name) stays.
    expect(
      hintParts("/work/project/apps/desktop/src/shell/statusBar/registry.ts:12")
        .tail,
    ).toBe("usBar/registry.ts:12");
  });

  it("is the address a link carries, never its words", () => {
    const { container } = render(
      <>
        <a href="https://evil.example/login">https://bank.example</a>
        <a href="#" data-destination="/work/a.ts:3">
          a.ts
        </a>
        <a href="#">here</a>
        <a href="docs/readme.md">relative</a>
        <span>text</span>
      </>,
    );
    const [deceptive, file, own, relative] = container.querySelectorAll("a");
    expect(linkDestination(deceptive!)).toBe("https://evil.example/login");
    expect(linkDestination(file!)).toBe("/work/a.ts:3");
    expect(linkDestination(own!)).toBeUndefined();
    expect(linkDestination(relative!)).toBe("docs/readme.md");
    expect(linkDestination(container.querySelector("span"))).toBeUndefined();
  });

  it("follows the pointer over the document's links", () => {
    installLinkHint(document);
    const { container } = render(
      <p>
        <a href="https://example.com/x">
          <em>x</em>
        </a>
      </p>,
    );
    fireEvent.mouseOver(container.querySelector("em")!);
    expect(statusHint()).toBe("https://example.com/x");
    fireEvent.mouseOver(container.querySelector("p")!);
    expect(statusHint()).toBeUndefined();
  });
});

// `docs/design-language.md`, "Status bar": a session's settings (model,
// effort, permission mode, context) are the composer's, all of them; none
// is a status item, so no one of them stands alone in the bar.
describe("a session's settings", () => {
  it("are drawn by the conversation itself, which registers no status item", () => {
    const folder = join(__dirname, "..", "conversation");
    const registering = readdirSync(folder).filter(
      (file) =>
        /\.tsx?$/u.test(file) &&
        !isTestSupport(file) &&
        /useStatusItems|registerStatus/u.test(
          readFileSync(join(folder, file), "utf8"),
        ),
    );
    expect(registering).toEqual([]);
    const pickers = readFileSync(join(folder, "SettingPickers.tsx"), "utf8");
    expect(pickers).toMatch(
      /SETTING_NAMES = \["model", "effort", "mode"\] as const/u,
    );
  });
});
