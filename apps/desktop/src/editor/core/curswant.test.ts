/**
 * Curswant is measured by the command that needs it, never where cursors
 * are put (`Engine.placesToSet`, as Vim's `w_set_curswant`): a window can
 * start in a page that is not laid out (a hidden Editor made again), where
 * nothing can be measured (`ViewGeometry` throws), and it is no anomaly.
 */

import { afterEach, describe, it, vi } from "vitest";
import { FakeView } from "./fakeView.testKit";
import { vim } from "./vim.testKit";

afterEach(() => {
  vi.restoreAllMocks();
});

/** The view, laid out only once `laidOut.now`: before, it measures nothing. */
function notLaidOut() {
  const laidOut = { now: false };
  const xOf = FakeView.prototype.xOf;
  vi.spyOn(FakeView.prototype, "xOf").mockImplementation(function (
    this: FakeView,
    p,
  ) {
    if (!laidOut.now) throw new Error("ViewGeometry: not laid out");
    return xOf.call(this, p);
  });
  return laidOut;
}

describe("curswant", () => {
  it("is not measured where a window starts: one that is not laid out starts", () => {
    const laidOut = notLaidOut();
    const v = vim("abc\nab|cdef\nx\nabcdef");
    laidOut.now = true;
    // Measured by `j`, where the cursor is: column 3 kept past the short line.
    v.keys("jj").is("abc\nabcdef\nx\nab|cdef");
  });

  it("set by a click or an undo, is measured where the cursor is when a command needs it", () => {
    const v = vim("|abcdef\nx\nabcdef");
    v.keys("4lx").is("abcd|f\nx\nabcdef");
    v.keys("0u").is("abcd|ef\nx\nabcdef");
    v.keys("jj").is("abcdef\nx\nabcd|ef");
  });
});
