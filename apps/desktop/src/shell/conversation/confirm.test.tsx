// @vitest-environment jsdom

/** Asking once more in place (`Confirm.tsx`): its order, its fills, its keys. */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Confirm } from "./Confirm";

afterEach(cleanup);

const onAct = vi.fn();
const outer = vi.fn();

function Asker() {
  const [asking, setAsking] = useState(false);
  return (
    <div onKeyDown={(event) => outer(event.key)}>
      <button type="button" onClick={() => setAsking(true)}>
        開く
      </button>
      {asking ? (
        <Confirm
          label="停止"
          note="停止しますか？"
          act="停止"
          onAct={() => {
            onAct();
            setAsking(false);
          }}
          onCancel={() => setAsking(false)}
        />
      ) : null}
    </div>
  );
}

function ask() {
  render(<Asker />);
  const opener = screen.getByRole("button", { name: "開く" });
  opener.focus();
  fireEvent.click(opener);
  return opener;
}

describe("asking once more in place", () => {
  it("has the act first in the error's fill, and Cancel last, the primary, with the keyboard", () => {
    ask();
    const buttons = [
      ...screen.getByRole("group", { name: "停止" }).querySelectorAll("button"),
    ];
    expect(buttons.map((one) => one.textContent)).toEqual([
      "停止",
      "キャンセル",
    ]);
    expect(buttons[0]).toHaveAttribute("data-kind", "destructive");
    expect(buttons[1]).toHaveAttribute("data-kind", "primary");
    expect(buttons[1]).toHaveFocus();
  });

  it("gives up on Escape, which goes no further, and hands the keyboard back", () => {
    const opener = ask();
    outer.mockClear();
    fireEvent.keyDown(screen.getByRole("button", { name: "キャンセル" }), {
      key: "Escape",
    });
    expect(screen.queryByRole("group")).toBeNull();
    expect(outer).not.toHaveBeenCalled();
    expect(onAct).not.toHaveBeenCalled();
    expect(opener).toHaveFocus();
  });

  it("does not take the Return that asked, still held, as an answer", () => {
    ask();
    const held = fireEvent.keyDown(
      screen.getByRole("button", { name: "キャンセル" }),
      { key: "Enter", repeat: true },
    );
    expect(held).toBe(false);
    expect(screen.getByRole("group", { name: "停止" })).toBeInTheDocument();
  });
});
