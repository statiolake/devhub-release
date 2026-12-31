import { aPaneId } from "../../model/ids.testKit";
import { afterEach, describe, expect, it } from "vitest";
import {
  DROP_SETTLE_MS,
  forgetDropOrigin,
  noteDropOrigin,
  takeDropOrigin,
} from "./paneDropOrigin";

const GHOST = { left: 300, top: 120, right: 540, bottom: 148 };

afterEach(() => {
  forgetDropOrigin();
});

describe("where a dropped pane starts from", () => {
  it("is where the drag was last seen, for the change its drop made, once", () => {
    noteDropOrigin(aPaneId("p2"), GHOST, 1000);
    expect(takeDropOrigin(1040)).toEqual({ paneId: "p2", rect: GHOST });
    expect(takeDropOrigin(1041)).toBeUndefined();
  });

  it("is not a later change's: a drop that changed nothing is forgotten", () => {
    noteDropOrigin(aPaneId("p2"), GHOST, 1000);
    expect(takeDropOrigin(1000 + DROP_SETTLE_MS + 1)).toBeUndefined();
    // And the stale note does not wait for the change after that.
    expect(takeDropOrigin(1000 + DROP_SETTLE_MS + 2)).toBeUndefined();
  });

  it("is nothing once another drag begins", () => {
    noteDropOrigin(aPaneId("p2"), GHOST, 1000);
    forgetDropOrigin();
    expect(takeDropOrigin(1001)).toBeUndefined();
  });
});
