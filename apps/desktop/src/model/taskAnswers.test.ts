import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { answerOf, readTable, worlds } from "./taskAnswers.testKit.js";

it("answers of a task, over every fact and every two of them, what the table says", () => {
  const table = readTable(
    readFileSync(new URL("./taskAnswers.pin.txt", import.meta.url), "utf8"),
  );
  const names = new Set<string>();
  const differs: string[] = [];
  for (const [name, world] of worlds()) {
    names.add(name);
    const answer = answerOf(world);
    if (table.get(name) !== answer)
      differs.push(
        `${name}\n  was: ${table.get(name) ?? "-"}\n  now: ${answer}`,
      );
  }
  expect(differs.join("\n")).toBe("");
  expect([...table.keys()].filter((name) => !names.has(name))).toEqual([]);
});
