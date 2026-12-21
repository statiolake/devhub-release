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
import { fitted, ordered, StatusBar } from "./StatusBar";
import { hintParts, installLinkHint, linkDestination } from "./linkHint";
import { agentGrantsItem, terminalAccessItem } from "./agentAccess";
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
    registerStatus("p", [agentGrantsItem("Claude", ["private"], toggle, 2)]);
    render(<StatusBar rect={RECT} page="p" back={() => {}} />);
    const button = document.querySelector<HTMLElement>(
      '[data-item="agent-access.grants"]',
    )!;
    expect(button).toHaveTextContent("プライベート");
    expect(button.querySelector(".status-bar-icon")).not.toBeNull();
    expect(button).toHaveAttribute(
      "title",
      expect.stringMatching(/^Claude に許可していること/u),
    );
    fireEvent.click(button);
    const menu = screen.getByRole("menu", { name: "Claude の許可" });
    const rows = [...menu.querySelectorAll('[role="menuitemcheckbox"]')];
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "フルセッション",
      "プライベート",
      "ファイルを確かめずに送る",
      "ファイルを確かめずに受け取る",
      "ログイン情報を入力する",
      "コマンドと SSH にシークレットを渡す",
    ]);
    expect(rows.map((row) => row.getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
      "false",
      "false",
      "false",
      "false",
    ]);
    // The browser's a group of the one list, the others another.
    expect(
      [...menu.querySelectorAll(".mac-menu-intro")].map(
        (one) => one.textContent,
      ),
    ).toEqual([
      "Claude に許可すること: ブラウザ",
      "Claude に許可すること: コマンドと SSH",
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

  it("says no grant as off in the bar", () => {
    registerStatus("p", [agentGrantsItem("Claude", [], () => undefined, 2)]);
    render(<StatusBar rect={RECT} page="p" back={() => {}} />);
    expect(
      document.querySelector('[data-item="agent-access.grants"]'),
    ).toHaveTextContent("オフ");
  });

  it("offers the terminals' choices the most an Agent may do first (#309), led by their glyph", () => {
    registerStatus("p", [terminalAccessItem("text", () => undefined, 1)]);
    render(<StatusBar rect={RECT} page="p" back={() => {}} />);
    const set = screen.getByRole("radiogroup", {
      name: /ターミナルでエージェントができること/u,
    });
    expect(
      [...set.querySelectorAll("[aria-checked]")].map((one) => one.textContent),
    ).toEqual(["Full access", "Text only", "Off"]);
    expect(set.querySelector('[aria-checked="true"]')).toHaveTextContent(
      "Text only",
    );
    const lead = document.querySelector(".status-bar-set")!;
    expect(lead.querySelector(".status-bar-icon *")).not.toBeNull();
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
        !/\.test\./u.test(file) &&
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
