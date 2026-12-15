import { describe, expect, it } from "vitest";
import { AttachHold } from "./attachHold";

describe("what is typed while a terminal's view is coming", () => {
  it("is kept in order across attempts, and handed to the view once", () => {
    const hold = new AttachHold<string>();
    hold.begin();
    expect(hold.hold("c")).toBe(true);
    // The attach was refused as stale and is made again: the same wait.
    hold.begin();
    expect(hold.hold("l")).toBe(true);
    expect(hold.take()).toEqual(["c", "l"]);
    expect(hold.take()).toEqual([]);
  });

  it("keeps nothing while no view is coming", () => {
    const hold = new AttachHold<string>();
    expect(hold.hold("a")).toBe(false);
    hold.begin();
    hold.hold("b");
    // The attach failed for good: typed at a terminal that says so.
    hold.end();
    expect(hold.hold("c")).toBe(false);
    hold.begin();
    expect(hold.take()).toEqual([]);
  });
});
