// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ProgressMark } from "./DecorationViews";

const css = readFileSync("src/shell/neovim/neovim.css", "utf8");

afterEach(cleanup);

describe("a notification's progress mark", () => {
  it("turns the box around the drawing, never the svg or anything in it", () => {
    // An animated transform on an SVG element is not composited, so the main
    // thread would repaint every frame for as long as it turned.
    const { container } = render(
      <ProgressMark progress={{ percent: undefined, done: false }} />,
    );
    const turning = container.querySelectorAll(".nvim-toast-turning");
    expect(turning).toHaveLength(1);
    expect(turning[0]).toBeInstanceOf(HTMLElement);
    expect(turning[0]!.querySelector("svg circle")).not.toBeNull();
  });

  it("holds still once it says how far, or that it is done", () => {
    for (const progress of [
      { percent: 40, done: false },
      { percent: undefined, done: true },
    ]) {
      const { container } = render(<ProgressMark progress={progress} />);
      expect(container.querySelector(".nvim-toast-turning")).toBeNull();
      cleanup();
    }
  });

  it("holds still for a reader who asked for less motion", () => {
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{(?:[^{}]*\{[^{}]*\})*?\s*\.nvim-toast-turning \{\s*animation: none;/,
    );
  });
});
