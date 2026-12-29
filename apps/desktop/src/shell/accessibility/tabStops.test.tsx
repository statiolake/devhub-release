// @vitest-environment jsdom

/** Everything that stands over the rest keeps Tab in itself: what is behind has no keys. */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { ReactElement } from "react";
import { Sheet } from "../../web/Sheet";
import { Dialog } from "../components/shell/Dialog";
import { Panel } from "../components/shell/Panel";
import { Lightbox } from "../conversation/Lightbox";

afterEach(cleanup);

const nothing = () => undefined;
const TWO = (
  <>
    <button type="button">first</button>
    <button type="button">last</button>
  </>
);
const OVER: Readonly<Record<string, ReactElement>> = {
  dialog: (
    <Dialog title="t" answers={{}} onChoose={nothing} onCancel={nothing}>
      {TWO}
    </Dialog>
  ),
  panel: (
    <Panel name={{ label: "t" }} className="" onClose={nothing}>
      {TWO}
    </Panel>
  ),
  "picture opened large": (
    <Lightbox label="t" onClose={nothing}>
      {TWO}
    </Lightbox>
  ),
  "phone's sheet": (
    <Sheet className="" onClose={nothing}>
      {TWO}
    </Sheet>
  ),
};

it.each(Object.keys(OVER))("goes round the stops of a %s", (kind) => {
  render(
    <>
      <button type="button">behind</button>
      {OVER[kind]}
    </>,
  );
  const over = screen.getByText("first").closest<HTMLElement>("[aria-modal]")!;
  const stops = [...over.querySelectorAll("button")];
  stops.at(-1)!.focus();
  fireEvent.keyDown(document.activeElement!, { key: "Tab" });
  expect(stops[0]).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
  expect(stops.at(-1)).toHaveFocus();
});
