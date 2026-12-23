// @vitest-environment jsdom

/**
 * Issue and pull request references in the conversation as links to GitHub:
 * a bare `#12` in the Agent's Workspace's repository, `owner/repo#12` as
 * written, opened in the default browser.
 */

import { knownItem, pullState } from "../../model/github.testKit";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { WorkspaceRepositoryWire } from "../../ipc/repositoryStatus";
import {
  IssueLink,
  IssuePlaceProvider,
  issuePlaceOf,
  type IssuePlace,
} from "./issueLinks";
import { ConversationActionsProvider } from "./ConversationContext";
import { ItemKinds, ItemKindsProvider } from "./itemKinds";
import {
  draw,
  entry,
  fakeActions,
  installResizeObserver,
} from "./surface.testKit";
import {
  assistant,
  entryEvent,
  tool,
  foldedTranscript,
} from "./transcripts.fixture";

beforeAll(installResizeObserver);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const WIDGET: IssuePlace = {
  current: { owner: "example", repository: "widget" },
  known: [
    { owner: "example", repository: "widget" },
    { owner: "acme", repository: "tracker" },
  ],
  items: new Map([[128, { title: "Tidy the sidebar", kind: "issue" }]]),
};

function links(): readonly HTMLAnchorElement[] {
  return [...document.querySelectorAll<HTMLAnchorElement>(".mac-item-link")];
}

function said(text: string) {
  return foldedTranscript([entryEvent(assistant("a1", text))]);
}

describe("a reference in the Agent's prose", () => {
  it("links a bare #12 into the Workspace's repository, and owner/repo#12 as written", () => {
    draw(
      said("Fixed #128 and #7, as other-org/gadget#3 asked.\n"),
      fakeActions(),
      false,
      "",
      WIDGET,
    );
    expect(
      links().map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      // A number DevHub knows the title of says it, in the chip.
      ["#128Tidy the sidebar", "https://github.com/example/widget/issues/128"],
      ["#7", "https://github.com/example/widget/issues/7"],
      ["other-org/gadget#3", "https://github.com/other-org/gadget/issues/3"],
    ]);
    expect(entry("a1")).toHaveTextContent(
      "Fixed #128Tidy the sidebar and #7, as other-org/gadget#3 asked.",
    );
  });

  it("leaves a bare #12 as text when the Workspace has no GitHub repository", () => {
    draw(said("Fixed #128 and example/widget#9.\n"));
    expect(links().map((link) => link.textContent)).toEqual([
      "example/widget#9",
    ]);
    expect(entry("a1")).toHaveTextContent("Fixed #128 and example/widget#9.");
  });

  it("opens the link in the default browser, and says a failure to", async () => {
    const failure = new Error("The browser could not be opened.");
    const openLink = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(failure);
    const actions = fakeActions({ openLink });
    draw(said("See `#128`.\n"), actions, false, "", WIDGET);
    const [link] = links();
    fireEvent.click(link!);
    expect(openLink).toHaveBeenCalledWith(
      "https://github.com/example/widget/issues/128",
    );
    fireEvent.click(link!);
    await act(async () => {
      await Promise.resolve();
    });
    expect(actions.reportFailure).toHaveBeenCalledWith(failure);
  });

  it("names a number DevHub already knows the title of, and only in its repository", () => {
    draw(
      said("#128, example/widget#128, other-org/gadget#500 and #9.\n"),
      fakeActions(),
      false,
      "",
      WIDGET,
    );
    expect(links().map((link) => link.title)).toEqual([
      "example/widget#128 — Tidy the sidebar — https://github.com/example/widget/issues/128",
      "example/widget#128 — Tidy the sidebar — https://github.com/example/widget/issues/128",
      "other-org/gadget#500 — https://github.com/other-org/gadget/issues/500",
      "example/widget#9 — https://github.com/example/widget/issues/9",
    ]);
  });

  it("leaves a link the Agent wrote, a heading and a fenced block alone", () => {
    const actions = fakeActions();
    draw(
      said(
        "# 12 Steps\n\nSee https://github.com/example/widget/pull/5#issuecomment-1 and [#6](https://example.com/six).\n\n```sh\ngit log --grep '#7'\n```\n",
      ),
      actions,
      false,
      "",
      WIDGET,
    );
    expect(links()).toHaveLength(0);
    const written = [...entry("a1").querySelectorAll("a")].map((link) =>
      link.getAttribute("href"),
    );
    expect(written).toEqual([
      "https://github.com/example/widget/pull/5#issuecomment-1",
      "https://example.com/six",
    ]);
  });

  it("does not take a line anchor for one", () => {
    draw(
      said("Look at src/a.ts#L12 and #L12.\n"),
      fakeActions(),
      false,
      "",
      WIDGET,
    );
    expect(links()).toHaveLength(0);
  });
});

