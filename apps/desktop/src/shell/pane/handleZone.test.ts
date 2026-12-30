import { aPaneId } from "../../model/ids.testKit";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { asksForHandle, HANDLE_HEIGHT, keepsHandle } from "./handleZone";

/** Two cards side by side, a third under the second, 8 apart. */
const LEFT = { x: 8, y: 36, width: 400, height: 600 };
const RIGHT = { x: 416, y: 36, width: 400, height: 296 };
const UNDER = { x: 416, y: 340, width: 400, height: 296 };
const PANES = new Map([
  [aPaneId("left"), LEFT],
  [aPaneId("right"), RIGHT],
  [aPaneId("under"), UNDER],
]);

describe("the handle is asked for from the gap and the grip, never from the rest of the page", () => {
  it("asks over a card only on the grip in its top right corner", () => {
    for (const box of PANES.values())
      for (let x = box.x; x < box.x + box.width; x += 1)
        for (const y of [
          box.y,
          box.y + 7,
          box.y + 8,
          box.y + 27,
          box.y + 28,
          box.y + 47,
        ])
          expect(asksForHandle(PANES, { x, y }) !== undefined).toBe(
            x >= box.x + box.width - 28 &&
              x < box.x + box.width - 8 &&
              y >= box.y + 8 &&
              y < box.y + 28,
          );
  });

  it("asks above the corner and right of it, each card for itself", () => {
    expect(asksForHandle(PANES, { x: 380, y: 30 })).toBe("left");
    expect(asksForHandle(PANES, { x: 411, y: 60 })).toBe("left");
    expect(asksForHandle(PANES, { x: 760, y: 336 })).toBe("under");
    expect(asksForHandle(PANES, { x: 819, y: 32 })).toBe("right");
    // The rest of the top edge, and lower down the side, are only the gap.
    expect(asksForHandle(PANES, { x: 100, y: 30 })).toBeUndefined();
    expect(asksForHandle(PANES, { x: 411, y: 200 })).toBeUndefined();
  });

  it("stays while the pointer is in the corner, and goes once it is on the page below", () => {
    expect(keepsHandle(LEFT, { x: 380, y: 40 })).toBe(true);
    expect(keepsHandle(LEFT, { x: 380, y: 30 })).toBe(true);
    expect(keepsHandle(LEFT, { x: 380, y: 64 })).toBe(false);
    expect(keepsHandle(LEFT, { x: 200, y: 40 })).toBe(false);
  });
});

it("takes the handle to be as high as it is drawn", () => {
  const tokens = readFileSync("src/shell/styles/tokens.css", "utf8");
  expect(tokens).toContain(
    `--control-height-small: ${String(HANDLE_HEIGHT)}px;`,
  );
});
