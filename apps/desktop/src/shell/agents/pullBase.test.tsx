// @vitest-environment jsdom

/*
 * Where a pull request is to merge (statiolake/project-items#245): its base
 * branch after its title wherever it is named — the item link in a line and
 * the row in a list — led by the repository only when it comes from another
 * one's fork. One definition of the words (`pullBase`).
 */
import { renderToStaticMarkup } from "react-dom/server";
import "@testing-library/jest-dom/vitest";
import { describe, expect, it } from "vitest";
import type { TaskPullWire } from "../../ipc/contract";
import { PullItemLink, PullRowView, pullBase } from "./ItemRow";

const PULL: TaskPullWire = {
  url: "https://github.com/acme/app/pull/42",
  repo: "acme/app",
  number: 42,
  title: "決済リトライ",
  state: "open",
};

function drawn(markup: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = markup;
  return host;
}

describe("a pull request's base", () => {
  it("is its branch, led by the repository only for one from a fork", () => {
    expect(pullBase(PULL)).toBeUndefined();
    expect(pullBase({ ...PULL, base: { branch: "develop" } })).toBe("develop");
    expect(
      pullBase({ ...PULL, base: { branch: "master", repo: "acme/app" } }),
    ).toBe("acme/app:master");
  });

  it("follows the title in its item link, and is said in the tooltip", () => {
    const link = drawn(
      renderToStaticMarkup(
        <PullItemLink
          pull={{ ...PULL, base: { branch: "develop" } }}
          menu={{}}
        />,
      ),
    ).querySelector<HTMLElement>(".mac-item-link")!;
    expect([...link.children].map((one) => one.className).slice(-2)).toEqual([
      "mac-item-link-title mac-item-link-label",
      "orchestrator-item-base",
    ]);
    expect(link.lastElementChild).toHaveTextContent(/^→ develop$/u);
    expect(link.title).toBe(
      "決済リトライ — マージ先: develop — https://github.com/acme/app/pull/42",
    );
  });

  it("is in its row's line of facts, in the same words", () => {
    const row = drawn(
      renderToStaticMarkup(
        <PullRowView
          pull={{ ...PULL, base: { branch: "master", repo: "acme/app" } }}
        />,
      ),
    );
    expect(row.querySelector('[title="マージ先"]')).toHaveTextContent(
      /^→ acme\/app:master$/u,
    );
  });

  it("is not said before it was read", () => {
    const html =
      renderToStaticMarkup(<PullItemLink pull={PULL} menu={{}} />) +
      renderToStaticMarkup(<PullRowView pull={PULL} />);
    expect(html).not.toContain("→");
    expect(html).not.toContain("マージ先");
  });
});
