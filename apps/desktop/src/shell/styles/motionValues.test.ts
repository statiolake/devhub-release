/**
 * A length that script needs where it reads no stylesheet (main) is the
 * token's.
 */
import { WORDS_AWAY } from "../pageDrops/dragPicture";
import { readFileSync } from "node:fs";
import {
  INNER_GROUP_MARGIN,
  INNER_TAB_GAP,
  INNER_TAB_MIN,
} from "../../model/innerTabs";
import { expect, it } from "vitest";
import { FAST_MOTION_MS, SLOWEST_MOTION_MS } from "../../model/hand";
import { SPACING } from "../agents/SmartButtons";
import { FLOAT_LINE } from "../../editor/page/floatParts";

const TOKENS = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");
const token = (name: string) =>
  new RegExp(`^  ${name}: ([^;]+);`, "mu").exec(TOKENS)?.[1];

it("script moves by the tokens' lengths", () => {
  expect({
    fast: `${String(FAST_MOTION_MS)}ms`,
    slowest: `${String(SLOWEST_MOTION_MS)}ms`,
  }).toEqual({
    fast: token("--motion-fast"),
    slowest: token("--motion-slower"),
  });
});

it("script measures by the stylesheet's sizes", () => {
  expect(`${String(WORDS_AWAY)}px`).toBe(token("--space-3"));
  // dock.css keeps this much over the Smart Buttons' first row.
  // The float's prose is set at this line (`float.css`).
  expect(`${String(FLOAT_LINE)}px`).toBe(token("--leading"));
  expect(`${String(SPACING.gap)}px`).toBe(token("--space-2"));
});

it("a page's tabs are fitted by the sizes the stylesheet draws them at", () => {
  const sheet = readFileSync(
    new URL("./innerTabs.css", import.meta.url),
    "utf8",
  );
  const said = (rule: string, property: string) =>
    new RegExp(`^\\.${rule} \\{[^}]*?^  ${property}: ([^;]+);`, "mu").exec(
      sheet,
    )?.[1];
  const space = Number.parseFloat(token("--space-3") ?? "");
  expect({
    least: said("mac-inner-tab", "min-width"),
    between: [said("mac-inner-tabs", "gap"), token("--row-gap")],
    beforeGroup: said("mac-inner-tabs-group", "margin-left"),
    half: space / 2,
  }).toEqual({
    least: `${String(INNER_TAB_MIN)}px`,
    between: ["var(--row-gap)", `${String(INNER_TAB_GAP)}px`],
    beforeGroup: "calc(var(--space-3) / 2)",
    half: INNER_GROUP_MARGIN,
  });
});
