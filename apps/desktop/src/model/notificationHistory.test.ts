import { describe, expect, it } from "vitest";
import { historyPress, historyPressed } from "./notificationHistory.js";

describe("the notification history: the notices this run", () => {
  it("says which button of which entry was pressed as one answer, and reads it back", () => {
    expect(historyPressed(historyPress(0, 0))).toEqual({ row: 0, action: 0 });
    expect(historyPressed(historyPress(7, 2))).toEqual({ row: 7, action: 2 });
    // A history closed with nothing pressed names no button.
    expect(historyPressed(-1)).toBeUndefined();
  });
});
