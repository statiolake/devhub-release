// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { aPaneId } from "../../../model/ids.testKit";
import { PANE_DEFAULT_KEYS, paneKeyWords } from "../../../model/paneCommands";
import { closeTabWords } from "../../pane/paneMenu";
import { dragOver, liftAt, pressAt } from "../../pointer.testKit";
import { SRC } from "../../styles/layoutPage.testKit";
import { TabStrip } from "./TabStrip";

afterEach(cleanup);

const WIDTH = 100;
const PANE_APP = readFileSync(join(SRC, "shell/pane/PaneApp.tsx"), "utf8");

function drawn() {
  const moves: [number, number][] = [];
  const selected: number[] = [];
  const view = render(
    <TabStrip
      label="tabs"
      tabs={["a", "b", "c"].map((key, index) => ({
        key,
        icon: null,
        label: key,
        current: index === 0,
        title: key,
      }))}
      onSelect={(index) => selected.push(index)}
      onMove={(from, to) => moves.push([from, to])}
    />,
  );
  const tabs = view.getAllByRole("tab");
  tabs.forEach((tab, index) => {
    tab.getBoundingClientRect = () =>
      ({
        left: index * WIDTH,
        width: WIDTH,
        right: (index + 1) * WIDTH,
        top: 0,
        bottom: 20,
        height: 20,
        x: index * WIDTH,
        y: 0,
      }) as DOMRect;
  });
  const strip = view.getByRole("tablist");
  return { tabs, strip, moves, selected };
}

describe("the strip's tabs, dragged", () => {
  it("moves the dragged tab to where it is let go: forward past the middle of a tab, and back", () => {
    const { tabs, strip, moves } = drawn();
    pressAt(tabs[0]!, 50, 10);
    dragOver(strip, 260, 10);
    expect(tabs[0]).toHaveAttribute("data-dragged");
    liftAt(strip, 260, 10);
    expect(moves).toEqual([[0, 2]]);
    pressAt(tabs[2]!, 250, 10);
    dragOver(strip, 120, 10);
    liftAt(strip, 120, 10);
    expect(moves).toEqual([
      [0, 2],
      [2, 1],
    ]);
  });

  it("a press that does not travel selects, and a drag let go where it began moves nothing", () => {
    const { tabs, strip, moves, selected } = drawn();
    pressAt(tabs[1]!, 150, 10);
    dragOver(strip, 152, 10);
    liftAt(strip, 152, 10);
    fireEvent.click(tabs[1]!);
    expect(selected).toEqual([1]);
    pressAt(tabs[1]!, 150, 10);
    dragOver(strip, 160, 10);
    liftAt(strip, 160, 10);
    expect(moves).toEqual([]);
  });

  it("a drag cancelled moves nothing", () => {
    const { tabs, strip, moves } = drawn();
    pressAt(tabs[0]!, 50, 10);
    dragOver(strip, 260, 10);
    fireEvent.pointerCancel(strip, { pointerId: 1 });
    expect(moves).toEqual([]);
  });
});

describe("an extension's badge", () => {
  it("is drawn as text, and nothing without one", () => {
    const tab = {
      icon: null,
      label: "Docker",
      current: false,
      title: "Docker",
    };
    const { container } = render(
      <TabStrip
        label="tabs"
        tabs={[
          { ...tab, key: "a", badge: "<b>1" },
          { ...tab, key: "b" },
        ]}
        onSelect={() => undefined}
      />,
    );
    const badges = container.querySelectorAll(".mac-badge");
    expect([...badges].map((one) => one.textContent)).toEqual(["<b>1"]);
  });
});

