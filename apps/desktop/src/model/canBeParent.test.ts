import { expect, it } from "vitest";
import { canBeParent } from "./trust.js";

it.each([
  ["/home/user/work", true],
  ["/", false],
  ["//", false],
  ["/.", false],
  ["/home/..", false],
  ["/home/user/", false],
  ["home", false],
])("everything under %s can be trusted at once: %s", (path, answer) => {
  expect(canBeParent(path)).toBe(answer);
});
