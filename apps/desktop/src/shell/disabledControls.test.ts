// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { installDisabledControlGuard } from "./disabledControls";

function pressOn(element: Element): MouseEvent {
  const event = new MouseEvent("mousedown", {
    button: 0,
    bubbles: true,
    cancelable: true,
  });
  element.dispatchEvent(event);
  return event;
}

describe("a press on a disabled control", () => {
  let remove: () => void = () => undefined;
  afterEach(() => {
    remove();
    document.body.replaceChildren();
  });

  it("moves no focus: its mousedown is cancelled, on the control and on what it holds", () => {
    remove = installDisabledControlGuard(document);
    document.body.innerHTML =
      "<button id='off' disabled><span id='mark'></span></button>" +
      "<div id='said' aria-disabled='true'></div><button id='on'></button>";
    const at = (id: string) => document.getElementById(id)!;
    expect(pressOn(at("mark")).defaultPrevented).toBe(true);
    expect(pressOn(at("said")).defaultPrevented).toBe(true);
    expect(pressOn(at("on")).defaultPrevented).toBe(false);
    expect(pressOn(document.body).defaultPrevented).toBe(false);
  });
});
