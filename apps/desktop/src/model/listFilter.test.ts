import { expect, it } from "vitest";
import { hasTypedWords } from "./listFilter.js";

it("finds what has every word typed, in any order, case and width", () => {
  const has = (typed: string) =>
    hasTypedWords(typed, "Docker MCP", undefined, "/home/user/ｗｏｒｋ");
  expect(has("")).toBe(true);
  expect(has("  ")).toBe(true);
  expect(has("mcp docker")).toBe(true);
  expect(has("ＤＯＣＫＥＲ　work")).toBe(true);
  expect(has("docker compose")).toBe(false);
});
