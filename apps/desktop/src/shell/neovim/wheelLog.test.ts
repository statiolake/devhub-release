import { afterEach, describe, expect, it } from "vitest";
import { wheelLog } from "./wheelLog";

const g = globalThis as {
  __devhubWheelLog?: unknown[];
  localStorage?: unknown;
};

afterEach(() => {
  delete g.__devhubWheelLog;
});

describe("the wheel log", () => {
  it("keeps nothing unless asked for", () => {
    wheelLog({ dy: 4 });
    expect(g.__devhubWheelLog).toBeUndefined();
  });
});
