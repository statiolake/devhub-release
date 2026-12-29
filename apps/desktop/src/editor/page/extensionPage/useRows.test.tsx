// @vitest-environment jsdom
/**
 * The page's half page (`<C-d>`) says the rows in sight of the list or
 * the table with the keys (`useRows.ts`), and of no other.
 */

import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeOf } from "../../../model/fake.testKit";
import type { ExtensionPage } from "./surface";
import { useRows } from "./useRows";

const ROW = 20;

beforeEach(() => {
  // jsdom lays nothing out: a row is ROW high, a scroller as high as it says.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 100, ROW),
  );
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(
    function (this: Element) {
      return Number(this.getAttribute("data-height"));
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Rows({
  page,
  height,
  keyed,
}: {
  readonly page: ExtensionPage;
  readonly height: number;
  readonly keyed: boolean;
}) {
  const scroller = useRef<HTMLDivElement | null>(null);
  useRows(page, scroller, { at: 0, length: 1, keyed });
  return (
    <div ref={scroller} data-height={height}>
      <div data-index={0} />
    </div>
  );
}

it("says the rows in sight of the one with the keys, and follows them", () => {
  const said: number[] = [];
  const page = fakeOf<ExtensionPage>("ExtensionPage", {
    setRowsInSight: (rows: number) => {
      said.push(rows);
    },
  });
  const both = (keyed: "tall" | "short") => (
    <>
      <Rows page={page} height={40 * ROW} keyed={keyed === "tall"} />
      <Rows page={page} height={10 * ROW} keyed={keyed === "short"} />
    </>
  );
  const drawn = render(both("tall"));
  expect(said).toEqual([40]);
  drawn.rerender(both("short"));
  expect(said).toEqual([40, 10]);
});
