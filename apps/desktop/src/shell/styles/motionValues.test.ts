/**
 * A length or a curve that script needs where it reads no stylesheet (main,
 * a glide drawn frame by frame) is the token's.
 */
import { WORDS_AWAY } from "../pageDrops/dragPicture";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { SLOWEST_MOTION_MS } from "../../model/hand";
import { REVEAL_EASING_POINTS, REVEAL_MIN_MS } from "../agents/revealNode";

const TOKENS = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");
const token = (name: string) =>
  new RegExp(`^  ${name}: ([^;]+);`, "mu").exec(TOKENS)?.[1];

it("script moves by the tokens' lengths and curve", () => {
  expect({
    slowest: `${String(SLOWEST_MOTION_MS)}ms`,
    reveal: `${String(REVEAL_MIN_MS)}ms`,
    easing: `cubic-bezier(${REVEAL_EASING_POINTS.join(", ")})`,
  }).toEqual({
    slowest: token("--motion-slower"),
    reveal: token("--motion-slow"),
    easing: token("--ease-standard"),
  });
});

it("script measures by the stylesheet's sizes", () => {
  expect(`${String(WORDS_AWAY)}px`).toBe(token("--space-3"));
});
