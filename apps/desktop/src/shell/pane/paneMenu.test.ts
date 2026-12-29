/** The context menus of the tree: the keys' lines, under the keys' names. */

import { aPageId } from "../../model/ids.testKit";
import { commandLabel } from "../../model/commands";
import { describe, expect, it } from "vitest";
import { paneMenu, tabMenu } from "./paneMenu";

function ports() {
  const ran: unknown[] = [];
  return {
    ran,
    act: (...lines: readonly (readonly string[])[]) => {
      ran.push(...lines);
      return Promise.resolve();
    },
    command: (name: string) => {
      ran.push(name);
    },
  };
}

describe("a tab's menu", () => {
  it("runs what the keys run, on that tab's pane", async () => {
    const to = ports();
    const items = tabMenu(to, aPageId("r2"), {
      locked: false,
      first: true,
      last: false,
    });
    const run = async (id: string) => {
      to.ran.length = 0;
      await items.find((one) => one.id === id)!.run();
      return to.ran;
    };
    expect(await run("tab-rename")).toEqual([
      ["focus", "r2"],
      "rename_selection",
    ]);
    expect(await run("pane-X")).toEqual([["close", "r2", "--scope", "tab"]]);
    expect(await run("pane-v")).toEqual([
      ["focus", "r2"],
      ["split", "right", "--choose", "--focus"],
    ]);
    expect(await run("tab-reopen")).toEqual(["reopen_closed"]);
    expect(items.find((one) => one.id === "pane-P")!.enabled).toBe(false);
    expect(items.find((one) => one.id === "pane-N")!.enabled).toBeUndefined();
    for (const one of items) expect(one.label).toMatch(/[ぁ-ん]/);
  });

  it("offers a locked tab nothing the lock refuses", () => {
    expect(
      tabMenu(ports(), aPageId("r2"), {
        locked: true,
        first: false,
        last: true,
      }).map((one) => one.id),
    ).toEqual(["tab-rename", "tab-reopen"]);
  });
});

describe("a pane's menu", () => {
  it("splits and closes a pane alone, and zooms and moves one of several", () => {
    const ids = (alone: boolean) =>
      paneMenu(ports(), aPageId("r1"), { locked: false, alone }).map(
        (one) => one.id,
      );
    expect(ids(true)).toEqual(["pane-v", "pane-s", "pane-close"]);
    expect(ids(false)).toEqual([
      "pane-v",
      "pane-s",
      "pane-z",
      "pane-T",
      "pane-close",
    ]);
  });

  it("names what is a command as the command's control", () => {
    const label = (
      items: readonly { id: string; label: string }[],
      id: string,
    ) => items.find((one) => one.id === id)?.label;
    const pane = paneMenu(ports(), aPageId("r1"), {
      locked: false,
      alone: true,
    });
    expect(label(pane, "pane-close")).toBe(commandLabel("close_selection"));
    const tab = tabMenu(ports(), aPageId("r1"), {
      locked: true,
      first: true,
      last: true,
    });
    expect(label(tab, "tab-rename")).toBe(commandLabel("rename_selection"));
  });
});
