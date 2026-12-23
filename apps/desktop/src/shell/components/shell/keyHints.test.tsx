// @vitest-environment jsdom

/** The keys named where nothing is yet. */

import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { KeyHints } from "./KeyHints";

afterEach(cleanup);

it("lists each thing with its key, and leaves out one bound to nothing", () => {
  const { container } = render(
    <KeyHints
      hints={[
        { name: "開くものを選ぶ", keys: "<D-q>c" },
        { name: "コマンドライン", keys: undefined },
      ]}
    />,
  );
  expect(
    [...container.querySelectorAll("dt")].map((one) => one.textContent),
  ).toEqual(["開くものを選ぶ"]);
  expect(container.querySelector("dd")?.textContent).toMatch(/c$/);
});

it("draws nothing with no key bound", () => {
  const { container } = render(
    <KeyHints hints={[{ name: "コマンドライン", keys: undefined }]} />,
  );
  expect(container.childElementCount).toBe(0);
});
