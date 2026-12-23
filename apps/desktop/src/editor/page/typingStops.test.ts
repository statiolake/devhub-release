// @vitest-environment jsdom
/**
 * Monaco's typing stops, in the Editor's page driven whole
 * (`controller.testKit.ts`): the person's typing has them, and keys they did
 * not type have none (`EngineCore.insert`).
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

it("., a macro and :normal: one step", async () => {
  expect(await undos(".", "ione two three<Esc>")).toBe(1);
  expect(await undos("@q", "qqione two three<Esc>q")).toBe(1);
  expect(
    await undos((e) => {
      e.line("normal ione two three");
    }),
  ).toBe(1);
});
