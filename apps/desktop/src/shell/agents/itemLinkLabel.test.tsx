// @vitest-environment jsdom
/*
 * An item link's label (#262): the one part its underline marks — the title,
 * or the reference as written while no title is known. Everything else in
 * the link (its glyph, the number beside a title, the facts after it) is
 * not the label.
 */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { TaskIssueWire, TaskPullWire } from "../../ipc/contract";
import { IssueItemLink, ItemLink, PullItemLink } from "./ItemRow";

const MENU = { open: () => undefined };

function labels(root: HTMLElement): (string | null)[] {
  return [...root.querySelectorAll(".mac-item-link-label")].map(
    (one) => one.textContent,
  );
}

describe("an item link's label", () => {
  it("is the title alone: not the number, the lane, the assignees or the base", () => {
    const issue: TaskIssueWire = {
      url: "https://github.com/acme/app/issues/5",
      repo: "acme/app",
      number: 5,
      title: "移行を直す",
      state: "open",
      lanes: ["In Progress"],
      assignees: ["alice"],
    };
    const pull: TaskPullWire = {
      url: "https://github.com/acme/app/pull/7",
      repo: "acme/app",
      number: 7,
      title: "Fix the migration",
      state: "open",
      base: { branch: "develop" },
    };
    const one = render(<IssueItemLink issue={issue} menu={MENU} />);
    expect(labels(one.container)).toEqual(["移行を直す"]);
    expect(one.container.querySelectorAll("a")).toHaveLength(1);
    expect(one.container.querySelector("a")!.textContent).toContain(
      "In Progress",
    );
    const two = render(<PullItemLink pull={pull} menu={MENU} />);
    expect(labels(two.container)).toEqual(["Fix the migration"]);
    expect(two.container.querySelector("a")!.textContent).toContain(
      "→ develop",
    );
  });

  it("is the reference as written while no title is known", () => {
    const { container } = render(
      <ItemLink
        url="https://github.com/acme/app/issues/9"
        glyph="issueOpen"
        state={undefined}
        number="acme/app#9"
        title={undefined}
        menu={MENU}
      />,
    );
    expect(labels(container)).toEqual(["acme/app#9"]);
  });
});
