// @vitest-environment jsdom
/*
 * An item link's label: the one part its underline marks — the title,
 * or the reference as written while no title is known. Everything else in
 * the link (its glyph, the number beside a title, the facts after it) is
 * not the label.
 */
import { knownItem, pullState } from "../../model/github.testKit";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IssueItemLink, ItemLink, PullItemLink } from "./ItemRow";

const MENU = { open: () => undefined };

function labels(root: HTMLElement): (string | null)[] {
  return [...root.querySelectorAll(".mac-item-link-label")].map(
    (one) => one.textContent,
  );
}

describe("an item link's label", () => {
  it("is the title alone: not the number, the lane, the assignees or the base", () => {
    const issue = knownItem("https://github.com/acme/app/issues/5", {
      title: "移行を直す",
      boards: [{ ref: "acme/7", lane: "In Progress" }],
      assignees: ["alice"],
    });
    const pull = knownItem("https://github.com/acme/app/pull/7", {
      title: "Fix the migration",
      pull: pullState({ base: "develop" }),
    });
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
