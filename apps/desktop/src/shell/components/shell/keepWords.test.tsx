// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { keepWords } from "./keepWords";

afterEach(cleanup);

function kept(text: string): (string | null)[] {
  const { container } = render(<p>{keepWords(text)}</p>);
  expect(container.textContent).toBe(text);
  return [...container.querySelectorAll(".mac-word")].map(
    (word) => word.textContent,
  );
}

describe("the words a line never breaks inside", () => {
  it("are the keys and the options", () => {
    expect(kept(":pane split right --choose -u")).toEqual(["--choose", "-u"]);
    expect(kept("<D-q><D-t> と <C-w>n は同じキー")).toEqual([
      "<D-q><D-t>",
      "<C-w>",
    ]);
  });

  it("are not a path's or a name's parts", () => {
    expect(kept("/srv/-old/my-app の read-only")).toEqual([]);
  });
});
