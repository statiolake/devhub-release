// @vitest-environment jsdom

/**
 * A path is truncated, never reordered: a box that runs from right to left
 * reorders the neutral characters a path is full of (`~/dev` drawn as
 * `dev/~`) unless a left-to-right mark stands at each end of them. So what is
 * asserted here is those marks, the order of the characters and which part is
 * allowed to give way, not any particular pixel width.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CutName, splitName } from "./CutName";
import { PathLabel, splitPath } from "./PathLabel";

describe("a path on one line", () => {
  afterEach(cleanup);

  it("reads in the order it was written, however short", () => {
    render(<PathLabel path="~/dev" />);
    expect(screen.getByLabelText("~/dev")).toHaveTextContent(/^~\/dev$/);
  });

  it("stands between left-to-right marks where its box runs the other way", () => {
    const sheet = readFileSync(
      join(__dirname, "../../styles/lists.css"),
      "utf8",
    );
    expect(sheet).toMatch(
      /\.mac-path-head,\s*\.mac-path-tail \{[^}]*direction: rtl/u,
    );
    expect(sheet).toMatch(
      /\.mac-path-head::before,\s*\.mac-path-head::after,\s*\.mac-path-tail::before,\s*\.mac-path-tail::after \{\s*content: "\\200e";/u,
    );
  });

  it("draws no part of an ellipsis for a head squeezed narrower than one, and never hides a head that short", () => {
    const { container } = render(
      <>
        <PathLabel path="src/shell/core1.ts" />
        <PathLabel path="~/dev" />
      </>,
    );
    const heads = [...container.querySelectorAll(".mac-path-head")];
    expect(heads.map((one) => one.hasAttribute("data-cut-whole"))).toEqual([
      true,
      false,
    ]);
    const sheet = readFileSync(
      join(__dirname, "../../styles/lists.css"),
      "utf8",
    );
    expect(sheet).toMatch(
      /\.mac-path-head\[data-cut-whole\] \{\s*clip-path: inset\(0 max\(0px, \(0\.85em - 100%\) \* 999\) 0 0\);/u,
    );
  });

  it("keeps the last segment out of the half that gives way", () => {
    // The head is the shrinkable element, so the folder's own name is the last
    // thing to be lost rather than the first.
    // The separator goes with the tail: `…/dev/github/devhub`.
    expect(splitPath("/Users/someone/dev/github/devhub")).toEqual({
      head: "/Users/someone/dev/github",
      tail: "/devhub",
    });
  });

  it("has nothing to give way when there is one segment", () => {
    expect(splitPath("devhub")).toEqual({ head: "", tail: "devhub" });
    expect(splitPath("/devhub")).toEqual({ head: "", tail: "/devhub" });
  });

  it("says the whole path once, to a reader and on hover", () => {
    render(<PathLabel path="/Users/someone/dev/github/devhub" />);
    const label = screen.getByLabelText("/Users/someone/dev/github/devhub");
    expect(label).toHaveAttribute("title", "/Users/someone/dev/github/devhub");
    // The parts are presentation; a reader must not hear the path split into
    // several announcements.
    expect([...label.children].every((one) => one.ariaHidden === "true")).toBe(
      true,
    );
  });

  it("keeps the extension of a name longer than its place, and how it begins", () => {
    expect(splitName("conversationTranscript.test.tsx")).toEqual({
      start: "conversationTransc",
      end: "ript.test.tsx",
    });
    expect(splitName("a-long-name-of-no-extension")).toEqual({
      start: "a-long-name-of-no-exten",
      end: "sion",
    });
    // Short: nothing to part. A dot file's whole name is no extension of nothing.
    expect(splitName("index.ts")).toEqual({ start: "", end: "index.ts" });
    expect(splitName(".gitignore")).toEqual({ start: "", end: ".gitignore" });
  });

  it("reads as one name, a part marked where it was", () => {
    render(
      <CutName
        name="conversationTranscript.tsx"
        draw={(text, at) => `${String(at)}[${text}]`}
      />,
    );
    expect(
      screen.getByLabelText("conversationTranscript.tsx"),
    ).toHaveTextContent("0[conversationTransc]18[ript.tsx]");
  });
});
