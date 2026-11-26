// @vitest-environment jsdom

/**
 * The quiet lanes are picked by name, from the lanes DevHub read on each
 * registered Project; a lane is stored with its option's id, so a rename on
 * GitHub still matches. A lane written by name in settings.toml shows
 * ticked; with no Project readable, the row says why.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { QuietLaneOptionsWire } from "../ipc/settings";
import { QuietLanesRow, type QuietLane } from "./QuietLanesRow";

afterEach(cleanup);

const READ: QuietLaneOptionsWire = {
  kind: "read",
  projects: [
    {
      project: "acme/7",
      title: "Roadmap",
      lanes: [
        { id: "o1", name: "Todo" },
        { id: "o2", name: "ほぼ完了" },
      ],
    },
  ],
};

function row(lanes: readonly QuietLane[], read: QuietLaneOptionsWire = READ) {
  const onChange = vi.fn();
  render(
    <QuietLanesRow
      lanes={lanes}
      options={() => Promise.resolve(read)}
      onChange={onChange}
    />,
  );
  return onChange;
}

describe("the quiet lanes row", () => {
  it("offers each Project's lanes by name, and keeps a ticked one with its option's id", async () => {
    const onChange = row([]);
    const box = await screen.findByRole("checkbox", { name: "ほぼ完了" });
    expect(screen.getByText("Roadmap")).toBeVisible();
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith([
      { project: "acme/7", status: "ほぼ完了", option: "o2" },
    ]);
  });

  it("shows a lane written by name ticked, and one of no Project read apart, to be taken off", async () => {
    const onChange = row([
      { project: "acme/7", status: "ほぼ完了" },
      { project: "other/1", status: "Later" },
    ]);
    expect(
      await screen.findByRole("checkbox", { name: "ほぼ完了" }),
    ).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Todo" })).not.toBeChecked();
    const gone = screen.getByRole("checkbox", { name: /Later/u });
    expect(gone).toBeChecked();
    fireEvent.click(gone);
    expect(onChange).toHaveBeenCalledWith([
      { project: "acme/7", status: "ほぼ完了" },
    ]);
  });

  it("says why there is nothing to pick, instead of an empty picker", async () => {
    row([], { kind: "unavailable", reason: "No Project is registered." });
    expect(await screen.findByRole("note")).toHaveTextContent(
      "No Project is registered.",
    );
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("names itself as the list it edits, as the blocking lanes do", async () => {
    const onChange = vi.fn();
    render(
      <QuietLanesRow
        label="Blocking lanes"
        lanes={[]}
        options={() => Promise.resolve(READ)}
        onChange={onChange}
      />,
    );
    expect(
      await screen.findByRole("group", { name: "Blocking lanes" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("checkbox", { name: "Todo" }));
    expect(onChange).toHaveBeenCalledWith([
      { project: "acme/7", status: "Todo", option: "o1" },
    ]);
  });

  it("keeps one in-progress lane per Project: ticking one replaces the other", async () => {
    const onChange = vi.fn();
    render(
      <QuietLanesRow
        label="In-progress lanes"
        single
        lanes={[
          { project: "acme/7", status: "Todo", option: "o1" },
          { project: "other/1", status: "Doing" },
        ]}
        options={() => Promise.resolve(READ)}
        onChange={onChange}
      />,
    );
    fireEvent.click(await screen.findByRole("checkbox", { name: "ほぼ完了" }));
    expect(onChange).toHaveBeenCalledWith([
      { project: "other/1", status: "Doing" },
      { project: "acme/7", status: "ほぼ完了", option: "o2" },
    ]);
  });
});