describe("a reference in a tool call", () => {
  it("links its output's references and leaves the row shut when one is followed", () => {
    const actions = fakeActions();
    draw(
      foldedTranscript([
        entryEvent(
          tool("t1", "Bash: git log --oneline", {
            output: [
              {
                kind: "text",
                text: "abc1234 Tidy the sidebar (#128)\ndef5678 Merge pull request #9 from x/y",
              },
            ],
          }),
        ),
      ]),
      actions,
      false,
      "",
      WIDGET,
    );
    const found = [
      ...entry("t1").querySelectorAll<HTMLElement>(".mac-item-link"),
    ];
    expect(found.map((link) => link.textContent)).toEqual([
      "#128Tidy the sidebar",
      "#9",
    ]);
    fireEvent.click(found[0]!);
    expect(actions.openLink).toHaveBeenCalledWith(
      "https://github.com/example/widget/issues/128",
    );
    expect(entry("t1").querySelector("details")).not.toHaveAttribute("open");
  });
});

/** Each reference drawn as a link: its words, and what its tooltip says it is. */
function named(): readonly string[] {
  return links().map(
    (link) => `${link.textContent} = ${link.title.split(" — ")[0]}`,
  );
}

describe("which repository a reference means", () => {
  it("links repo#12 by the clone of that name, and leaves a name no clone has as text", () => {
    draw(
      said("See tracker#4, C#7 and PR#12.\n"),
      fakeActions(),
      false,
      "",
      WIDGET,
    );
    expect(named()).toEqual(["tracker#4 = acme/tracker#4"]);
    expect(entry("a1")).toHaveTextContent("See tracker#4, C#7 and PR#12.");
  });

  it("reads a bare number by the whole of its document: a link the Agent wrote, and a line under it", () => {
    draw(
      said(
        "Fixed #7 and #8.\n\nSee [the report](https://github.com/acme/tracker/issues/7).\n\n- #300\n",
      ),
      fakeActions(),
      false,
      "",
      WIDGET,
    );
    expect(named()).toEqual([
      "#7 = acme/tracker#7",
      "#8 = acme/tracker#8",
      "#300 = example/widget#300",
    ]);
  });

  it("reads a bare number by the entries before it, and never by one after it", () => {
    draw(
      foldedTranscript([
        entryEvent(assistant("a1", "First #41.\n")),
        entryEvent(
          tool("t1", "Bash: gh issue list", {
            output: [{ kind: "text", text: "acme/tracker#41 open" }],
          }),
        ),
        entryEvent(assistant("a2", "Then #41 and #42, not #50.\n")),
      ]),
      fakeActions(),
      false,
      "",
      WIDGET,
    );
    const of = (id: string) =>
      [...entry(id).querySelectorAll<HTMLAnchorElement>(".mac-item-link")].map(
        (link) => `${link.textContent} = ${link.title.split(" — ")[0]}`,
      );
    expect(of("a1")).toEqual(["#41 = example/widget#41"]);
    expect(of("a2")).toEqual([
      "#41 = acme/tracker#41",
      "#42 = acme/tracker#42",
      "#50 = example/widget#50",
    ]);
  });
});