describe("a locked tab", () => {
  const strip = (lockRefused?: number) => (
    <TabStrip
      label="tabs"
      tabs={[
        {
          key: "a",
          icon: null,
          label: "a",
          current: true,
          title: "a",
          locked: "固定されたタブ",
        },
        { key: "b", icon: null, label: "b", current: false, title: "b" },
      ]}
      onSelect={() => {}}
      {...(lockRefused === undefined ? {} : { lockRefused })}
    />
  );

  it("shows its lock mark, and no other tab does", () => {
    const view = render(strip());
    const marks = view.getAllByRole("img", { name: "固定されたタブ" });
    expect(marks).toHaveLength(1);
    expect(view.getAllByRole("tab")[0]).toContainElement(marks[0]!);
    expect(marks[0]).not.toHaveAttribute("data-refused");
  });

  it("each refusal emphasises the mark anew: a new element, so the motion starts over", () => {
    const view = render(strip(0));
    const before = view.getByRole("img", { name: "固定されたタブ" });
    expect(before).not.toHaveAttribute("data-refused");
    view.rerender(strip(1));
    const first = view.getByRole("img", { name: "固定されたタブ" });
    expect(first).toHaveAttribute("data-refused");
    expect(first).not.toBe(before);
    view.rerender(strip(2));
    const second = view.getByRole("img", { name: "固定されたタブ" });
    expect(second).toHaveAttribute("data-refused");
    expect(second).not.toBe(first);
  });
});

describe("the strip's new-tab button", () => {
  it("is pressed once for one new tab, with nothing in between", () => {
    let pressed = 0;
    const view = render(
      <TabStrip
        label="tabs"
        tabs={[{ key: "a", icon: null, label: "a", current: true, title: "a" }]}
        onSelect={() => {}}
        onNew={() => {
          pressed += 1;
        }}
      />,
    );
    fireEvent.click(view.getByRole("button", { name: "新しいタブ" }));
    expect(pressed).toBe(1);
    expect(view.queryByRole("menu")).toBeNull();
  });

  it("dispatches the line the prefix's c runs: the picker on what opens in the new tab", () => {
    expect(paneKeyWords("c")).toEqual(["tab", "new", "--choose", "--focus"]);
    expect(paneKeyWords("c")).toBe(
      PANE_DEFAULT_KEYS.find((one) => one.keys === "<D-q>c")?.args,
    );
    // Its owner hands the strip that line and no other for a new tab.
    expect(
      /onNew=\{\(\) => \{\s*act\(paneKeyWords\("c"\)\);\s*\}\}/u.test(PANE_APP),
    ).toBe(true);
  });

  it("the empty page's way on is the prefix's c too, named with its keys: no second offer of its own", () => {
    const empty = PANE_APP.slice(
      PANE_APP.indexOf('title="何も開いていません"'),
    );
    const offer = empty.slice(0, empty.indexOf("/>"));
    expect(offer).toContain(
      '["pane", ...paneKeyWords("c")],\n                  keys,',
    );
    expect(
      /run: \(\) => \{\s*act\(paneKeyWords\("c"\)\);\s*\}/u.test(offer),
    ).toBe(true);
    expect(offer).not.toContain('act(["tab", "new"])');
  });

  it("a tab's close is the line the prefix's X runs, on the tab pressed", () => {
    expect(paneKeyWords("X")).toEqual(["close", "focused", "--scope", "tab"]);
    const paneId = aPaneId("r2");
    expect(closeTabWords(paneId)).toEqual(["close", paneId, "--scope", "tab"]);
    expect(PANE_APP).toMatch(
      /onClose=\{\(index\) => \{\s*const tab = strip\[index\];\s*if \(tab === undefined\) return;\s*act\(closeTabWords\(tab\.focusedId\)\);\s*\}\}/u,
    );
    let closed = -1;
    const view = render(
      <TabStrip
        label="tabs"
        tabs={["a", "b"].map((key, index) => ({
          key,
          icon: null,
          label: key,
          current: index === 0,
          title: key,
          close: { label: `close ${key}`, title: "close" },
        }))}
        onSelect={() => {}}
        onClose={(index) => {
          closed = index;
        }}
      />,
    );
    fireEvent.click(view.getByRole("button", { name: "close b" }));
    expect(closed).toBe(1);
  });
});

describe("a tab too narrow for its name", () => {
  it("cuts what its neighbours say too before what tells it from them", () => {
    const sheet = readFileSync(
      join(SRC, "shell/components/tabStrip/tabStrip.css"),
      "utf8",
    );
    expect(sheet).toMatch(
      /\.devhub-tab-tell \{\s*flex: 0 0 auto;\s*max-width: 100%;/u,
    );
  });
});
