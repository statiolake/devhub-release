import type { GridSize } from "../../../model/geometry";
import { describe, expect, it } from "vitest";

import { GridFit } from "./gridFit";

function world() {
  const state = { rows: 40, ready: false };
  const sent: GridSize[] = [];
  const fit = new GridFit(
    () => ({ cols: 100, rows: state.rows }),
    () => state.ready,
    (size) => sent.push(size),
  );
  return { state, sent, fit };
}

describe("the size a control client is told", () => {
  it("sends a shrink seen during an attach once the client is there", () => {
    const { state, sent, fit } = world();
    expect(fit.attaching().rows).toBe(40);
    // The window strip appears before the attach is answered.
    state.rows = 38;
    fit.fit();
    expect(sent).toEqual([]);
    state.ready = true;
    fit.fit();
    expect(sent).toEqual([{ cols: 100, rows: 38 }]);
  });

  it("sends a size once", () => {
    const { state, sent, fit } = world();
    fit.attaching();
    state.ready = true;
    fit.fit();
    state.rows = 30;
    fit.fit();
    fit.fit();
    expect(sent).toEqual([{ cols: 100, rows: 30 }]);
  });
});
