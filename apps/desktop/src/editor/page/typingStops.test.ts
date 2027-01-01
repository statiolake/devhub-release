// @vitest-environment jsdom
/**
 * Monaco's typing stops (`EngineCore.insert`), in the Editor's page driven
 * whole.
 */

import { expect, it } from "vitest";
import { TestEditor, A, pageUnderJsdom } from "./controller.testKit";

pageUnderJsdom();

/** How many `u` give the text before `keys` back. */
async function undos(
  keys: string | ((e: TestEditor) => void),
  first = "",
): Promise<number> {
  const e = new TestEditor({ files: { [A]: "x" } });
  await e.open(A);
  if (first !== "") e.keys(first);
  const before = e.text;
  if (typeof keys === "string") e.keys(keys);
  else keys(e);
  expect(e.text).not.toBe(before);
  for (let n = 1; n < 9; n++) {
    e.keys("u");
    if (e.text === before) return n;
  }
  throw new Error("the text never came back");
}

it("typed: a step a word", async () => {
  expect(await undos("ione two three<Esc>")).toBeGreaterThan(1);
});

it.each(["cwone<Esc>", "oone<Esc>"])(
  "typed after what the command changed: one step with it (%s)",
  async (keys) => {
    expect(await undos(keys)).toBe(1);
  },
);

it("only the first stop is left out", async () => {
  expect(await undos("cwone two three<Esc>")).toBeGreaterThan(1);
});

it("the step after it has its own", async () => {
  expect(await undos("ccone<Esc>ione<Esc>")).toBe(2);
});

it("a key that ends the step ends it here too", async () => {
  expect(await undos("cwone<Left>two<Esc>")).toBe(2);
});

it.each([
  [".", "ione two three<Esc>"],
  ["@q", "qqione two three<Esc>q"],
])("repeated with %s: one step", async (keys, first) => {
  expect(await undos(keys, first)).toBe(1);
});

it(":normal: one step", async () => {
  expect(
    await undos((e) => {
      e.line("normal ione two three");
    }),
  ).toBe(1);
});