describe("issuePlaceOf", () => {
  const row: WorkspaceRepositoryWire = {
    workspaceId: "w-1",
    repositoryUrl: "https://github.com/me/widget",
    issueRepository: { owner: "example", repository: "widget" },
    issue: knownItem("https://github.com/example/widget/issues/128", {
      title: "Tidy",
    }),
    pullRequest: knownItem("https://github.com/example/widget/pull/130", {
      title: "Tidy the sidebar",
      pull: pullState(),
    }),
  };
  const other: WorkspaceRepositoryWire = {
    workspaceId: "w-2",
    issueRepository: { owner: "acme", repository: "tracker" },
  };

  it("is the Workspace's GitHub repository with its titles, and every Workspace's clone", () => {
    const found = issuePlaceOf(row, [row, other]);
    expect(found.current).toEqual({ owner: "example", repository: "widget" });
    expect([...found.items]).toEqual([
      [128, { title: "Tidy", kind: "issue" }],
      [130, { title: "Tidy the sidebar", kind: "pull" }],
    ]);
    expect(found.known).toEqual([
      { owner: "example", repository: "widget" },
      { owner: "me", repository: "widget" },
      { owner: "acme", repository: "tracker" },
    ]);
  });

  it("has no repository for a Workspace with none, or none known, and still the clones", () => {
    expect(
      issuePlaceOf({ ...row, issueRepository: undefined }, [other]).current,
    ).toBeUndefined();
    const none = issuePlaceOf(undefined, [other]);
    expect(none.current).toBeUndefined();
    expect(none.known).toEqual([{ owner: "acme", repository: "tracker" }]);
  });
});

describe("which of the two a reference is", () => {
  function drawLink(
    kinds: ItemKinds | undefined,
    number: number,
    place: IssuePlace = WIDGET,
  ) {
    const actions = fakeActions();
    const link = (
      <ConversationActionsProvider value={actions}>
        <IssuePlaceProvider value={place}>
          <IssueLink
            target={{
              repository: { owner: "example", repository: "widget" },
              number,
            }}
          >
            #{number}
          </IssueLink>
        </IssuePlaceProvider>
      </ConversationActionsProvider>
    );
    render(
      kinds === undefined ? (
        link
      ) : (
        <ItemKindsProvider value={kinds}>{link}</ItemKindsProvider>
      ),
    );
    return actions;
  }

  it("draws a pull request as one, and opens its page, once main has said", async () => {
    const resolve = vi.fn(() => Promise.resolve(["pull" as const]));
    const actions = drawLink(new ItemKinds(resolve, vi.fn()), 9);
    const [link] = links();
    // Not known yet: no mark, and the Issue's URL GitHub sends on.
    expect(link!.querySelector(".mac-item-link-glyph")).toBeNull();
    expect(link!.getAttribute("href")).toBe(
      "https://github.com/example/widget/issues/9",
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(resolve).toHaveBeenCalledWith([
      { owner: "example", repository: "widget", number: 9 },
    ]);
    expect(link!.getAttribute("href")).toBe(
      "https://github.com/example/widget/pull/9",
    );
    expect(link!.querySelector(".mac-item-link-glyph")).not.toBeNull();
    fireEvent.click(link!);
    expect(actions.openLink).toHaveBeenCalledWith(
      "https://github.com/example/widget/pull/9",
    );
  });

  it("takes the Workspace's own pull request as one without asking", () => {
    const resolve = vi.fn(() => Promise.resolve([]));
    drawLink(new ItemKinds(resolve, vi.fn()), 130, {
      ...WIDGET,
      items: new Map([[130, { title: "Tidy the sidebar", kind: "pull" }]]),
    });
    expect(links()[0]!.getAttribute("href")).toBe(
      "https://github.com/example/widget/pull/130",
    );
    expect(resolve).not.toHaveBeenCalled();
  });

  it("stays the Issue's URL with no mark where nothing reads kinds", () => {
    drawLink(undefined, 9);
    const [link] = links();
    expect(link!.getAttribute("href")).toBe(
      "https://github.com/example/widget/issues/9",
    );
    expect(link!.querySelector(".mac-item-link-glyph")).toBeNull();
  });
});
