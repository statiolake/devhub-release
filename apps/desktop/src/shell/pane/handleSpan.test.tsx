// @vitest-environment jsdom

/**
 * What a page has in its pane's top right corner makes room for the handle
 * (`docs/design-language.md`, "The page's corner").
 */

import { aPaneId } from "../../model/ids.testKit";
import { cleanup, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { PaneHandle } from "./PaneHandle";
import {
  readSheet,
  rulesOf,
  selectorsOf,
  stylesheets,
} from "../../../test/sheet";
import { HANDLE_HEIGHT } from "./handleZone";
import { PANE_INSET } from "../../model/windowLayout";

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
        paneId={aPaneId("p1")}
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

  it("and the inset are a row's room, at most half of the row", () => {
    expect(TOKENS).toContain(
      "--handle-room: min(calc(var(--handle-span) + var(--inset)), 50%);",
    );
  });

  it("has a line as low as the handle, an inset over it and one under", () => {
    expect(px("--control-height-small")).toBe(HANDLE_HEIGHT);
    expect(px("--space-2")).toBe(PANE_INSET);
    expect(TOKENS).toMatch(/--inset: var\(--space-2\);/u);
    expect(TOKENS).toContain(
      "--handle-line: calc(2 * var(--inset) + var(--control-height-small));",
    );
  });

  const RULES = stylesheets("src").flatMap((path) => rulesOf(readSheet(path)));
  const says = (selector: string, property: string): string[] =>
    RULES.filter((rule) =>
      selectorsOf(rule.selector).some((one) => one.trim().endsWith(selector)),
    ).flatMap((rule) =>
      [...rule.body.matchAll(/([\w-]+):\s*([^;]+);/gu)]
        .filter(([, name]) => name === property)
        .map(([, , value]) => value!),
    );

  it.each([
    [".mac-inner-tabs", "padding"],
    [".group-members", "padding"],
    [".ended-conversation-head", "padding"],
    [".lsp-trace-bar:first-child", "padding-inline-end"],
    [
      '.conversation-subagent-pane[data-place="maximized"] > .conversation-subagent-pane-header',
      "padding-inline-end",
    ],
    [
      '.conversation-sash[data-axis="row"] + .conversation-subagent-pane > .conversation-subagent-pane-header',
      "padding-inline-end",
    ],
    [
      '.devhub-extension-page-pane:last-child > [data-type="toolbar"] > .mac-toolbar',
      "padding-inline-end",
    ],
  ])("a row across a page's top ends before it: %s", (selector, property) => {
    expect(says(selector, property).join(" ")).toContain("var(--handle-room)");
  });

  it.each([
    [".conversation-transcript", "padding"],
    [".find-bar", "top"],
    [".orchestrator-request-composer", "top"],
    [".orchestrator-graph-fit", "margin"],
    [".orchestrator-graph", "scroll-padding-top"],
  ])(
    "anything else in the corner starts under it: %s",
    (selector, property) => {
      expect(says(selector, property).join(" ")).toContain(
        "var(--handle-line)",
      );
    },
  );

  // Seen in use: 戻る closed the whole pane, and was refused while the
  // terminal beneath ran the command that had opened the page.
  it("takes only the page on top away with 戻る", () => {
    const said: (readonly string[])[] = [];
    const drawn = render(
      <PaneHandle
        paneId={aPaneId("p1")}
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
