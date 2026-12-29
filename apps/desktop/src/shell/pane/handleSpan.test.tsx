// @vitest-environment jsdom

/**
 * A row under a pane's handle keeps the handle's widest clear
 * (`--handle-span`, `tokens.css`): the handle with everything it can hold
 * is no wider than that, and a page's own tabs end an inset short of it. So no tab reaches the handle's box.
 */

import { aPageId } from "../../model/ids.testKit";
import { cleanup, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { PaneHandle } from "./PaneHandle";
import { readSheet } from "../../../test/sheet";

afterEach(cleanup);

const TOKENS = readFileSync("src/shell/styles/tokens.css", "utf8");
const px = (name: string): number => {
  const value = new RegExp(`${name}:\\s*([0-9.]+)px`, "u").exec(TOKENS)?.[1];
  if (value === undefined) throw new Error(`${name} is not a length`);
  return Number(value);
};

describe("the handle's span", () => {
  it("holds the handle at its widest", () => {
    const drawn = render(
      <PaneHandle
        pane={aPageId("p1")}
        style={{}}
        near
        beneath="terminal"
        shared
        zoomed
        broadcast
        locked={false}
        bound
        dragged={false}
        act={() => undefined}
        onGrip={() => undefined}
      />,
    );
    const handle = drawn.container.querySelector(".pane-handle");
    if (handle === null) throw new Error("no handle");
    // Each thing in it is one small control wide; the stack's mark also
    // holds the glyph of the page beneath, 2 from its own (`panePage.css`).
    const widest =
      handle.children.length * px("--control-height-small") +
      (handle.querySelector(".pane-handle-stack") === null
        ? 0
        : px("--icon-size-small") + 2);
    expect(widest).toBeLessThanOrEqual(px("--handle-span"));
  });

  it("is what a page's own tabs keep clear, and an inset", () => {
    const css = readSheet("src/shell/styles/macos.css");
    const rule = /\.mac-inner-tabs \{[^}]*\}/u.exec(css)?.[0] ?? "";
    expect(rule.replace(/\s+/gu, " ")).toMatch(
      /padding: 0 calc\(var\(--handle-span\) \+ var\(--inset\)[^;]*\) 0 var\(--inset\);/u,
    );
  });

  // Seen in use: 戻る closed the whole pane, and was refused while the
  // terminal beneath ran the command that had opened the page.
  it("takes only the page on top away with 戻る", () => {
    const said: (readonly string[])[] = [];
    const drawn = render(
      <PaneHandle
        pane={aPageId("p1")}
        style={{}}
        near
        beneath="terminal"
        shared={false}
        zoomed={false}
        broadcast={false}
        locked={false}
        bound={false}
        dragged={false}
        act={(words) => said.push(words)}
      />,
    );
    drawn.container
      .querySelector<HTMLButtonElement>("[data-act='back']")
      ?.click();
    expect(said).toEqual([["close", "p1", "--top"]]);
  });
});
