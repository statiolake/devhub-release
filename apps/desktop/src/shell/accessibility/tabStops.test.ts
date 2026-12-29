// @vitest-environment jsdom

/** What Tab goes to in a part of a page. */

import { expect, it } from "vitest";
import { tabStops } from "./tabStops";

it("is what takes the keys, links too, not what is disabled or a roving set's other members", () => {
  const part = document.createElement("div");
  part.innerHTML = `
    <a id="link" href="#x"></a><a id="no-address"></a>
    <button id="button"></button><button id="off" disabled></button>
    <button id="roving" tabindex="-1"></button><input id="field" />
    <div id="row" tabindex="0"></div><div id="plain"></div>`;
  expect(tabStops(part).map((one) => one.id)).toEqual([
    "link",
    "button",
    "field",
    "row",
  ]);
});
