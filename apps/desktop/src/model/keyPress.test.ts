import { expect, it } from "vitest";
import { pressesControl } from "./keyPress.js";

const key = (name: string, more: object = {}) => ({
  key: name,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  repeat: false,
  ...more,
});

it("Return and Space press a control once, held or not, and a chord never does", () => {
  expect(pressesControl(key("Enter"))).toBe("press");
  expect(pressesControl(key(" "))).toBe("press");
  expect(pressesControl(key("Enter", { repeat: true }))).toBe("held");
  expect(pressesControl(key("Enter", { metaKey: true }))).toBeUndefined();
  expect(pressesControl(key("a"))).toBeUndefined();
});
