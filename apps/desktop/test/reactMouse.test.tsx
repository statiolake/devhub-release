// @vitest-environment jsdom

/** A button a test left down is up again before the next one. */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { releaseMouse } from "./reactMouse.js";

afterEach(cleanup);

/** Whether a field drawn now says where its caret is put. */
const tells = () => {
  const heard = vi.fn();
  render(<textarea defaultValue="words" onSelect={heard} />);
  const field = screen.getByRole<HTMLTextAreaElement>("textbox");
  field.focus();
  heard.mockClear();
  field.setSelectionRange(2, 2);
  fireEvent.select(field);
  cleanup();
  return heard.mock.calls.length > 0;
};

describe("a mouse button a test left down", () => {
  it("is up again after it", async () => {
    expect(tells()).toBe(true);
    render(<p>pressed</p>);
    fireEvent.mouseDown(screen.getByText("pressed"));
    cleanup();
    // React takes every selection for one still being dragged.
    expect(tells()).toBe(false);
    await releaseMouse();
    expect(tells()).toBe(true);
  });
});
