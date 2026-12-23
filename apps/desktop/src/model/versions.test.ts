import { expect, it } from "vitest";

import { atLeast } from "./versions.js";

it("compares a version number by number", () => {
  expect(atLeast("2.1.223", [2, 1, 223])).toBe(true);
  expect(atLeast("2.1.99", [2, 1, 223])).toBe(false);
  expect(atLeast("3.0.0-beta", [2, 1, 223])).toBe(true);
  expect(atLeast("2.0.900", [2, 1, 0])).toBe(false);
  expect(atLeast("next", [0, 0, 0])).toBe(false);
  expect(atLeast(undefined, [0, 0, 0])).toBe(false);
});
