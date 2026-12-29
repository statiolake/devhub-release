// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IconButton } from "./IconButton";

afterEach(cleanup);

describe("a button that is one glyph", () => {
  it("is a bar's button by its name alone", () => {
    render(
      <IconButton label="Back" onPress={vi.fn()}>
        <svg />
      </IconButton>,
    );
    expect(screen.getByRole("button", { name: "Back" }).outerHTML).toBe(
      '<button type="button" class="mac-icon-button" aria-label="Back" title="Back"><svg></svg></button>',
    );
  });

  it("says its tooltip, its size, its place, whether it is on and open, and that it is off", () => {
    const press = vi.fn();
    render(
      <IconButton
        label="Fold the work"
        tip="Fold"
        small
        className="there"
        pressed={false}
        expanded
        disabled
        onPress={press}
      >
        <svg />
      </IconButton>,
    );
    const button = screen.getByRole("button", { name: "Fold the work" });
    expect(button.outerHTML).toBe(
      '<button type="button" class="mac-icon-button there" data-size="small" aria-label="Fold the work" title="Fold" aria-pressed="false" aria-expanded="true" disabled=""><svg></svg></button>',
    );
    fireEvent.click(button);
    expect(press).not.toHaveBeenCalled();
  });

  it("keeps its press from what it stands on, only where that is pressed itself", () => {
    const under = vi.fn();
    const press = vi.fn();
    render(
      <div onClick={under}>
        <IconButton label="Apart" onPressable onPress={press}>
          <svg />
        </IconButton>
        <IconButton label="Plain" onPress={press}>
          <svg />
        </IconButton>
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Apart" }));
    expect(press).toHaveBeenCalledTimes(1);
    expect(under).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Plain" }));
    expect(press).toHaveBeenCalledTimes(2);
    expect(under).toHaveBeenCalledTimes(1);
  });
});
