import { expect, it } from "vitest";
import { looseBeyondTold, looseTold } from "./looseCommits.js";

it.each([
  ["none, nobody told", 0, undefined, 0],
  ["some, nobody told", 2, undefined, 2],
  ["as many as was told", 2, 2, 0],
  ["fewer than was told", 1, 2, 0],
  ["more than was told: all of them, for none says which is new", 3, 2, 3],
])("%s", (_case, commits, told, keeping) => {
  expect(
    looseBeyondTold(
      commits,
      looseTold(told === undefined ? {} : { looseTold: told }),
    ),
  ).toBe(keeping);
});
