/**
 * The motion tokens on a test's document, each as `tokens.css` says it.
 *
 * A test's document has no stylesheet, so `motionMs` reads 0 in it: nothing
 * lingers and nothing glides, and a test that is not about motion need not
 * wait one out. One that is wears the tokens it needs; where its
 * `matchMedia` answers that the person asked for less motion, it wears them
 * as they are then.
 */

import { vi } from "vitest";
import { readFileSync } from "node:fs";
import { REDUCED_MOTION, reducedMotion } from "./reducedMotion";
import { mediaWhere } from "./media.testKit";
import { fakeOf } from "../model/fake.testKit";

// Relative to the package, where vitest runs: in a page's test
// `new URL(…, import.meta.url)` is the asset's address on a server.
const css = readFileSync("src/shell/styles/tokens.css", "utf8").replace(
  /\/\*[\s\S]*?\*\//gu,
  "",
);
const at = css.indexOf(`@media ${REDUCED_MOTION}`);
const end = css.indexOf("\n}", at);
/** What the tokens are, and what they become under Reduce Motion. */
const ALWAYS = css.slice(0, at) + css.slice(end);
const REDUCED = css.slice(at, end);

let worn: string[] = [];

/** What `element.animate()` gives: held where it is, until the test says. */
export const anAnimation = () =>
  fakeOf<Animation>("Animation", {
    pause: vi.fn(),
    cancel: vi.fn(),
    addEventListener: vi.fn(),
    onfinish: null,
    currentTime: null,
  });

/** The page's own answer (`test/sharedPage.ts`: the person asked nothing). */
let asked: typeof window.matchMedia | undefined;

/** The person asked for less motion, until `shedMotion`; `false` that they did not. */
export function lessMotion(less = true): void {
  asked ??= window.matchMedia;
  window.matchMedia = mediaWhere((query) => less && query === REDUCED_MOTION);
}

/** Puts `names` on the document: every motion token when none is named. */
export function wearMotion(...names: readonly string[]): void {
  for (const sheet of reducedMotion() ? [ALWAYS, REDUCED] : [ALWAYS])
    for (const [, name, value] of sheet.matchAll(
      /^\s+(--(?:motion|ease)-[a-z-]+):\s*([^;]+);/gmu,
    )) {
      if (names.length > 0 && !names.includes(name!)) continue;
      document.documentElement.style.setProperty(name!, value!);
      worn.push(name!);
    }
}

/** Takes them off again, and what the person asked. */
export function shedMotion(): void {
  for (const name of worn) document.documentElement.style.removeProperty(name);
  worn = [];
  if (asked) window.matchMedia = asked;
  asked = undefined;
}
